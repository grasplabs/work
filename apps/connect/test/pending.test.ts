import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectResult } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { fromBase64Url, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import type { HeldCall, PendingAction } from "@grasp-os/shared/held-actions";
import type { HeldEdits } from "@grasp-os/shared/held-edits";
import type { Authority } from "@grasp-os/shared/permissions";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { hashCall } from "../src/calls/idempotency.ts";
import {
  declineChatActions,
  declineUnwaited,
  expireHeldActions,
  heldFor as heldRowFor,
  takeHeldAction,
  takeToSend,
} from "../src/calls/pending.ts";
import {
  connections,
  idempotentCalls,
  pendingActions,
} from "../src/db/schema.ts";
import {
  addConnection,
  agentFor,
  appFor,
  auditEvents,
  callAs,
  chatOrigin,
  classesNow,
  connectWith,
  connectAccount,
  ownAccount,
  mailConnector,
  outcome,
  runMaintenance,
  serverUrl,
  staleToolList,
  signedAs,
  someone,
} from "./connect.ts";
import type { Call, Signed } from "./connect.ts";
import { fakeGoogle } from "./google-api.ts";
import { fakeGraph } from "./graph-api.ts";
import { fakeMcpServer } from "./mcp-server.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { racingBatch, racingDb } from "./racing-db.ts";
import { parsedRequests } from "./tool-calls.ts";

// Side effects held until the person they act for confirms them (threat
// model R7, CN7, CN8, CN15). The ways it can fail come first: a write
// from chat runs before the person confirms it; confirming twice runs it twice; someone else
// confirms it (another member, Grasp staff, the agent itself with a
// capability of its own); it runs after its connection was disconnected or
// reconnected to another account, or with another input than the person
// was shown; a confirmation for one App's or connection's action runs
// another's; a forged edit redirects a visit, a bound App call or a tool
// with an unrelated To field, replaces a recipient the card didn't show,
// claims a changed input, or records the original hash for the edited call;
// declining or dropping it leaves anything behind but its event; a refusal
// is recorded as a confirmation.

const server = fakeMcpServer(serverUrl, [
  {
    name: "mail.send",
    run: ({ to }) => ({ output: { sent: to } }),
  },
  {
    name: "mail.search",
    readOnly: true,
    inputs: ["query"],
    run: () => ({ output: { messages: [] } }),
  },
  {
    name: "mail.archive",
    run: () => ({ output: { archived: true } }),
  },
]);

const audit = auditEvents();

/** What Microsoft 365's `mail.send` says it makes, and where its input holds each value. */
const showsEmail = {
  kind: "email",
  to: ["message", "toRecipients", "emailAddress", "address"],
  cc: ["message", "ccRecipients", "emailAddress", "address"],
  bcc: ["message", "bccRecipients", "emailAddress", "address"],
  subject: ["message", "subject"],
  body: ["message", "body", "content"],
};

/** An agent in chat, acting for `person`. */
const inChat = (person: ConnectionPerson, agentId = "agent-chat"): Authority =>
  agentFor(person.userId, agentId, "interactive");

const mail = (connectionId: string, to = "ben@acme.test"): Call => ({
  connectionId,
  action: "mail.send",
  input: { to, subject: "Invoice" },
  idempotencyKey: `chat-1:${crypto.randomUUID()}`,
});

/** The chat `chatOrigin` names, as core names it to forget it. */
const originChat = { workspaceId: "workspace-1", chatId: "chat-1" };

/** Makes `call` from chat, as core signs it: the reference connect held. */
const hold = async (
  authority: Authority,
  call: Call,
  signed: Signed = {}
): Promise<ConnectResult> =>
  await callAs(authority, call, { origin: chatOrigin, ...signed });

const waitingFor = async (person: ConnectionPerson): Promise<PendingAction[]> =>
  await exports.default.listPendingActions(person, "grasp");

/** The one held action waiting for `person`. */
const heldFor = async (person: ConnectionPerson): Promise<PendingAction> => {
  const [held, ...others] = await waitingFor(person);
  if (held === undefined || others.length > 0) {
    throw new Error("Expected one held action");
  }
  return held;
};

/**
 * Confirms `held` as `person`, as core does: with a capability for the
 * held call that confirms it, for `authority` (by default, the App or
 * agent that asked, acting for `person`).
 */
const confirm = async (
  person: ConnectionPerson,
  held: PendingAction,
  {
    authority = inChat(person),
    inputHash = held.inputHash,
    signed = {},
    call = {},
    via,
    edits,
  }: {
    authority?: Authority;
    inputHash?: string;
    signed?: Signed;
    call?: Partial<Call>;
    /** The fields they changed on its card first. */
    edits?: HeldEdits;
    /** The chat platform it was pressed on, if not Grasp's own app. */
    via?: string;
  } = {},
  connect: Pick<
    ReturnType<typeof connectWith>,
    "confirmAction"
  > = exports.default
): Promise<ConnectResult> =>
  await connect.confirmAction({
    person,
    id: held.id,
    inputHash,
    via,
    edits,
    capability: await signedAs(authority, {
      connectionId: held.connectionId,
      resource: held.resource ?? undefined,
      action: held.action,
      idempotencyKey: held.idempotencyKey,
      origin: chatOrigin,
      classesOn: classesNow.classes,
      decision: { kind: "confirm", pendingActionId: held.id },
      ...call,
      ...signed,
    }),
  });

/** Reads `held`'s outcome as core does: by `authority`, with what `signed` says. */
const readOutcome = async (
  authority: Authority,
  held: HeldCall,
  signed: Signed & { resource?: string }
) => {
  const stated = {
    connectionId: held.connectionId,
    action: held.action,
    idempotencyKey: held.idempotencyKey,
    ...(signed.resource === undefined ? {} : { resource: signed.resource }),
  };
  return await exports.default.heldOutcome({
    ...stated,
    capability: await signedAs(authority, {
      ...stated,
      origin: chatOrigin,
      classesOn: classesNow.classes,
      ...signed,
    }),
  });
};

const decline = async (
  person: ConnectionPerson,
  held: PendingAction
): Promise<void> => {
  await exports.default.declineAction({ person, id: held.id });
};

/** What a held call's card names it by, and how it stands. */
const named = ({ title, connectionName, state }: HeldCall) => ({
  title,
  connectionName,
  state,
});

/** Where an App's call comes from, as core signs it. */
const appOrigin = {
  permissionId: "permission-mail",
  context: { type: "app" as const, appId: "app-crm" },
};

/** Where App `appId`'s call comes from, as core signs it. */
const originOf = (appId: string) => ({
  permissionId: "permission-mail",
  context: { type: "app" as const, appId },
});

/** Where a run's call comes from, as core signs it. */
const runOrigin = {
  permissionId: "permission-mail",
  context: {
    type: "workflowRun" as const,
    workflowId: "workflow-crm",
    runId: "run-1",
  },
};

/** What is left of held actions and stored answers for `connectionId`. */
const leftFor = async (connectionId: string) => {
  const db = drizzle(env.DB);
  return {
    held: await db
      .select()
      .from(pendingActions)
      .where(eq(pendingActions.connectionId, connectionId)),
    answers: await db
      .select()
      .from(idempotentCalls)
      .where(eq(idempotentCalls.connectionId, connectionId)),
  };
};

/** The events about `connectionId`, by action and outcome. */
const eventsFor = async (connectionId: string) => {
  const events = await audit.events();
  return events
    .filter(({ target }) => target?.id === connectionId)
    .map(({ action, actor, detail }) => ({
      action,
      actor: actor.type,
      outcome: detail.outcome ?? detail.reason ?? null,
    }));
};

// A caller cannot substitute the edited hash for the one on the card.
// The successful confirmation must claim the edited input under its own
// hash, while the audit records which original input it replaced.
const confirmRecipients = async (
  person: ConnectionPerson,
  call: Call,
  edit: HeldEdits[number],
  updated: Call["input"]
) => {
  const signed = { mailboxes: [person.email] };
  await hold(inChat(person), call, signed);
  const held = await heldFor(person);
  const inputHash = await hashCall(held.resource, updated);
  const approval = { signed, edits: [edit] };
  await expect(
    outcome(confirm(person, held, { ...approval, inputHash }))
  ).resolves.toBe("connect.pending_changed");
  await expect(waitingFor(person)).resolves.toStrictEqual([held]);
  await confirm(person, held, approval);
  const { answers, held: waiting } = await leftFor(call.connectionId);
  const events = await audit.events();
  const confirmed = events.find(
    ({ action }) => action === "connection.action.confirmed"
  );
  expect({
    waiting,
    claimed: answers.map((answer) => answer.inputHash),
    recorded: confirmed?.detail.inputHash,
    from: confirmed?.detail.editedFrom,
  }).toStrictEqual({
    waiting: [],
    claimed: [inputHash],
    recorded: inputHash,
    from: held.inputHash,
  });
};

const recipient = (address: string) => ({ emailAddress: { address } });
const addresses = ["jo@acme.test", "cleo@acme.test"];

describe("a held Gmail delivery", () => {
  const providers = fakeProviders();
  const google = fakeGoogle(
    (token) => providers.state.holders.get(token)?.email
  );

  it("claims the edited address list and sends it in the To header", async () => {
    const person = someone();
    const connectionId = await connectAccount(
      providers,
      person,
      ownAccount(person, "google")
    );
    const input = {
      userId: person.email,
      to: ["ben@acme.test"],
      subject: "Invoice",
      body: "Attached.",
    };
    await confirmRecipients(
      person,
      {
        connectionId,
        action: "gmail.users.messages.send",
        resource: person.email,
        input,
        idempotencyKey: "chat-1:send",
      },
      { path: ["to"], emails: addresses },
      { ...input, to: addresses }
    );
    const sent = parsedRequests(google.sent).filter(
      ({ method }) => method === "POST"
    );
    expect(sent).toHaveLength(1);
    const { raw } = z.object({ raw: z.string() }).parse(sent[0]?.body);
    const mime = new TextDecoder().decode(fromBase64Url(raw));
    expect(mime.replaceAll("\r\n ", " ").split("\r\n")).toContain(
      "To: jo@acme.test, cleo@acme.test"
    );
  });
});

describe("a held Graph delivery", () => {
  const providers = fakeProviders();
  const graph = fakeGraph();

  it("claims and sends Graph recipient objects, leaving the other message fields alone", async () => {
    const person = someone();
    const connectionId = await connectAccount(
      providers,
      person,
      ownAccount(person)
    );
    const message = {
      toRecipients: [recipient("ben@acme.test")],
      ccRecipients: [recipient("copy@acme.test")],
      subject: "Invoice",
      body: { content: "Attached." },
    };
    const input = { mailbox: person.email, message };
    const updated = { ...message, toRecipients: addresses.map(recipient) };
    await confirmRecipients(
      person,
      {
        connectionId,
        action: "users.sendMail",
        resource: person.email,
        input,
        idempotencyKey: "chat-1:send",
      },
      { path: ["message", "toRecipients"], emails: addresses },
      { ...input, message: updated }
    );
    const sent = parsedRequests(graph.sent).filter(
      ({ method }) => method === "POST"
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ message: updated });
  });

  it("leaves a replaced hold intact if its hash changes after verification but before the claim", async () => {
    const person = someone();
    const connectionId = await connectAccount(
      providers,
      person,
      ownAccount(person)
    );
    const message = {
      toRecipients: [recipient("ben@acme.test")],
      subject: "Invoice",
      body: { content: "Attached." },
    };
    const input = { mailbox: person.email, message };
    await hold(inChat(person), {
      connectionId,
      action: "users.sendMail",
      resource: person.email,
      input,
      idempotencyKey: "chat-1:send",
    });
    const held = await heldFor(person);
    // Even an intervening replacement identical to the desired result
    // must not satisfy the comparison against the original shown hash.
    const changed = {
      ...input,
      message: { ...message, toRecipients: addresses.map(recipient) },
    };
    const inputHash = await hashCall(held.resource, changed);
    const racing = connectWith({
      DB: racingBatch(/insert into "idempotent_calls"/iu, async () => {
        await drizzle(env.DB)
          .update(pendingActions)
          .set({ input: JSON.stringify(changed), inputHash })
          .where(eq(pendingActions.id, held.id));
      }),
    });
    const result = await outcome(
      confirm(
        person,
        held,
        {
          edits: [{ path: ["message", "toRecipients"], emails: addresses }],
        },
        racing
      )
    );
    const left = await leftFor(connectionId);
    expect({
      result,
      waiting: left.held.map((row) => row.inputHash),
      claims: left.answers,
      writes: graph.writesDone(),
    }).toStrictEqual({
      result: "connect.pending_not_found",
      waiting: [inputHash],
      claims: [],
      writes: 0,
    });
  });
});

describe("a side effect from chat", () => {
  it("isn't held for someone whose erasure began as it was asked, on a shared connection too", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    // Their erasure began (connect's erasure/person-erasure.ts marks it first)
    // while the call was on its way: nothing is held for them.
    await env.DB.prepare(
      "INSERT INTO erased_people (user_id, began_at) VALUES (?, ?)"
    )
      .bind(anna.userId, Date.now())
      .run();

    const asked = await outcome(hold(inChat(anna), mail(connectionId)));

    expect({
      asked,
      ran: server.ran,
      held: await waitingFor(anna),
    }).toStrictEqual({
      asked: "capability.invalid",
      ran: [],
      held: [],
    });
  });

  it("says nothing of what the action holds when the database refuses to keep it", async () => {
    const person = someone();
    const connectionId = await addConnection();
    await env.DB.exec(
      "CREATE TRIGGER no_held_actions BEFORE INSERT ON pending_actions BEGIN SELECT RAISE(ABORT, 'full'); END"
    );
    let failed: unknown;
    try {
      await hold(inChat(person), mail(connectionId));
    } catch (error) {
      failed = error;
    } finally {
      await env.DB.exec("DROP TRIGGER no_held_actions");
    }

    expect(String(failed)).toContain("Failed query: insert into");
    expect(String(failed)).not.toMatch(/ben@acme|Invoice/u);
  });

  it("is held, not run, and its person sees the exact call", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    const result = await hold(inChat(anna), call);
    const held = await heldFor(anna);
    const { inputHash, requestedAt, ...shown } = held;
    expect({ result, ran: server.ran, shown }).toStrictEqual({
      result: { output: "null", provenance: [], pending: { id: held.id } },
      ran: [],
      shown: {
        id: held.id,
        subject: { type: "agent", agentId: "agent-chat" },
        appVersion: null,
        mode: "interactive",
        context: chatOrigin.context,
        permissionId: chatOrigin.permissionId,
        connectionId,
        // A connector's connection: known by its connector, and its tools
        // describe nothing connect shows.
        connectionName: "Mail",
        resource: null,
        action: "mail.send",
        idempotencyKey: call.idempotencyKey,
        input: JSON.stringify(call.input),
        // A chat's call came through no App resource binding.
        binding: null,
      },
    });
    expect({
      hash: /^[0-9a-f]{64}$/u.test(inputHash),
      requested: Number.isNaN(Date.parse(requestedAt)),
    }).toStrictEqual({ hash: true, requested: false });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
    ]);
  });

  it("with no grant is held through a shared connection, and refused through its person's own personal one: that one only reads", async () => {
    const anna = someone();
    const shared = await addConnection();
    const own = await addConnection({
      scope: "personal",
      ownerUserId: anna.userId,
    });
    const grantless = { origin: { ...chatOrigin, permissionId: null } };

    const asked = {
      shared: await outcome(hold(inChat(anna), mail(shared), grantless)),
      own: await outcome(hold(inChat(anna), mail(own), grantless)),
    };

    const held = await waitingFor(anna);
    expect({
      asked,
      ran: server.ran,
      held: held.map(({ connectionId }) => connectionId),
    }).toStrictEqual({
      asked: { shared: "ok", own: "connect.read_only" },
      ran: [],
      held: [shared],
    });
  });

  it("on a native connection is shown as its tool describes it, in the input's own values, with the connection's name and what it makes", async () => {
    const anna = someone();
    const connectionId = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
      accountName: "anna@acme.test",
    });
    const input = {
      mailbox: "anna@acme.test",
      message: {
        toRecipients: [
          { emailAddress: { address: "ben@acme.test" } },
          { emailAddress: { address: "cleo@acme.test" } },
        ],
        subject: "Invoice INV-7",
        body: { content: "Hi Ben,\n\nThe invoice is attached." },
      },
    };
    await hold(inChat(anna), {
      connectionId,
      action: "users.sendMail",
      input,
      idempotencyKey: crypto.randomUUID(),
    });
    const held = await heldFor(anna);
    expect({
      connectionName: held.connectionName,
      description: held.description,
      input: held.input,
    }).toStrictEqual({
      connectionName: "Microsoft 365 (anna@acme.test)",
      description: {
        title: "Send an email",
        fields: [
          { input: "mailbox", label: "From", value: input.mailbox },
          {
            input: "message",
            label: "Message",
            value: JSON.stringify(input.message, null, 2),
          },
        ],
        complete: true,
        // What it makes, and where its input holds each value, as the tool
        // says: its card shows it as an email.
        shows: showsEmail,
      },
      input: JSON.stringify(input),
    });
    // The one the person is asked about on confirming reads the same.
    await expect(
      exports.default.pendingAction({ person: anna, id: held.id })
    ).resolves.toStrictEqual(held);
  });

  it("names a chat's held call as its card did once it is decided too: its tool's title and the connection's name, never its input", async () => {
    const anna = someone();
    const connectionId = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
      accountName: "anna@acme.test",
    });
    const sent = await hold(inChat(anna), {
      connectionId,
      action: "users.sendMail",
      input: { mailbox: "anna@acme.test", message: { subject: "Invoice" } },
    });
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      workspaceId: "workspace-1",
      chatId: "chat-1",
      id: sent.pending?.id ?? "",
    };
    const waiting = await exports.default.heldCall(chat);
    await decline(anna, await heldFor(anna));
    const declined = await exports.default.heldCall(chat);
    expect({
      waiting: named(waiting),
      declined: named(declined),
      input: JSON.stringify(declined).includes("Invoice"),
    }).toStrictEqual({
      waiting: {
        title: "Send an email",
        connectionName: "Microsoft 365 (anna@acme.test)",
        state: "waiting",
      },
      declined: {
        title: "Send an email",
        connectionName: "Microsoft 365 (anna@acme.test)",
        state: "declined",
      },
      input: false,
    });
  });

  it("describes a held call of a tool written on the SDK with what it shows, where its nested args hold each value", async () => {
    const anna = someone();
    const connectionId = await addConnection({
      provider: "sample-company",
      serverKind: "native",
      server: "sample-company",
    });
    const input = {
      message: {
        subject: "Invoice INV-7",
        body: { content: "The invoice is attached." },
        toRecipients: [{ emailAddress: { address: "ben@acme.test" } }],
      },
    };
    await hold(inChat(anna), {
      connectionId,
      action: "items.send.create",
      input,
      idempotencyKey: `chat-1:${crypto.randomUUID()}`,
    });
    const held = await heldFor(anna);
    expect(held.description).toStrictEqual({
      title: "Send an item",
      fields: [
        {
          input: "message",
          label: "Message",
          value: JSON.stringify(input.message, null, 2),
        },
      ],
      complete: true,
      shows: {
        kind: "email",
        to: ["message", "toRecipients", "emailAddress", "address"],
        subject: ["message", "subject"],
        body: ["message", "body", "content"],
      },
    });
  });

  it("says its description is incomplete when the input holds what the tool doesn't show, and shows other values as JSON", async () => {
    const anna = someone();
    const connectionId = await addConnection({
      provider: "microsoft",
      serverKind: "native",
      server: "microsoft-365",
    });
    // Held before the tool reads it, so it may hold anything: a property
    // the tool doesn't take, a value of another type.
    const input = {
      mailbox: "anna@acme.test",
      message: { toRecipients: ["ben@acme.test", 7], subject: "Invoice" },
      to: ["ben@acme.test"],
    };
    await hold(
      inChat(anna),
      {
        connectionId,
        action: "users.sendMail",
        input,
        idempotencyKey: crypto.randomUUID(),
      },
      { mailboxes: [input.mailbox] }
    );
    const held = await heldFor(anna);
    // A valid address list in another field must not override Graph's
    // declared To path, even when both fields are present.
    await expect(
      outcome(
        confirm(anna, held, {
          signed: { mailboxes: [input.mailbox] },
          edits: [{ path: ["to"], emails: addresses }],
        })
      )
    ).resolves.toBe("connect.invalid");
    await expect(waitingFor(anna)).resolves.toStrictEqual([held]);
    expect({
      connectionName: held.connectionName,
      description: held.description,
      input: held.input,
    }).toStrictEqual({
      connectionName: "Microsoft 365",
      description: {
        title: "Send an email",
        fields: [
          { input: "mailbox", label: "From", value: "anna@acme.test" },
          {
            input: "message",
            label: "Message",
            value: JSON.stringify(input.message, null, 2),
          },
        ],
        complete: false,
        shows: showsEmail,
      },
      input: JSON.stringify(input),
    });
  });

  it("is the same held action when the call is repeated, and refused with another input", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    const first = await hold(inChat(anna), call);
    const again = await hold(inChat(anna), call);
    const changed = await outcome(
      hold(inChat(anna), { ...call, input: { to: "eve@evil.test" } })
    );
    const waiting = await waitingFor(anna);
    expect({
      again: again.pending,
      changed,
      waiting: waiting.map(({ id, input }) => ({ id, input })),
    }).toStrictEqual({
      again: first.pending,
      changed: "connect.idempotency_conflict",
      waiting: [{ id: first.pending?.id, input: JSON.stringify(call.input) }],
    });
  });

  it("runs with the texts its person changed on its card, and is recorded as the input that ran", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call: Call = {
      ...mail(connectionId),
      input: {
        to: "ben@acme.test",
        subject: "Invoice",
        body: { contentType: "Text", content: "Hi Ben" },
      },
    };
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    const ran = {
      to: "ben@acme.test",
      subject: "Invoice INV-7",
      body: { contentType: "Text", content: "" },
    };

    await confirm(anna, held, {
      edits: [
        { path: ["subject"], text: "Invoice INV-7" },
        { path: ["body", "content"], text: "" },
      ],
    });

    const audited = await audit.events();
    const confirmed = audited.find(
      ({ action }) => action === "connection.action.confirmed"
    );
    expect({
      ran: server.ran,
      waiting: await waitingFor(anna),
      again: await outcome(confirm(anna, held)),
      // What ran and what waited, by hash; never a word of either.
      inputHash: confirmed?.detail.inputHash,
      editedFrom: confirmed?.detail.editedFrom,
      said: JSON.stringify(audited).includes("INV-7"),
    }).toStrictEqual({
      ran: [{ tool: "mail.send", input: ran }],
      waiting: [],
      again: "connect.pending_not_found",
      inputHash: await hashCall(null, ran),
      editedFrom: held.inputHash,
      said: false,
    });
  });

  it("takes no edit but of a text its input holds, and none for another input than the one shown: it waits as it was", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call: Call = {
      ...mail(connectionId),
      input: {
        to: ["ben@acme.test"],
        subject: "Invoice",
        urgent: true,
        action: "send",
        tool: "mail.send",
        connectionId,
        cc: "jo@acme.test",
        message: { body: "Hi Ben", to: "ben@acme.test" },
      },
    };
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    const subject = { path: ["subject"], text: "Invoice INV-7" };
    const edited = async (
      edits: HeldEdits,
      inputHash = held.inputHash
    ): Promise<string> =>
      await outcome(confirm(anna, held, { edits, inputHash }));

    for (const path of [
      ["action"],
      ["tool"],
      ["connectionId"],
      ["cc"],
      ["message", "to"],
      ["__proto__", "subject"],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal must leave the same action waiting
      await expect(edited([{ path, text: "changed" }])).resolves.toBe(
        "connect.invalid"
      );
    }
    const refused = {
      duplicate: await edited([subject, subject]),
      oversized: await edited([
        { path: ["subject"], text: "€".repeat(22_000) },
      ]),
      "a property it doesn't hold": await edited([
        { path: ["bcc"], text: "eve@evil.test" },
      ]),
      "a list": await edited([{ path: ["to"], text: "eve@evil.test" }]),
      "an item of a list": await edited([
        { path: ["to", "0"], text: "eve@evil.test" },
      ]),
      "a value of another kind": await edited([
        { path: ["urgent"], text: "no" },
      ]),
      "an object": await edited([{ path: ["message"], text: "Hi" }]),
      "a property every object has": await edited([
        { path: ["constructor", "name"], text: "Hi" },
      ]),
      "one that fits beside one that doesn't": await edited([
        subject,
        { path: ["bcc"], text: "eve@evil.test" },
      ]),
      "another input than the one shown": await edited(
        [subject],
        "0".repeat(64)
      ),
    };

    expect({
      refused,
      ran: server.ran,
      waiting: await waitingFor(anna),
    }).toStrictEqual({
      refused: {
        duplicate: "connect.invalid",
        oversized: "connect.input_too_large",
        "a property it doesn't hold": "connect.invalid",
        "a list": "connect.invalid",
        "an item of a list": "connect.invalid",
        "a value of another kind": "connect.invalid",
        "an object": "connect.invalid",
        "a property every object has": "connect.invalid",
        "one that fits beside one that doesn't": "connect.invalid",
        "another input than the one shown": "connect.pending_changed",
      },
      ran: [],
      waiting: [held],
    });
    await confirm(anna, held, { edits: [subject] });
    expect(server.ran).toHaveLength(1);
  });

  it.each([
    { edit: { path: ["subject"], text: "Invoice INV-7" } },
    { edit: { path: ["to"], emails: ["jo@acme.test"] } },
  ])(
    "takes no edit of an App's call through its approved binding (%#)",
    async ({ edit }) => {
      const anna = someone();
      const connectionId = await addConnection();
      const authority = {
        ...appFor(anna.userId, "app-crm"),
        mode: "interactive" as const,
      };
      const signed = {
        origin: {
          ...chatOrigin,
          binding: {
            id: "binding-mail",
            declarationHash: "a".repeat(64),
            fingerprint: "b".repeat(64),
          },
        },
      };
      await hold(authority, mail(connectionId), signed);
      const held = await heldFor(anna);
      const refused = await outcome(
        confirm(anna, held, {
          authority,
          signed,
          edits: [edit],
        })
      );
      expect({
        refused,
        ran: server.ran,
        waiting: await waitingFor(anna),
      }).toStrictEqual({
        refused: "connect.invalid",
        ran: [],
        waiting: [held],
      });
    }
  );

  it("refuses recipient changes to a remote write and to a held visit, even with an email in To", async () => {
    const person = someone();
    const connectionId = await addConnection();
    const url = "https://example.test/report";
    await hold(inChat(person), mail(connectionId));
    await hold(inChat(person), {
      connectionId,
      action: "mail.search",
      // A loose search schema can still receive an extra email-shaped field.
      input: { query: url, to: "ben@acme.test" },
    });
    const held = await waitingFor(person);
    const outcomes = await Promise.all(
      held.map(
        async (item) =>
          await outcome(
            confirm(person, item, {
              edits: [{ path: ["to"], emails: ["jo@acme.test"] }],
            })
          )
      )
    );
    expect({
      visits: held.flatMap((item) => item.visits ?? []),
      outcomes,
      ran: server.ran,
      waiting: await waitingFor(person),
    }).toStrictEqual({
      visits: [url],
      outcomes: ["connect.invalid", "connect.invalid"],
      ran: [],
      waiting: held,
    });
  });

  it("runs once its person confirms it, exactly as held, and a repeat gets its answer", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    const confirmed = await confirm(anna, held);
    const repeat = await hold(inChat(anna), call);
    expect({
      confirmed,
      repeat,
      ran: server.ran,
      waiting: await waitingFor(anna),
      again: await outcome(confirm(anna, held)),
    }).toStrictEqual({
      // A connector's tool names nothing it read: known by connector and
      // tool.
      confirmed: {
        output: '{"sent":"ben@acme.test"}',
        provenance: [`${mailConnector}/mail.send`],
      },
      repeat: {
        output: '{"sent":"ben@acme.test"}',
        provenance: [`${mailConnector}/mail.send`],
      },
      ran: [{ tool: "mail.send", input: call.input }],
      waiting: [],
      again: "connect.pending_not_found",
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.confirmed", actor: "person", outcome: null },
      { action: "connection.call", actor: "agent", outcome: "ok" },
      { action: "connection.call", actor: "agent", outcome: "replayed" },
    ]);
    // The second confirmation found nothing left to name but its ID.
    const audited = await audit.events();
    expect(
      audited
        .filter(({ action }) => action === "connection.action.confirm_refused")
        .map(({ detail }) => detail)
    ).toStrictEqual([
      { pendingActionId: held.id, reason: "connect.pending_not_found" },
    ]);
  });

  it("left when its chat is forgotten is declined with the chat's others, and one its person decides meanwhile stays as they decided it, recorded as theirs alone", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const calls = [
      mail(connectionId, "ben@acme.test"),
      mail(connectionId, "cleo@acme.test"),
    ];
    for (const call of calls) {
      // oxlint-disable-next-line no-await-in-loop -- held one after the other
      await hold(inChat(anna), call);
    }
    const [pressed] = await waitingFor(anna);
    const confirmed = calls.find(
      ({ idempotencyKey }) => idempotencyKey === pressed?.idempotencyKey
    );
    if (pressed === undefined || confirmed === undefined) {
      throw new Error("Expected held actions");
    }
    // Anna presses Confirm on one card once the sweep has read the chat's
    // held actions, before it declines any of them.
    let decided: Promise<ConnectResult> | undefined;
    const declined = await declineChatActions(
      {
        ...env,
        DB: racingDb(async () => {
          decided ??= confirm(anna, pressed);
          await decided;
        }),
      },
      { person: anna, ...originChat }
    );
    expect({
      declined,
      ran: server.ran,
      waiting: await waitingFor(anna),
    }).toStrictEqual({
      declined: 1,
      ran: [{ tool: "mail.send", input: confirmed.input }],
      waiting: [],
    });
    // Anna's confirmation and what the sweep declined, and no refusal:
    // nobody was refused anything.
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.confirmed", actor: "person", outcome: null },
      { action: "connection.call", actor: "agent", outcome: "ok" },
      { action: "connection.action.declined", actor: "person", outcome: null },
    ]);
  });

  it("declined by its person as its chat's sweep takes it first is refused to them as not found, and recorded as refused", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    const held = await heldFor(anna);
    // The chat is forgotten once Anna's press found the action, before it
    // takes it.
    let swept: Promise<number> | undefined;
    const pressed = await outcome(
      takeHeldAction(
        {
          ...env,
          DB: racingDb(async () => {
            swept ??= declineChatActions(env, { person: anna, ...originChat });
            await swept;
          }),
        },
        anna,
        await heldRowFor(env, anna, held.id, "decline"),
        "decline"
      )
    );
    expect({ pressed, swept: await swept }).toStrictEqual({
      pressed: "connect.pending_not_found",
      swept: 1,
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.declined", actor: "person", outcome: null },
      {
        action: "connection.action.decline_refused",
        actor: "person",
        outcome: "connect.pending_not_found",
      },
    ]);
  });

  it("left when its chat is forgotten twice at once is declined once, by whichever sweep takes it, and neither records a refusal", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    for (const to of ["ben@acme.test", "cleo@acme.test", "dan@acme.test"]) {
      // oxlint-disable-next-line no-await-in-loop -- held one after the other
      await hold(inChat(anna), mail(connectionId, to));
    }
    // The other sweep runs whole once this one has read the chat's held
    // actions, before it declines any of them.
    let other: Promise<number> | undefined;
    const first = await declineChatActions(
      {
        ...env,
        DB: racingDb(async () => {
          other ??= declineChatActions(env, { person: anna, ...originChat });
          await other;
        }),
      },
      { person: anna, ...originChat }
    );
    expect({
      first,
      other: await other,
      waiting: await waitingFor(anna),
    }).toStrictEqual({ first: 0, other: 3, waiting: [] });
    const declined = {
      action: "connection.action.declined",
      actor: "person",
      outcome: null,
    };
    const held = { action: "connection.call", actor: "agent", outcome: "held" };
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      held,
      held,
      held,
      declined,
      declined,
      declined,
    ]);
  });

  it("nothing of core's waits on any more is declined for its person once, however often core asks, and one never held is no refusal", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    const held = await heldFor(anna);
    const neverHeld = crypto.randomUUID();
    // Core asks again after a crash, not knowing the first one landed.
    const first = await exports.default.declineUnwaited({
      userId: anna.userId,
      id: held.id,
    });
    const again = await exports.default.declineUnwaited({
      userId: anna.userId,
      id: held.id,
    });
    const unknown = await exports.default.declineUnwaited({
      userId: anna.userId,
      id: neverHeld,
    });
    const events = await audit.events();
    expect({
      first,
      again,
      unknown,
      ran: server.ran,
      left: await leftFor(connectionId),
      aboutUnknown: events.filter(
        ({ detail }) => detail.pendingActionId === neverHeld
      ),
    }).toStrictEqual({
      first: true,
      again: false,
      unknown: false,
      ran: [],
      left: { held: [], answers: [] },
      aboutUnknown: [],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.declined", actor: "system", outcome: null },
    ]);
    // The one decline, whole: core's own, of Anna's held action.
    const made: unknown = expect.any(String);
    expect(
      events.filter(({ action }) => action === "connection.action.declined")
    ).toStrictEqual([
      {
        id: made,
        at: made,
        source: "connect",
        actor: { type: "system" },
        action: "connection.action.declined",
        target: { type: "connection", id: connectionId },
        provenance: [],
        detail: {
          pendingActionId: held.id,
          action: "mail.send",
          resource: null,
          subjectType: "agent",
          subjectId: "agent-chat",
          onBehalfOf: anna.userId,
          mode: "interactive",
          inputHash: held.inputHash,
        },
      },
    ]);
  });

  it("nothing of core's waits on any more, and that its person decides as core declines it, stays as they decided it, recorded as theirs alone", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const calls = [
      mail(connectionId, "ben@acme.test"),
      mail(connectionId, "cleo@acme.test"),
    ];
    for (const call of calls) {
      // oxlint-disable-next-line no-await-in-loop -- held one after the other
      await hold(inChat(anna), call);
    }
    const waiting = await waitingFor(anna);
    const confirmedHeld = waiting.find(
      ({ idempotencyKey }) => idempotencyKey === calls[0]?.idempotencyKey
    );
    const declinedHeld = waiting.find(
      ({ idempotencyKey }) => idempotencyKey === calls[1]?.idempotencyKey
    );
    if (confirmedHeld === undefined || declinedHeld === undefined) {
      throw new Error("Expected held actions");
    }
    // Anna presses each card once core's decline found the action, before
    // it takes it: Confirm on one, Decline on the other.
    const declinedAs = async (
      held: PendingAction,
      press: () => Promise<unknown>
    ): Promise<boolean> => {
      let pressed: Promise<unknown> | undefined;
      return await declineUnwaited(
        {
          ...env,
          DB: racingDb(async () => {
            pressed ??= press();
            await pressed;
          }),
        },
        { userId: anna.userId, id: held.id }
      );
    };
    const afterConfirm = await declinedAs(
      confirmedHeld,
      async () => await confirm(anna, confirmedHeld)
    );
    const afterDecline = await declinedAs(declinedHeld, async () => {
      await decline(anna, declinedHeld);
    });
    expect({
      afterConfirm,
      afterDecline,
      ran: server.ran,
      waiting: await waitingFor(anna),
    }).toStrictEqual({
      afterConfirm: false,
      afterDecline: false,
      ran: [{ tool: "mail.send", input: calls[0]?.input }],
      waiting: [],
    });
    // Anna's own decisions, and no refusal: nobody was refused anything.
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.confirmed", actor: "person", outcome: null },
      { action: "connection.call", actor: "agent", outcome: "ok" },
      { action: "connection.action.declined", actor: "person", outcome: null },
    ]);
  });

  it("is declined as nothing waits on it any more only for its own person: another's is refused as not found, and recorded as refused", async () => {
    const anna = someone();
    const ben = someone();
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    const held = await heldFor(anna);
    const byBen = await outcome(
      exports.default.declineUnwaited({ userId: ben.userId, id: held.id })
    );
    const events = await audit.events();
    const stillWaiting = await waitingFor(anna);
    expect({
      byBen,
      stillWaiting: stillWaiting.map(({ id }) => id),
      refused: events
        .filter(({ action }) => action === "connection.action.decline_refused")
        .map(({ actor, detail }) => ({
          actor,
          pendingActionId: detail.pendingActionId,
          reason: detail.reason,
        })),
    }).toStrictEqual({
      byBen: "connect.pending_not_found",
      stillWaiting: [held.id],
      refused: [
        {
          actor: { type: "system" },
          pendingActionId: held.id,
          reason: "connect.pending_not_found",
        },
      ],
    });
  });

  it("without a key of its caller's is held under one connect makes, once however often it is asked while it waits, and runs once when confirmed", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    const first = await hold(inChat(anna), call);
    // The model asks again, and twice at once: the same action each time.
    const repeats = await Promise.all([
      hold(inChat(anna), call),
      hold(inChat(anna), call),
    ]);
    // Another input, another chat, another person: each an action of its own.
    const other = await hold(inChat(anna), {
      ...call,
      input: { to: "cleo@acme.test", subject: "Invoice" },
    });
    const elsewhere = await hold(inChat(anna), call, {
      origin: {
        ...chatOrigin,
        context: {
          type: "chat",
          workspaceId: "workspace-1",
          chatId: "chat-2",
        },
      },
    });
    const ben = someone();
    await hold(inChat(ben), call);
    const waiting = await waitingFor(anna);
    const held = waiting.find(({ id }) => id === first.pending?.id);
    if (held === undefined) {
      throw new Error("Expected the first call's held action");
    }
    const confirmed = await confirm(anna, held);
    // Decided: asked again, it is a new action.
    const after = await hold(inChat(anna), call);
    expect({
      repeats: repeats.map(({ pending }) => pending?.id),
      waiting: new Set(waiting.map(({ id }) => id)),
      bens: await waitingFor(ben),
      confirmed: confirmed.output,
      ran: server.ran,
      again: await outcome(confirm(anna, held)),
      after: after.pending?.id === first.pending?.id,
    }).toStrictEqual({
      repeats: [first.pending?.id, first.pending?.id],
      waiting: new Set([
        first.pending?.id,
        other.pending?.id,
        elsewhere.pending?.id,
      ]),
      bens: [expect.objectContaining({ input: JSON.stringify(call.input) })],
      confirmed: '{"sent":"ben@acme.test"}',
      ran: [{ tool: "mail.send", input: call.input }],
      again: "connect.pending_not_found",
      after: false,
    });
    expect(new Set(waiting.map(({ id }) => id)).size).toBe(3);
  });

  it("is found again by its ID only by the chat that asked, and its outcome read only with a capability for that very call", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      // The chat of `chatOrigin`.
      workspaceId: "workspace-1",
      chatId: "chat-1",
    };
    const send = await hold(inChat(anna), call);
    const archive = await hold(inChat(anna), {
      connectionId,
      action: "mail.archive",
      input: {},
    });
    // One under a key of its caller's: only a repeat of the call finds it.
    const keyed = await hold(inChat(anna), mail(connectionId, "dan@acme.test"));
    const id = send.pending?.id ?? "";
    const callOf = async (request: object = {}) =>
      await exports.default.heldCall({ ...chat, id, ...request });
    const ended = async (
      held: HeldCall,
      signed: Signed & { resource?: string } = {},
      authority = inChat(anna)
    ) => await readOutcome(authority, held, signed);
    const sent = await callOf();
    const archived = await callOf({ id: archive.pending?.id });
    const whileWaiting = await ended(sent);
    const others = await Promise.all(
      [
        { chatId: "chat-2" },
        { onBehalfOf: someone().userId },
        { agentId: "agent-other" },
        { id: crypto.randomUUID() },
        { id: keyed.pending?.id },
      ].map(async (request) => await outcome(callOf(request)))
    );
    const waiting = await waitingFor(anna);
    const heldOf = (pendingId: string | undefined): PendingAction => {
      const held = waiting.find((each) => each.id === pendingId);
      if (held === undefined) {
        throw new Error("Expected the held action");
      }
      return held;
    };
    await confirm(anna, heldOf(id));
    await decline(anna, heldOf(archive.pending?.id));
    expect({
      sent,
      whileWaiting,
      others,
      confirmed: await ended(sent),
      declined: await ended(archived),
      // Decided, it is still only its own chat's.
      elsewhere: await outcome(callOf({ chatId: "chat-2" })),
      // A capability for another resource, or another agent's, reads
      // nothing.
      otherResource: await outcome(ended(sent, { resource: "other" })),
      otherAgent: await outcome(ended(sent, {}, inChat(anna, "agent-other"))),
      confirming: await outcome(
        ended(sent, { decision: { kind: "confirm", pendingActionId: id } })
      ),
    }).toStrictEqual({
      sent: {
        connectionId,
        connectionName: "Mail",
        resource: null,
        action: "mail.send",
        idempotencyKey: `chat-1:${id}`,
        state: "waiting",
      },
      whileWaiting: { state: "waiting" },
      others: others.map(() => "connect.pending_not_found"),
      confirmed: {
        state: "done",
        result: {
          output: '{"sent":"ben@acme.test"}',
          provenance: [`${mailConnector}/mail.send`],
        },
      },
      declined: { state: "declined" },
      elsewhere: "connect.pending_not_found",
      otherResource: "connect.pending_not_found",
      otherAgent: "connect.pending_not_found",
      confirming: "capability.invalid",
    });
    // Each read is recorded as a call is: waiting, handed over, refused.
    const events = await eventsFor(connectionId);
    expect(
      events.slice(events.findIndex(({ outcome: end }) => end === "held") + 3)
    ).toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.confirmed", actor: "person", outcome: null },
      { action: "connection.call", actor: "agent", outcome: "ok" },
      { action: "connection.action.declined", actor: "person", outcome: null },
      { action: "connection.call", actor: "agent", outcome: "replayed" },
      { action: "connection.call", actor: "agent", outcome: "refused" },
      { action: "connection.call", actor: "agent", outcome: "refused" },
      { action: "connection.call", actor: "agent", outcome: "refused" },
      { action: "connection.call", actor: "agent", outcome: "refused" },
    ]);
    // Declined, it left its key spent and nothing of its input.
    const { held, answers } = await leftFor(connectionId);
    expect({
      held: held.map(({ id: left }) => left),
      declined: answers
        .filter(({ state }) => state === "declined")
        .map(({ action, output, provenance }) => ({
          action,
          output,
          provenance,
        })),
    }).toStrictEqual({
      held: [keyed.pending?.id],
      declined: [
        { action: "mail.archive", output: "declined", provenance: null },
      ],
    });
  });

  it("is never nowhere as its confirmation takes it: read between its taking and its send, it is being sent, and it is sent once", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    const sent = await hold(inChat(anna), call);
    const id = sent.pending?.id ?? "";
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      workspaceId: "workspace-1",
      chatId: "chat-1",
      id,
    };
    // The confirmation's call stops at its first look at the server, after
    // the action was taken: the moment the chat once read as nowhere.
    await staleToolList(connectionId);
    const gate = { reached: false, open: false };
    server.listGate = async () => {
      if (gate.reached) {
        return;
      }
      gate.reached = true;
      await vi.waitFor(
        () => {
          if (!gate.open) {
            throw new Error("Not yet");
          }
        },
        { timeout: 10_000, interval: 1 }
      );
    };
    const confirming = confirm(anna, await heldFor(anna));
    await vi.waitFor(() => {
      if (!gate.reached) {
        throw new Error("Not yet");
      }
    });
    const between = await exports.default.heldCall(chat);
    const read = await readOutcome(inChat(anna), between, {});
    gate.open = true;
    const confirmed = await confirming;
    const after = await exports.default.heldCall(chat);
    expect({
      between: between.state,
      read,
      confirmed: confirmed.output,
      after: after.state,
      ran: server.ran.length,
    }).toStrictEqual({
      between: "sending",
      read: { state: "sending" },
      confirmed: '{"sent":"ben@acme.test"}',
      after: "done",
      ran: 1,
    });
  });

  it("confirmed, and refused before it went out, says why it wasn't sent: never nowhere, never sent", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    const sent = await hold(inChat(anna), call);
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      workspaceId: "workspace-1",
      chatId: "chat-1",
      id: sent.pending?.id ?? "",
    };
    // The server turns connect's look at its tools away, once the action
    // was taken.
    await staleToolList(connectionId);
    server.refuseList = true;
    const refused = await outcome(confirm(anna, await heldFor(anna)));
    const held = await exports.default.heldCall(chat);
    expect({
      refused,
      state: held.state,
      // Why, as its card says it however often it is read again.
      reason: held.reason,
      read: await readOutcome(inChat(anna), held, {}),
      ran: server.ran.length,
    }).toStrictEqual({
      refused: "connect.server_unavailable",
      state: "failed",
      reason: "connect.server_unavailable",
      read: {
        state: "failed",
        reason: "connect.server_unavailable",
        output: null,
      },
      ran: 0,
    });
  });

  it("with files attached is refused for a connector's tool, held or not: only a native write takes files", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const bytes = Uint8Array.from(new TextEncoder().encode("alpha"));
    const call = {
      ...mail(connectionId),
      idempotencyKey: "run-1:files",
      attachments: { [await sha256HexOfBytes(bytes)]: bytes },
    };
    const refused = [
      await outcome(callAs(agentFor(anna.userId), call)),
      await outcome(hold(inChat(anna), call)),
    ];
    expect({
      refused,
      waiting: await waitingFor(anna),
      ran: server.ran,
    }).toStrictEqual({
      refused: ["connect.invalid", "connect.invalid"],
      waiting: [],
      ran: [],
    });
  });

  it("runs once when confirmed twice at the same moment", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    const held = await heldFor(anna);
    const outcomes = await Promise.all([
      outcome(confirm(anna, held)),
      outcome(confirm(anna, held)),
    ]);
    expect({
      outcomes: outcomes.toSorted(),
      ran: server.ran.length,
    }).toStrictEqual({ outcomes: ["connect.pending_not_found", "ok"], ran: 1 });
  });

  it("is confirmed by nobody but the person it waits for, whatever they hold", async () => {
    const anna = someone();
    const ben = someone("admin");
    const staff: ConnectionPerson = { ...someone("admin"), staff: true };
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    const held = await heldFor(anna);
    const attempts = await Promise.all([
      outcome(confirm(ben, held, { authority: inChat(ben) })),
      outcome(confirm(ben, held, { authority: inChat(anna) })),
      outcome(confirm(staff, held, { authority: inChat(staff) })),
      // Anna's own session, with a capability for someone else...
      outcome(confirm(anna, held, { authority: inChat(ben) })),
      // ...for another agent, or the agent's own workflow...
      outcome(confirm(anna, held, { authority: inChat(anna, "agent-other") })),
      outcome(
        confirm(anna, held, {
          authority: agentFor(anna.userId, "agent-chat", "workflow"),
        })
      ),
      // ...or the agent's own call's capability, which confirms nothing.
      outcome(confirm(anna, held, { signed: { decision: undefined } })),
    ]);
    const stillWaiting = await waitingFor(anna);
    expect({
      attempts,
      benList: await waitingFor(ben),
      ran: server.ran,
      stillWaiting: stillWaiting.map(({ id }) => id),
    }).toStrictEqual({
      attempts: [
        "connect.pending_not_found",
        "connect.pending_not_found",
        "connect.pending_not_found",
        "capability.invalid",
        "capability.invalid",
        "capability.invalid",
        "capability.invalid",
      ],
      benList: [],
      ran: [],
      stillWaiting: [held.id],
    });
    // Every attempt is recorded, under whoever made it.
    const audited = await audit.events();
    expect(
      audited
        .filter(({ action }) => action === "connection.action.confirm_refused")
        .map(({ actor }) => actor.type)
        .toSorted()
    ).toStrictEqual([
      "person",
      "person",
      "person",
      "person",
      "person",
      "person",
      "staff",
    ]);
  });

  it("isn't run by a confirmation's capability outside confirming it", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    await expect(
      outcome(
        callAs(inChat(anna), call, {
          origin: chatOrigin,
          decision: { kind: "confirm", pendingActionId: held.id },
        })
      )
    ).resolves.toBe("capability.invalid");
    expect({ ran: server.ran, waiting: await waitingFor(anna) }).toStrictEqual({
      ran: [],
      waiting: [held],
    });
  });

  it("runs only for the action, connection and App or agent it was held for", async () => {
    const anna = someone();
    const [connectionId, otherConnection] = await Promise.all([
      addConnection(),
      addConnection(),
    ]);
    const crm = appFor(anna.userId, "app-crm");
    await hold({ ...crm, mode: "interactive" }, mail(connectionId));
    const held = await heldFor(anna);
    const attempts = await Promise.all([
      outcome(confirm(anna, held, { authority: inChat(anna) })),
      outcome(
        confirm(anna, held, {
          authority: {
            ...appFor(anna.userId, "app-other"),
            mode: "interactive",
          },
        })
      ),
      outcome(
        confirm(anna, held, {
          authority: { ...crm, mode: "interactive" },
          call: { connectionId: otherConnection },
        })
      ),
      outcome(
        confirm(anna, held, {
          authority: { ...crm, mode: "interactive" },
          call: { action: "mail.archive" },
        })
      ),
      outcome(
        confirm(anna, held, {
          authority: { ...crm, mode: "interactive" },
          call: { idempotencyKey: "chat-1:other" },
        })
      ),
    ]);
    expect({ attempts, ran: server.ran }).toStrictEqual({
      attempts: [
        "capability.invalid",
        "capability.invalid",
        "capability.invalid",
        "capability.invalid",
        "capability.invalid",
      ],
      ran: [],
    });
    await confirm(anna, held, { authority: { ...crm, mode: "interactive" } });
    expect(server.ran).toHaveLength(1);
  });

  it("runs only with a confirmation of exactly it, from where it was held: never with a resolution's capability", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const crm = {
      ...appFor(anna.userId, "app-crm"),
      mode: "interactive" as const,
    };
    await hold(crm, mail(connectionId));
    const held = await heldFor(anna);
    const refusal = async (
      signed: Signed,
      authority: Authority = crm
    ): Promise<string> =>
      await outcome(confirm(anna, held, { authority, signed }));
    const attempts = {
      resolution: await refusal({
        decision: { kind: "resolve", choice: "not_happened", claimedAt: 0 },
      }),
      anotherAction: await refusal({
        decision: { kind: "confirm", pendingActionId: crypto.randomUUID() },
      }),
      otherVersion: await refusal({}, { ...crm, appVersion: 2 }),
      otherPermission: await refusal({
        origin: { ...chatOrigin, permissionId: "permission-other" },
      }),
      otherContext: await refusal({
        origin: {
          ...chatOrigin,
          context: {
            type: "chat",
            workspaceId: "workspace-1",
            chatId: "chat-2",
          },
        },
      }),
      withBinding: await refusal({
        origin: {
          ...chatOrigin,
          binding: {
            id: "binding-mail",
            declarationHash: "a".repeat(64),
            fingerprint: "b".repeat(64),
          },
        },
      }),
    };
    const waiting = await waitingFor(anna);
    expect({
      attempts,
      ran: server.ran,
      waiting: waiting.map(({ id }) => id),
    }).toStrictEqual({
      attempts: {
        resolution: "capability.invalid",
        anotherAction: "capability.invalid",
        otherVersion: "capability.invalid",
        otherPermission: "capability.invalid",
        otherContext: "capability.invalid",
        withBinding: "capability.invalid",
      },
      ran: [],
      waiting: [held.id],
    });
    await confirm(anna, held, { authority: crm });
    expect(server.ran).toHaveLength(1);
  });

  it("runs only with the input its person was shown", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    const otherHash = "0".repeat(64);
    await expect(
      outcome(confirm(anna, held, { inputHash: otherHash }))
    ).resolves.toBe("connect.pending_changed");
    await expect(waitingFor(anna)).resolves.toStrictEqual([held]);
    await confirm(anna, held);
    expect(server.ran).toStrictEqual([
      { tool: "mail.send", input: call.input },
    ]);
  });

  it("is dropped when declined, leaving nothing but its event", async () => {
    const anna = someone();
    const ben = someone();
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    const held = await heldFor(anna);
    const byBen = await outcome(decline(ben, held));
    const stillWaiting = await waitingFor(anna);
    await decline(anna, held);
    expect({
      byBen,
      stillWaiting: stillWaiting.map(({ id }) => id),
      confirmed: await outcome(confirm(anna, held)),
      ran: server.ran,
      left: await leftFor(connectionId),
    }).toStrictEqual({
      byBen: "connect.pending_not_found",
      stillWaiting: [held.id],
      confirmed: "connect.pending_not_found",
      ran: [],
      left: { held: [], answers: [] },
    });
    const events = await eventsFor(connectionId);
    expect(
      events.filter(({ action }) => action === "connection.action.declined")
    ).toStrictEqual([
      { action: "connection.action.declined", actor: "person", outcome: null },
    ]);
  });

  it("isn't taken while its connection is inactive or reaches another account", async () => {
    const anna = someone();
    const [gone, moved] = await Promise.all([
      addConnection({ accountId: `account-${crypto.randomUUID()}` }),
      addConnection({ accountId: `account-${crypto.randomUUID()}` }),
    ]);
    await hold(inChat(anna), mail(gone));
    await hold(inChat(anna), mail(moved));
    const waiting = await waitingFor(anna);
    const heldOn = (connectionId: string): PendingAction => {
      const held = waiting.find((each) => each.connectionId === connectionId);
      if (held === undefined) {
        throw new Error("No held action");
      }
      return held;
    };
    const db = drizzle(env.DB);
    await db
      .update(connections)
      .set({ status: "needs_reauth" })
      .where(eq(connections.id, gone));
    await db
      .update(connections)
      .set({ accountId: `account-${crypto.randomUUID()}` })
      .where(eq(connections.id, moved));
    const refused = {
      gone: await outcome(confirm(anna, heldOn(gone))),
      moved: await outcome(confirm(anna, heldOn(moved))),
    };
    const stillWaiting = await waitingFor(anna);
    const audited = await audit.events();
    expect({
      ...refused,
      ran: server.ran,
      // Refused before they were taken: they keep waiting, not confirmed.
      stillWaiting: stillWaiting.length,
      events: audited
        .filter(({ action }) => action.startsWith("connection.action."))
        .map(({ action, detail }) => `${action} ${String(detail.reason)}`)
        .toSorted(),
    }).toStrictEqual({
      gone: "connect.connection_inactive",
      moved: "connect.connection_changed",
      ran: [],
      stillWaiting: 2,
      events: [
        "connection.action.confirm_refused connect.connection_changed",
        "connection.action.confirm_refused connect.connection_inactive",
      ],
    });
  });

  it("is dropped by a disconnect retried after the connection was already stopped", async () => {
    const anna = someone();
    const admin = someone("admin");
    const connectionId = await addConnection();
    await hold(inChat(anna), mail(connectionId));
    // As a disconnect that stopped the connection, then failed to drop.
    await drizzle(env.DB)
      .update(connections)
      .set({ status: "disconnected" })
      .where(eq(connections.id, connectionId));
    const again = await exports.default.disconnect({
      person: admin,
      connectionId,
    });
    expect({
      again,
      waiting: await waitingFor(anna),
      left: await leftFor(connectionId),
    }).toStrictEqual({
      again: { revoked: false },
      waiting: [],
      left: { held: [], answers: [] },
    });
  });

  it("are all dropped by a disconnect, however many, a batch at a time", async () => {
    const anna = someone();
    const admin = someone("admin");
    const connectionId = await addConnection();
    const { pending } = await hold(inChat(anna), mail(connectionId));
    const db = drizzle(env.DB);
    const held = await db
      .select()
      .from(pendingActions)
      .where(eq(pendingActions.id, pending?.id ?? ""))
      .get();
    if (held === undefined) {
      throw new Error("Nothing held");
    }
    // More than two of a drop's batches, as many calls would leave them.
    const [one, ...more] = Array.from({ length: 120 }, (_, index) =>
      db.insert(pendingActions).values({
        ...held,
        id: crypto.randomUUID(),
        idempotencyKey: `chat-1:${crypto.randomUUID()}`,
        createdAt: new Date(held.createdAt.getTime() + index),
      })
    );
    if (one === undefined) {
      throw new Error("Nothing to insert");
    }
    await db.batch([one, ...more]);
    await exports.default.disconnect({ person: admin, connectionId });
    const audited = await audit.events();
    const dropped = audited.filter(
      ({ action, target }) =>
        action === "connection.action.dropped" && target?.id === connectionId
    );
    expect({
      left: await leftFor(connectionId),
      dropped: dropped.length,
      once: new Set(dropped.map(({ detail }) => detail.pendingActionId)).size,
    }).toStrictEqual({
      left: { held: [], answers: [] },
      dropped: 121,
      once: 121,
    });
  });

  it("is listed apart by where it was held: in Grasp, or in a chat app's conversation, each list as long as its own, however many the other holds", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    // Held in Grasp first, then more in a chat app than a list answers.
    const inGrasp = await hold(inChat(anna), mail(connectionId));
    const { pending } = await hold(inChat(anna), mail(connectionId), {
      chatApp: true,
    });
    const db = drizzle(env.DB);
    const held = await db
      .select()
      .from(pendingActions)
      .where(eq(pendingActions.id, pending?.id ?? ""))
      .get();
    if (held === undefined) {
      throw new Error("Nothing held");
    }
    const [one, ...more] = Array.from({ length: 220 }, (_, index) =>
      db.insert(pendingActions).values({
        ...held,
        id: crypto.randomUUID(),
        idempotencyKey: `chat-1:${crypto.randomUUID()}`,
        createdAt: new Date(held.createdAt.getTime() + index + 1),
      })
    );
    if (one === undefined) {
      throw new Error("Nothing to insert");
    }
    await db.batch([one, ...more]);
    const listed = async (heldIn: "grasp" | "chat_app") =>
      await exports.default.listPendingActions(anna, heldIn);
    const [grasp, chatApp] = [await listed("grasp"), await listed("chat_app")];
    expect({
      grasp: grasp.map(({ id }) => id),
      chatApp: chatApp.length,
      chatAppHoldsGrasps: chatApp.some(({ id }) => id === inGrasp.pending?.id),
    }).toStrictEqual({
      grasp: [inGrasp.pending?.id],
      chatApp: 200,
      chatAppHoldsGrasps: false,
    });
  });

  it("is dropped with its event when its connection is disconnected, or its person removed", async () => {
    const anna = someone();
    const admin = someone("admin");
    const [shared, other] = await Promise.all([
      addConnection(),
      addConnection(),
    ]);
    await hold(inChat(anna), mail(shared));
    await hold(inChat(anna), mail(other));
    await exports.default.disconnect({ person: admin, connectionId: shared });
    const afterDisconnect = await waitingFor(anna);
    await exports.default.disconnectPersonal({
      person: null,
      ownerUserIds: [anna.userId],
    });
    const audited = await audit.events();
    expect({
      afterDisconnect: afterDisconnect.map(({ connectionId }) => connectionId),
      afterRemoval: await waitingFor(anna),
      left: [await leftFor(shared), await leftFor(other)],
      dropped: audited
        .filter(({ action }) => action === "connection.action.dropped")
        .map(({ actor, target, detail }) => ({
          actor: actor.type,
          connectionId: target?.id,
          reason: detail.reason,
        })),
      ran: server.ran,
    }).toStrictEqual({
      afterDisconnect: [other],
      afterRemoval: [],
      left: [
        { held: [], answers: [] },
        { held: [], answers: [] },
      ],
      dropped: [
        {
          actor: "person",
          connectionId: shared,
          reason: "connection.disconnected",
        },
        { actor: "system", connectionId: other, reason: "person.removed" },
      ],
      ran: [],
    });
  });

  it("runs at most once when its call fails after it was taken", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    // The mail goes out, and its answer is lost on the way back.
    server.network = "drop";
    const confirmed = await outcome(confirm(anna, held));
    expect({
      confirmed,
      again: await outcome(confirm(anna, held)),
      // The agent asking again learns the outcome is unknown: never re-sent.
      repeat: await outcome(hold(inChat(anna), call)),
      ran: server.ran.length,
    }).toStrictEqual({
      confirmed: "connect.outcome_unknown",
      again: "connect.pending_not_found",
      repeat: "connect.outcome_unknown",
      ran: 1,
    });
  });

  it("reads as of unknown outcome at once when something unexpected fails after it was taken, never as being sent", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    const sent = await hold(inChat(anna), call);
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      workspaceId: "workspace-1",
      chatId: "chat-1",
      id: sent.pending?.id ?? "",
    };
    // The mail goes out, its answer lost on the way back, and the database
    // fails the first write that would end the call's claim.
    server.network = "drop";
    const prepare = env.DB.prepare.bind(env.DB);
    let failed = false;
    vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
      if (!failed && query.startsWith('update "idempotent_calls" set')) {
        failed = true;
        throw new Error("D1 is unavailable");
      }
      return prepare(query);
    });
    const confirmed = await outcome(confirm(anna, await heldFor(anna)));
    vi.restoreAllMocks();
    const held = await exports.default.heldCall(chat);
    expect({
      failed,
      confirmed,
      state: held.state,
      read: await readOutcome(inChat(anna), held, {}),
      ran: server.ran.length,
    }).toStrictEqual({
      failed: true,
      confirmed: "connect.outcome_unknown",
      state: "unknown",
      read: { state: "unknown", reason: "connect.outcome_unknown" },
      ran: 1,
    });
  });

  it("frees its key when the server turns it away before it was taken", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const call = mail(connectionId);
    await hold(inChat(anna), call);
    const held = await heldFor(anna);
    // The server refuses connect's look at its tools, before the key is
    // taken. (Once it is, any refusal spends it; idempotency.test.ts.)
    await staleToolList(connectionId);
    server.refuseList = true;
    const refused = await outcome(confirm(anna, held));
    await hold(inChat(anna), call);
    const again = await heldFor(anna);
    await confirm(anna, again);
    expect({
      refused,
      heldAgain: again.id !== held.id,
      ran: server.ran.length,
    }).toStrictEqual({
      refused: "connect.server_unavailable",
      heldAgain: true,
      ran: 1,
    });
  });

  it("from a person using an App is held for them", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const inApp = {
      ...appFor(anna.userId, "app-crm"),
      mode: "interactive" as const,
    };
    const result = await callAs(inApp, mail(connectionId), {
      origin: appOrigin,
    });
    const held = await heldFor(anna);
    const confirmed = await confirm(anna, held, {
      authority: inApp,
      signed: { origin: appOrigin },
    });
    expect({
      pending: result.pending?.id,
      shown: held.context,
      confirmed: confirmed.output,
      ran: server.ran.length,
    }).toStrictEqual({
      pending: held.id,
      shown: appOrigin.context,
      confirmed: '{"sent":"ben@acme.test"}',
      ran: 1,
    });
  });

  it("of an App core removed are declined as expired, recorded, and its other Apps' wait on", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const removed = `app-${crypto.randomUUID()}`;
    const inApp = (appId: string) => ({
      ...appFor(anna.userId, appId),
      mode: "interactive" as const,
    });
    await callAs(inApp(removed), mail(connectionId), {
      origin: originOf(removed),
    });
    await callAs(inApp("app-crm"), mail(connectionId, "cleo@acme.test"), {
      origin: appOrigin,
    });
    await exports.default.dropForRemovedApp({ appId: removed });
    const waiting = await waitingFor(anna);
    const events = await eventsFor(connectionId);

    expect({
      waiting: waiting.map(({ context }) => context),
      expired: events.filter(
        ({ action, outcome: why }) =>
          action === "connection.action.expired" && why === "app.removed"
      ).length,
      refusesNonsense: await exports.default
        .dropForRemovedApp({ appId: removed, more: true })
        .then(() => "ok")
        .catch((error: unknown) => connectErrors.codeOf(error)),
    }).toStrictEqual({
      waiting: [appOrigin.context],
      expired: 1,
      refusesNonsense: "connect.invalid",
    });
  });

  it("made under a connection permission core revoked are dropped, recorded, and those made under another wait on", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const revoked = `permission-${crypto.randomUUID()}`;
    const inApp = {
      ...appFor(anna.userId, "app-crm"),
      mode: "interactive" as const,
    };
    await callAs(inApp, mail(connectionId), {
      origin: { ...appOrigin, permissionId: revoked },
    });
    await callAs(inApp, mail(connectionId, "cleo@acme.test"), {
      origin: appOrigin,
    });
    await exports.default.dropForBinding({ permissionId: revoked });
    const waiting = await waitingFor(anna);
    const events = await eventsFor(connectionId);

    expect({
      waiting: waiting.map(({ permissionId }) => permissionId),
      dropped: events.filter(
        ({ action, outcome: why }) =>
          action === "connection.action.dropped" && why === "permission.revoked"
      ).length,
      refusesBoth: await exports.default
        .dropForBinding({
          permissionId: revoked,
          appId: "app-crm",
          bindingId: "binding-mail",
        })
        .then(() => "ok")
        .catch((error: unknown) => connectErrors.codeOf(error)),
    }).toStrictEqual({
      waiting: [appOrigin.permissionId],
      dropped: 1,
      refusesBoth: "connect.invalid",
    });
  });

  it("keeps the inputs of calls an ended run didn't make, whatever their key, and drops its own", async () => {
    const anna = someone();
    const run = `run-${crypto.randomUUID()}`;
    const connectionId = await addConnection();
    const db = drizzle(env.DB);
    // Calls of unknown outcome, each keeping its input: the run's own, one
    // with the person there under a key of the run's shape, and another
    // run's whose ID is this one's and more.
    const kept = (key: string, mode: "interactive" | "workflow") => ({
      subjectType: "app" as const,
      subjectId: "app-b",
      onBehalfOf: anna.userId,
      connectionId,
      action: "send",
      idempotencyKey: key,
      inputHash: "0".repeat(64),
      state: "unknown" as const,
      createdAt: new Date(),
      claimedAt: new Date(),
      input: `{"key":"${key}"}`,
      origin: JSON.stringify({ mode }),
      listId: crypto.randomUUID(),
    });
    await db
      .insert(idempotentCalls)
      .values([
        kept(`${run}:task:send`, "workflow"),
        kept(`${run}:chosen`, "interactive"),
        kept(`${run}x:task:send`, "workflow"),
      ]);
    await exports.default.dropForEndedRuns({
      runs: [{ workflowId: "workflow-1", runId: run }],
    });
    const rows = await db
      .select({
        key: idempotentCalls.idempotencyKey,
        input: idempotentCalls.input,
      })
      .from(idempotentCalls)
      .where(eq(idempotentCalls.connectionId, connectionId));
    expect(
      rows
        .map(({ key, input }) => ({ key, kept: input !== null }))
        .toSorted((a, b) => a.key.localeCompare(b.key))
    ).toStrictEqual([
      { key: `${run}:chosen`, kept: true },
      { key: `${run}:task:send`, kept: false },
      { key: `${run}x:task:send`, kept: true },
    ]);
  });

  it("from a run isn't held", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const result = await callAs(appFor(anna.userId), mail(connectionId), {
      origin: runOrigin,
    });
    expect({
      output: result.output,
      waiting: await waitingFor(anna),
    }).toStrictEqual({ output: '{"sent":"ben@acme.test"}', waiting: [] });
  });

  it("lists the newest 200 waiting, newest first, and still confirms an older one", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const first = mail(connectionId);
    const { pending } = await hold(inChat(anna), first);
    const firstId = pending?.id ?? "";
    const db = drizzle(env.DB);
    const oldest = await db
      .select()
      .from(pendingActions)
      .where(eq(pendingActions.id, firstId))
      .get();
    if (oldest === undefined) {
      throw new Error("Nothing held");
    }
    // Two hundred newer ones, as more calls would leave them: one statement
    // each, as D1 binds at most 100 values to one.
    const [one, ...more] = Array.from({ length: 200 }, (_, index) =>
      db.insert(pendingActions).values({
        ...oldest,
        id: crypto.randomUUID(),
        idempotencyKey: `chat-1:${crypto.randomUUID()}`,
        createdAt: new Date(oldest.createdAt.getTime() + 1000 + index),
      })
    );
    if (one === undefined) {
      throw new Error("Nothing to insert");
    }
    await db.batch([one, ...more]);
    const listed = await waitingFor(anna);
    const found = await exports.default.pendingAction({
      person: anna,
      id: firstId,
    });
    if (found === null) {
      throw new Error("The oldest isn't found");
    }
    const requested = listed.map(({ requestedAt }) => Date.parse(requestedAt));
    await confirm(anna, found);
    expect({
      listed: listed.length,
      newestFirst: requested.every(
        (at, index) => index === 0 || at < (requested[index - 1] ?? at + 1)
      ),
      oldestListed: listed.some(({ id }) => id === firstId),
      ran: server.ran,
    }).toStrictEqual({
      listed: 200,
      newestFirst: true,
      oldestListed: false,
      ran: [{ tool: "mail.send", input: first.input }],
    });
  });
});

/** Moves the clock on by `ms`, as a night passing. */
const later = (ms: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
};

/**
 * Holds a mail from a Teams chat, as core signs it there: ending at
 * `heldUntil`, the company's midnight. Without a key of its own, as the
 * chat's agent calls, so connect makes one that carries the chat.
 */
const holdFromTeams = async (
  person: ConnectionPerson,
  connectionId: string,
  heldUntil: number
): Promise<PendingAction> => {
  const { idempotencyKey: _key, ...call } = mail(connectionId);
  await hold(inChat(person), call, { heldUntil });
  return await heldFor(person);
};

describe("a write held from a chat platform", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const hourMs = 60 * 60 * 1000;

  it("runs when pressed the same day, and says when it ends", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const midnight = Date.now() + hourMs;
    const held = await holdFromTeams(anna, connectionId, midnight);
    later(hourMs / 2);
    const { output } = await confirm(anna, held);
    expect({
      endsAt: held.endsAt,
      output,
      ran: server.ran.length,
    }).toStrictEqual({
      endsAt: new Date(midnight).toISOString(),
      output: '{"sent":"ben@acme.test"}',
      ran: 1,
    });
  });

  it("is never taken to be sent once its day ended, though the press was checked before it did: declined as expired, nothing claimed", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const held = await holdFromTeams(anna, connectionId, Date.now() + hourMs);
    // Read as the press is checked, still in its day; taken after it.
    const row = await heldRowFor(env, anna, held.id, "confirm");
    later(hourMs + 1);
    const taken = await outcome(
      takeToSend(env, anna, row, row.inputHash, {
        input: null,
        origin: "{}",
      })
    );
    const left = await leftFor(connectionId);
    expect({
      taken,
      ran: server.ran,
      held: left.held,
      answers: left.answers.map(({ state, output }) => ({ state, output })),
    }).toStrictEqual({
      taken: "connect.pending_expired",
      ran: [],
      held: [],
      answers: [{ state: "declined", output: "expired" }],
    });
  });

  it("reads as expired to the chat that held it once its day ended, before connect's clock drops it, and is declined as expired there and then, once however many read it", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const midnight = Date.now() + hourMs;
    const held = await holdFromTeams(anna, connectionId, midnight);
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      ...originChat,
      id: held.id,
    };
    const before = await exports.default.heldCall(chat);
    later(hourMs + 1);
    // Read twice at once: the chat, and a page of it.
    const after = await Promise.all([
      exports.default.heldCall(chat),
      exports.default.heldCall(chat),
    ]);
    const left = await leftFor(connectionId);
    // Connect's clock comes by after: nothing is left for it.
    await runMaintenance();
    expect({
      before: { state: before.state, endsAt: before.endsAt },
      after: after.map(({ state, endsAt }) => ({ state, endsAt })),
      stillHeld: left.held.map(({ id }) => id),
      spent: left.answers.map(({ state, output }) => ({ state, output })),
      pressed: await outcome(confirm(anna, held)),
      ran: server.ran,
    }).toStrictEqual({
      before: { state: "waiting", endsAt: midnight },
      after: [
        { state: "expired", endsAt: undefined },
        { state: "expired", endsAt: undefined },
      ],
      stillHeld: [],
      spent: [{ state: "declined", output: "expired" }],
      pressed: "connect.pending_not_found",
      ran: [],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      {
        action: "connection.action.expired",
        actor: "system",
        outcome: "expired",
      },
    ]);
  });

  it("reads as sent to the chat that held it once its person's Confirm took it just before its day ended, read after it ended: sent once, never expired", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const held = await holdFromTeams(anna, connectionId, Date.now() + hourMs);
    const chat = {
      agentId: "agent-chat",
      onBehalfOf: anna.userId,
      ...originChat,
      id: held.id,
    };
    // The chat's read finds the action still held. Its person's Confirm
    // takes it, still in its day, before the read goes on, which it does
    // only after the day ended.
    const prepare = env.DB.prepare.bind(env.DB);
    let raced = false;
    const thenConfirmed = (
      statement: D1PreparedStatement
    ): D1PreparedStatement =>
      new Proxy(statement, {
        get: (target, property) => {
          const value: unknown = Reflect.get(target, property);
          if (typeof value !== "function") {
            return value;
          }
          if (property === "bind") {
            return (...values: unknown[]) =>
              thenConfirmed(target.bind(...values));
          }
          return async (...args: unknown[]): Promise<unknown> => {
            const answer: unknown = await Reflect.apply(value, target, args);
            if (!raced) {
              raced = true;
              await confirm(anna, held);
              later(hourMs + 1);
            }
            return answer;
          };
        },
      });
    vi.spyOn(env.DB, "prepare").mockImplementation((query) =>
      !raced &&
      query.includes('from "pending_actions" left join "connections"') &&
      query.includes('"pending_actions"."idempotency_key" = ?')
        ? thenConfirmed(prepare(query))
        : prepare(query)
    );
    const read = await exports.default.heldCall(chat);
    vi.restoreAllMocks();
    // Connect's clock comes by after: nothing is left for it.
    await runMaintenance();
    const again = await exports.default.heldCall(chat);
    const left = await leftFor(connectionId);
    expect({
      raced,
      state: read.state,
      again: again.state,
      ran: server.ran.length,
      stillHeld: left.held,
    }).toStrictEqual({
      raced: true,
      state: "done",
      again: "done",
      ran: 1,
      stillHeld: [],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.action.confirmed", actor: "person", outcome: null },
      { action: "connection.call", actor: "agent", outcome: "ok" },
    ]);
  });

  it("runs nothing pressed after its day ended, is declined as expired, and is audited", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const held = await holdFromTeams(anna, connectionId, Date.now() + hourMs);
    later(hourMs + 1);
    const pressed = await outcome(confirm(anna, held));
    // Pressed again, or the same call asked again the next day.
    const again = await outcome(confirm(anna, held));
    const left = await leftFor(connectionId);
    expect({
      pressed,
      again,
      ran: server.ran,
      waiting: await waitingFor(anna),
      held: left.held,
      // Its chat is told it was declined; nothing of its input is kept.
      spent: left.answers.map(({ idempotencyKey, state, output, input }) => ({
        idempotencyKey,
        state,
        output,
        input,
      })),
    }).toStrictEqual({
      pressed: "connect.pending_expired",
      again: "connect.pending_not_found",
      ran: [],
      waiting: [],
      held: [],
      spent: [
        {
          idempotencyKey: held.idempotencyKey,
          state: "declined",
          output: "expired",
          input: null,
        },
      ],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      {
        action: "connection.action.expired",
        actor: "person",
        outcome: "expired",
      },
      {
        action: "connection.action.confirm_refused",
        actor: "person",
        outcome: "connect.pending_expired",
      },
      // The second press finds nothing: refused as for any action gone.
    ]);
  });

  it("records a press after its day ended as made on the chat platform it was pressed on", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const held = await holdFromTeams(anna, connectionId, Date.now() + hourMs);
    later(hourMs + 1);
    const pressed = await outcome(confirm(anna, held, { via: "teams" }));
    const events = await audit.events();
    const byAnna = { type: "person", userId: anna.userId, via: "teams" };
    expect({
      pressed,
      decided: events
        .filter(
          ({ target, action }) =>
            target?.id === connectionId && action !== "connection.call"
        )
        .map(({ action, actor }) => ({ action, actor })),
    }).toStrictEqual({
      pressed: "connect.pending_expired",
      decided: [
        { action: "connection.action.expired", actor: byAnna },
        { action: "connection.action.confirm_refused", actor: byAnna },
      ],
    });
  });

  it("is declined as expired by connect's clock once its day ended, pressed or not", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    await holdFromTeams(anna, connectionId, Date.now() + hourMs);
    // Before midnight the clock leaves it waiting.
    await runMaintenance();
    const before = await leftFor(connectionId);
    later(hourMs + 1);
    // Listed no more the moment its day is over.
    const listed = await waitingFor(anna);
    await runMaintenance();
    const after = await leftFor(connectionId);
    expect({
      before: before.held.length,
      listed,
      after: after.held,
      spent: after.answers.map(({ state, output }) => ({ state, output })),
    }).toStrictEqual({
      before: 1,
      listed: [],
      after: [],
      spent: [{ state: "declined", output: "expired" }],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      {
        action: "connection.action.expired",
        actor: "system",
        outcome: "expired",
      },
    ]);
  });

  it("whose day ends as its chat is forgotten is expired by the clock alone, and the sweep declines only the rest", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const midnight = Date.now() + hourMs;
    for (const [to, heldUntil] of [
      ["ben@acme.test", midnight],
      ["cleo@acme.test", midnight + 24 * hourMs],
    ] as const) {
      const { idempotencyKey: _key, ...call } = mail(connectionId, to);
      // oxlint-disable-next-line no-await-in-loop -- held one after the other
      await hold(inChat(anna), call, { heldUntil });
    }
    // Connect's clock passes midnight once the sweep has read the chat's
    // held actions, before it declines any of them.
    let expired: Promise<void> | undefined;
    const declined = await declineChatActions(
      {
        ...env,
        DB: racingDb(async () => {
          expired ??= expireHeldActions(env, new Date(midnight));
          await expired;
        }),
      },
      { person: anna, ...originChat }
    );
    expect({ declined, waiting: await waitingFor(anna) }).toStrictEqual({
      declined: 1,
      waiting: [],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      { action: "connection.call", actor: "agent", outcome: "held" },
      {
        action: "connection.action.expired",
        actor: "system",
        outcome: "expired",
      },
      { action: "connection.action.declined", actor: "person", outcome: null },
    ]);
  });

  it("whose day ends as core declines it, nothing of core's waiting on it any more, is expired by the clock alone", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const midnight = Date.now() + hourMs;
    const held = await holdFromTeams(anna, connectionId, midnight);
    // Connect's clock passes midnight once core's decline found the
    // action, before it takes it.
    let expired: Promise<void> | undefined;
    const declined = await declineUnwaited(
      {
        ...env,
        DB: racingDb(async () => {
          expired ??= expireHeldActions(env, new Date(midnight));
          await expired;
        }),
      },
      { userId: anna.userId, id: held.id }
    );
    expect({ declined, waiting: await waitingFor(anna) }).toStrictEqual({
      declined: false,
      waiting: [],
    });
    await expect(eventsFor(connectionId)).resolves.toStrictEqual([
      { action: "connection.call", actor: "agent", outcome: "held" },
      {
        action: "connection.action.expired",
        actor: "system",
        outcome: "expired",
      },
    ]);
  });

  it("asked again the next day is a new action with that day's end", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    const first = await hold(inChat(anna), call, {
      heldUntil: Date.now() + hourMs,
    });
    later(hourMs + 1);
    const tomorrow = Date.now() + 24 * hourMs;
    const second = await hold(inChat(anna), call, { heldUntil: tomorrow });
    const [waiting, ...others] = await waitingFor(anna);
    expect({
      fresh: second.pending?.id !== first.pending?.id,
      waiting: waiting?.id,
      endsAt: waiting?.endsAt,
      others,
    }).toStrictEqual({
      fresh: true,
      waiting: second.pending?.id,
      endsAt: new Date(tomorrow).toISOString(),
      others: [],
    });
  });

  it("from Grasp's own app still waits, however many days pass", async () => {
    const anna = someone();
    const connectionId = await addConnection();
    const { idempotencyKey: _key, ...call } = mail(connectionId);
    await hold(inChat(anna), call);
    later(30 * 24 * hourMs);
    await runMaintenance();
    const held = await heldFor(anna);
    const { output } = await confirm(anna, held);
    expect({ endsAt: held.endsAt, output }).toStrictEqual({
      endsAt: undefined,
      output: '{"sent":"ben@acme.test"}',
    });
  });
});

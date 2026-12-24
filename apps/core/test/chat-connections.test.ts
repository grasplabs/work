import type { AuditEvent } from "@grasp-os/shared/audit";
import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatUpdate } from "@grasp-os/shared/chat";
import { connectErrors } from "@grasp-os/shared/connect";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { permissionErrors } from "@grasp-os/shared/permissions";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { addSource } from "../src/brain/index.ts";
import { revokeChatPermissions } from "../src/chat-connections.ts";
import { ChatsRpc } from "../src/chats-rpc.ts";
import { chatSession } from "../src/durable-objects.ts";
import { retryDisconnects } from "../src/members.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { sessionRecheckMs } from "../src/session-check.ts";
import {
  askHolding,
  codeResults,
  codeStep,
  pausedReply,
  personalChatsOf,
  decidedHeld,
  says,
  withoutReadFrom,
  returnedText,
  setObjectEnv,
} from "./agent-chat.ts";
import { grantReviewed, racingDb, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { connectionRequestsOf, followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { outcome, signedInApi, uniqueWord } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// A chat's agent asking for a connection, and its person granting their
// own on a card in the chat (chat-connections.ts). These start from the
// ways it can fail: someone grants a connection that isn't theirs; a card
// replayed or forged; the agent asks for more than it may, or gets more
// than it asked for; a grant reaching past its chat (another chat, the
// chat deleted, the connection gone); an admin-hidden connector; and a
// decision nobody can trace.

const idp = mockIdp();

/** Signing people in and running turns can be slow on CI. */
const setUpTime = { timeout: 90_000 };

/** A chat's code step running `expression`, returning why it was refused. */
const tries = (expression: string) =>
  codeStep(
    `try { return await ${expression}; } catch (error) { return error.message; }`
  );

/** Asking for connection `connectionId` as `binding`, with `actions`. */
const asks = (
  connectionId: string,
  binding = "MAIL",
  actions: string[] = ["mail.search"]
) =>
  tries(
    `tools.requestConnection(${JSON.stringify({
      connectionId,
      actions,
      binding,
      reason: "To find the invoice you asked about.",
    })})`
  );

/** Searching mail through the connection named `binding`. */
const searches = (binding = "MAIL") =>
  tries(
    `tools.connectionsCall({ connection: "${binding}", action: "mail.search", input: { query: "invoice" } }).then(({ output }) => output)`
  );

/** A mail connection `owner` holds as their personal one. */
const personalMail = async (owner: string) =>
  await appConnection([], mailWithSearch, { owner });

/** Hides the catalog entry of the connector `connector`. */
const hideMail = async (admin: string, connector: string) => {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO hidden_connectors (source, connector_id, hidden_by, hidden_at) VALUES ('connector', ?, ?, ?)"
  )
    .bind(connector, admin, Date.now())
    .run();
};

type Stub = Awaited<ReturnType<typeof personalChatsOf>>["stub"];

/** What each code step of the chat returned, as the model read it. */
const results = async (stub: Stub, chatId: string): Promise<string[]> => {
  const steps = await codeResults(stub, chatId);
  return steps.map(({ text }) => withoutReadFrom(text));
};

/** What code step `index` of the chat returned. */
const resultAt = async (
  stub: Stub,
  chatId: string,
  index: number
): Promise<string | undefined> => {
  const all = await results(stub, chatId);
  return all[index];
};

/**
 * What the chat's agent was told: the requests `provider` was sent that
 * carry `asked`, the chat's question, each whole. A note isn't shown in
 * the chat; the agent reads it with its next request.
 */
const notes = (
  provider: Awaited<ReturnType<typeof personalChatsOf>>["provider"],
  asked: string
): string[] =>
  provider.requests
    .map(({ body }) => JSON.stringify(body).replaceAll('\\"', '"'))
    .filter((body) => body.includes(asked));

const returned = (value: unknown) => returnedText(value);

/** Any held call's ID, as a step's result names it. */
const anId: unknown = expect.any(String);

/** What a held call that ran answered, whatever it was. */
const answered: unknown = expect.anything();

/** A code step that caught a refusal and returned its message. */
const refusedWith = (message: string) => returnedText(message);

/** The permission events of the permission `id`, once there are `count`. */
const permissionEvents = async (
  id: string,
  count: number
): Promise<AuditEvent[]> => {
  const of = async () => {
    const events = await allEvents();
    return events.filter(
      ({ action, target, detail }) =>
        action.startsWith("permission.") &&
        target?.id === id &&
        detail.outcome !== "refused"
    );
  };
  await vi.waitFor(
    async () => {
      await expect(of()).resolves.toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  return await of();
};

/** A permission's status as stored, whoever may list it. */
const statusOf = async (id: string): Promise<string | undefined> => {
  const row = await env.DB.prepare(
    "SELECT status FROM permissions WHERE id = ?"
  )
    .bind(id)
    .first<{ status: string }>();
  return row?.status;
};

/** Whether `userId`'s removal still waits for the disconnect retry. */
const pending = async (userId: string): Promise<boolean> => {
  const row = await env.DB.prepare(
    "SELECT disconnected_at FROM users WHERE id = ?"
  )
    .bind(userId)
    .first<{ disconnected_at: number | null }>();
  return row?.disconnected_at === null;
};

interface Refused {
  action: string;
  by: string | null;
  target: string | null;
  reason: string;
}

/** A stable order for refusals, whichever landed first. */
const byFields = (one: Refused, other: Refused): number =>
  JSON.stringify(one).localeCompare(JSON.stringify(other));

/** The refused decisions on the requests `ids`, once there are `count`. */
const refusedDecisions = async (
  ids: string[],
  count: number
): Promise<Refused[]> => {
  const of = async () => {
    const events = await allEvents();
    return events.flatMap(({ action, actor, target, detail }) =>
      detail.outcome === "refused" && ids.includes(target?.id ?? "")
        ? [
            {
              action,
              by: "userId" in actor ? actor.userId : null,
              target: target?.id ?? null,
              reason: String(detail.reason),
            },
          ]
        : []
    );
  };
  await vi.waitFor(
    async () => {
      await expect(of()).resolves.toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  const refused = await of();
  return refused.toSorted(byFields);
};

describe("a connection the chat's agent asks for", setUpTime, () => {
  it("shows a private request after a members-only recall and keeps its words out of the audit log", async () => {
    const person = await signedInApi(idp, "user");
    const mail = await personalMail(person.userId);
    const topic = uniqueWord();
    const marker = uniqueWord().toUpperCase();
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `${topic} is led by ${marker}.`,
      readers: { kind: "members" },
    });
    const chats = await personalChatsOf(
      person.userId,
      asks(mail.id, marker),
      says("Please confirm.")
    );
    const { chat, ask } = await chats.newChat();
    await ask(`Who leads "${topic}"?`);
    expect(JSON.stringify(chats.provider.requests[0]?.body)).toContain(marker);
    const [request] = await connectionRequestsOf(person.api.chats, chat.id);
    expect(request?.binding).toBe(marker);
    const events = await permissionEvents(request?.id ?? "", 1);
    expect(JSON.stringify(events)).not.toContain(marker);
  });

  it("is granted by its person, from the chat, as asked, in that chat alone, and audited", async () => {
    const person = await signedInApi(idp, "user");
    const mail = await personalMail(person.userId);
    const chats = await personalChatsOf(
      person.userId,
      asks(mail.id),
      says("It waits for you."),
      searches(),
      says("Found it."),
      searches(),
      says("That chat can't."),
      tries(
        `tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: { to: "ben@acme.test", subject: "Invoice" } })`
      ),
      says("I may only search.")
    );
    const first = await chats.newChat();
    await first.ask("Find the invoice in my mail.");
    const other = await chats.newChat();
    const [request, ...more] = await connectionRequestsOf(
      person.api.chats,
      first.chat.id
    );
    const { id = "", requestedAt, ...shown } = request ?? {};
    expect({
      shown,
      requestedAt: typeof requestedAt,
      more: more.length,
    }).toStrictEqual({
      shown: {
        connectionId: mail.id,
        name: "mail",
        accountName: null,
        resource: null,
        actions: ["mail.search"],
        binding: "MAIL",
        reason: "To find the invoice you asked about.",
      },
      requestedAt: "string",
      more: 0,
    });
    // The other chat has nothing waiting.
    await expect(
      connectionRequestsOf(person.api.chats, other.chat.id)
    ).resolves.toStrictEqual([]);

    const listed = async () => {
      const list = await person.api.chats.list();
      return list.map((chat) => chat.id);
    };
    const before = await listed();
    // A later millisecond than the other chat was made in.
    await scheduler.wait(5);
    await person.api.chats.grantConnection(first.chat.id, id);
    const after = await listed();
    await first.ask("Now look.");
    await other.ask("Look here too.");
    await first.ask("Send it to Ben.");

    const notFound = connectErrors.create("connect.connection_not_found");
    const denied = permissionErrors.create("permission.denied");
    expect({
      first: await results(chats.stub, first.chat.id),
      other: await results(chats.stub, other.chat.id),
      waiting: await connectionRequestsOf(person.api.chats, first.chat.id),
      // The grant moves the chat up its person's list.
      listed: { before, after },
    }).toStrictEqual({
      first: [
        returned({ id, binding: "MAIL" }),
        returned({ messages: ["invoice-1"] }),
        // Only what was asked for: search, not send.
        refusedWith(denied.message),
      ],
      other: [refusedWith(notFound.message)],
      waiting: [],
      listed: {
        before: [other.chat.id, first.chat.id],
        after: [first.chat.id, other.chat.id],
      },
    });
    // The agent was told, in its chat only.
    const firstNotes = notes(chats.provider, "Now look.");
    const otherNotes = notes(chats.provider, "Look here too.");
    expect({
      first: firstNotes.some((note) =>
        note.includes('"MAIL" was granted, in this chat only')
      ),
      other: otherNotes.some((note) => note.includes('"MAIL" was granted')),
    }).toStrictEqual({ first: true, other: false });
    const events = await permissionEvents(id, 2);
    expect(
      events.map(({ action, actor, detail }) => ({
        action,
        actor,
        chat: detail.chat,
        actions: detail.actions,
      }))
    ).toStrictEqual([
      {
        action: "permission.requested",
        actor: {
          type: "agent",
          agentId: chats.agent.agentId,
          onBehalfOf: person.userId,
        },
        chat: first.chat.id,
        actions: "mail.search",
      },
      {
        action: "permission.granted",
        actor: { type: "person", userId: person.userId },
        chat: first.chat.id,
        actions: "mail.search",
      },
    ]);
  });

  it("once granted, still holds its writes for the person, and stops with the connection", async () => {
    const person = await signedInApi(idp, "user");
    const mail = await personalMail(person.userId);
    const invoice = { to: "ben@acme.test", subject: "Invoice INV-7" };
    const chats = await personalChatsOf(
      person.userId,
      asks(mail.id, "MAIL", ["mail.send", "mail.search"]),
      says("It waits for you."),
      tries(
        `tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(invoice)} })`
      ),
      says("Sent."),
      searches(),
      says("It is gone.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Send Ben the invoice.");
    const [request] = await connectionRequestsOf(person.api.chats, chat.id);
    await person.api.chats.grantConnection(chat.id, request?.id ?? "");

    let before: unknown;
    const answer = await askHolding(
      person,
      { id: chats.id, stub: chats.stub, chat, provider: chats.provider },
      ask("Go on."),
      async ({ held: [held] }) => {
        before = { sent: await mail.did(), held: held?.input };
        await person.api.chats.decide(chat.id, [
          {
            id: held?.id ?? "",
            decision: "approve",
            inputHash: held?.inputHash ?? "",
          },
        ]);
      }
    );
    const sent = await mail.did();
    await connectDb()
      .prepare("UPDATE connections SET status = 'disconnected' WHERE id = ?")
      .bind(mail.id)
      .run();
    await ask("Search again.");
    const steps = await codeResults(chats.stub, chat.id);
    const search = steps.at(2);
    expect({
      before,
      answer,
      sent,
      held: decidedHeld(chats.provider),
      search: search === undefined ? undefined : withoutReadFrom(search.text),
    }).toStrictEqual({
      before: {
        sent: { calls: 0, sent: [] },
        held: JSON.stringify(invoice),
      },
      answer: "Sent.",
      sent: { calls: 1, sent: [invoice] },
      held: [{ id: anId, action: "mail.send", output: answered }],
      // A connection that isn't active serves no tool connect can class.
      search: refusedWith(
        connectErrors.create("connect.class_unknown").message
      ),
    });
  });

  it("is granted only by the person whose chat and connection it is, once, exactly as stored", async () => {
    const person = await signedInApi(idp, "user");
    const someone = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await personalMail(person.userId);
    // First: someone else's chats, before this person's provider answers.
    const theirs = await personalChatsOf(someone.userId);
    const theirChat = await theirs.newChat();
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id, "MINE"),
      says("It waits.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Find the invoice.");
    const requests = await connectionRequestsOf(person.api.chats, chat.id);
    const idOf = (binding: string) =>
      requests.find((request) => request.binding === binding)?.id ?? "";
    expect(requests.map(({ binding }) => binding)).toStrictEqual(["MINE"]);

    expect({
      // Someone else, naming the person's chat, or their own.
      othersChat: await outcome(
        someone.api.chats.grantConnection(chat.id, idOf("MINE"))
      ),
      ownChat: await outcome(
        someone.api.chats.grantConnection(theirChat.chat.id, idOf("MINE"))
      ),
      // A card of no request, or of another chat's.
      forged: await outcome(
        person.api.chats.grantConnection(chat.id, crypto.randomUUID())
      ),
      notAnId: await outcome(person.api.chats.grantConnection(chat.id, "MINE")),
      // A personal one is its owner's alone.
      adminPersonal: await outcome(grantReviewed(admin.api, idOf("MINE"))),
    }).toStrictEqual({
      othersChat: "agent.chat_not_found",
      ownChat: "permission.not_found",
      forged: "permission.not_found",
      notAnId: "permission.not_found",
      adminPersonal: "permission.not_found",
    });

    await person.api.chats.grantConnection(chat.id, idOf("MINE"));
    // Replayed, or decided again the other way: it is decided.
    expect({
      again: await outcome(
        person.api.chats.grantConnection(chat.id, idOf("MINE"))
      ),
      denied: await outcome(
        person.api.chats.denyConnection(chat.id, idOf("MINE"))
      ),
    }).toStrictEqual({
      again: "permission.not_requested",
      denied: "permission.not_requested",
    });
    // Each decision refused past the chat check is on record, and why.
    const refused = await refusedDecisions([idOf("MINE")], 3);
    // An admin neither sees nor revokes the personal one.
    const listed = await admin.api.permissions.list(chats.agent);
    expect({
      refused,
      listed,
      revoke: await outcome(admin.api.permissions.revoke(idOf("MINE"))),
    }).toStrictEqual({
      listed: [],
      revoke: "permission.not_found",
      refused: [
        {
          action: "permission.granted",
          by: someone.userId,
          target: idOf("MINE"),
          reason: "permission.not_found",
        },
        {
          action: "permission.granted",
          by: person.userId,
          target: idOf("MINE"),
          reason: "permission.not_requested",
        },
        {
          action: "permission.request_denied",
          by: person.userId,
          target: idOf("MINE"),
          reason: "permission.not_requested",
        },
      ].toSorted(byFields),
    });
  });

  it("names a shared connection for what the chat builds or sets up, but never asks for it, as its audience alone decides who uses it", async () => {
    const person = await signedInApi(idp, "user");
    const shared = await appConnection([], mailWithSearch);
    const chats = await personalChatsOf(
      person.userId,
      codeStep(
        `const named = (await tools.connectionsAvailable()).filter(({ connectionId }) => connectionId === ${JSON.stringify(shared.id)}).map(({ scope, decidedBy }) => ({ scope, decidedBy }));
          const asked = await tools.requestConnection({ connectionId: ${JSON.stringify(shared.id)}, actions: ["mail.search"], binding: "SHARED", reason: "To find the invoice." }).then(({ binding }) => binding, (error) => error.message);
          return JSON.stringify({ named, asked });`
      ),
      says("No need.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Find the invoice.");

    const [asked] = await results(chats.stub, chat.id);
    expect({
      asked,
      waiting: await connectionRequestsOf(person.api.chats, chat.id),
    }).toStrictEqual({
      asked: returnedText({
        named: [{ scope: "shared", decidedBy: "admin" }],
        asked: permissionErrors.create("permission.invalid").message,
      }),
      waiting: [],
    });
  });

  it("can't be asked for past what the person may use, and waits in few cards", async () => {
    const person = await signedInApi(idp, "user");
    const someone = await signedInApi(idp, "user");
    const theirs = await personalMail(someone.userId);
    const mine = await personalMail(person.userId);
    const gone = await personalMail(person.userId);
    await connectDb()
      .prepare("UPDATE connections SET status = 'disconnected' WHERE id = ?")
      .bind(gone.id)
      .run();
    const chats = await personalChatsOf(
      person.userId,
      codeStep(
        `const tried = async (ask) => { try { return (await tools.requestConnection({ reason: "To help.", actions: ["mail.search"], ...ask })).binding; } catch (error) { return error.message; } };
          const available = await tools.connectionsAvailable();
          return {
            available: available.filter(({ connectionId }) => [${JSON.stringify(mine.id)}, ${JSON.stringify(theirs.id)}, ${JSON.stringify(gone.id)}].includes(connectionId)),
            theirs: await tried({ connectionId: ${JSON.stringify(theirs.id)}, binding: "THEIRS" }),
            gone: await tried({ connectionId: ${JSON.stringify(gone.id)}, binding: "GONE" }),
            noSuchAction: await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "ODD", actions: ["mail.delete_everything"] }),
            platformName: await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "CONNECT" }),
            waiting: [
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "ONE" }),
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "ONE" }),
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "TWO" }),
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "THREE" }),
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "FOUR" }),
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "FIVE" }),
              await tried({ connectionId: ${JSON.stringify(mine.id)}, binding: "SIX" }),
            ],
          };`
      ),
      says("Done.")
    );
    const { chat, ask } = await chats.newChat();

    await ask("Find the invoice.");

    const invalid = permissionErrors.create("permission.invalid").message;
    await expect(results(chats.stub, chat.id)).resolves.toStrictEqual([
      returned({
        available: [
          {
            connectionId: mine.id,
            provider: mine.connector,
            actions: ["mail.search", "mail.send"],
            decidedBy: "person",
            label: "mail",
            scope: "personal",
            host: "mcp.company-app.example",
            status: "ready",
            readTools: 1,
            changeTools: 0,
            account: null,
          },
        ],
        theirs: invalid,
        gone: invalid,
        noSuchAction: invalid,
        platformName: invalid,
        waiting: [
          "ONE",
          permissionErrors.create("permission.conflict").message,
          "TWO",
          "THREE",
          "FOUR",
          "FIVE",
          permissionErrors.create("permission.too_many_requests").message,
        ],
      }),
    ]);
  });

  it("can't be asked for or granted once an admin hid its connector", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await personalMail(person.userId);
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id, "EARLY"),
      says("It waits."),
      asks(mine.id, "LATE"),
      says("Hidden.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Find the invoice.");
    const [early] = await connectionRequestsOf(person.api.chats, chat.id);
    await hideMail(admin.userId, mine.connector);
    await ask("Try again.");
    expect({
      grant: await outcome(
        person.api.chats.grantConnection(chat.id, early?.id ?? "")
      ),
      late: await resultAt(chats.stub, chat.id, 1),
    }).toStrictEqual({
      grant: "permission.invalid",
      late: refusedWith(permissionErrors.create("permission.invalid").message),
    });
  });

  it("is denied by its person: nothing granted, the agent told, audited", async () => {
    const person = await signedInApi(idp, "user");
    const mine = await personalMail(person.userId);
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id),
      says("It waits."),
      searches(),
      says("Denied.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Find the invoice.");
    const [request] = await connectionRequestsOf(person.api.chats, chat.id);
    const id = request?.id ?? "";

    await person.api.chats.denyConnection(chat.id, id);
    await ask("Look anyway.");

    const told = notes(chats.provider, "Look anyway.");
    expect({
      search: await resultAt(chats.stub, chat.id, 1),
      grant: await outcome(person.api.chats.grantConnection(chat.id, id)),
      told: told.some((note) => note.includes('"MAIL" was denied')),
    }).toStrictEqual({
      search: refusedWith(
        connectErrors.create("connect.connection_not_found").message
      ),
      grant: "permission.not_requested",
      told: true,
    });
    const events = await permissionEvents(id, 2);
    expect(
      events.map(({ action, actor }) => ({ action, actor }))
    ).toStrictEqual([
      {
        action: "permission.requested",
        actor: {
          type: "agent",
          agentId: chats.agent.agentId,
          onBehalfOf: person.userId,
        },
      },
      {
        action: "permission.request_denied",
        actor: { type: "person", userId: person.userId },
      },
    ]);
  });

  it("goes with its chat: deleting the chat revokes what was granted in it, audited", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await personalMail(person.userId);
    // The agent also holds a permission for everywhere, which stays.
    const everywhere = await appConnection([], mailWithSearch);
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id),
      says("It waits.")
    );
    const { chat, ask } = await chats.newChat();
    const kept = await requestGranted(idp, admin, {
      subject: chats.agent,
      object: { type: "connection", connectionId: everywhere.id },
      actions: ["mail.search"],
      binding: "SHARED_MAIL",
    });
    await ask("Find the invoice.");
    const [request] = await connectionRequestsOf(person.api.chats, chat.id);
    const id = request?.id ?? "";
    await person.api.chats.grantConnection(chat.id, id);

    await person.api.chats.remove(chat.id);

    expect({
      granted: await statusOf(id),
      kept: await statusOf(kept),
    }).toStrictEqual({ granted: "revoked", kept: "active" });
    // Names what its grant's event did, and nothing a private request may say.
    const events = await permissionEvents(id, 3);
    const [granted, revoked] = events.slice(-2);
    expect(revoked).toMatchObject({
      action: "permission.revoked",
      actor: { type: "person", userId: person.userId },
      detail: {
        connectionId: mine.id,
        actions: granted?.detail.actions,
        binding: null,
        workspace: personalWorkspaceId(person.userId),
        chat: chat.id,
        why: "chat_deleted",
      },
    });
  });

  it("goes with its chat even when it lands as the chat's others are revoked, recorded without what it says", async () => {
    const chat = {
      workspaceId: personalWorkspaceId(crypto.randomUUID()),
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    };
    const [granted, late] = [crypto.randomUUID(), crypto.randomUUID()];
    const add = async (id: string, status: "active" | "requested") => {
      await env.DB.prepare(
        "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, resource, actions, binding, reason, status, requested_by, requested_at, workspace_id, chat_id) VALUES (?1, 'agent', 'agent', 'connection', 'mail', 'private', '[\"mail.search\"]', 'PRIVATE_' || ?1, 'private', ?2, 'someone', 1, ?3, ?4)"
      )
        .bind(id, status, chat.workspaceId, chat.chatId)
        .run();
    };
    await add(granted, "active");
    const racing = racingDb(async () => {
      await add(late, "requested");
    }, /insert into "audit_outbox"/iu);

    await revokeChatPermissions(
      { ...env, DB: racing },
      { chat },
      { userId: null, actor: { type: "system" } },
      "chat_deleted"
    );

    for (const id of [granted, late]) {
      // oxlint-disable-next-line no-await-in-loop -- one permission at a time
      await expect(statusOf(id)).resolves.toBe("revoked");
      // oxlint-disable-next-line no-await-in-loop -- as above
      const [event] = await permissionEvents(id, 1);
      expect(event?.detail).toStrictEqual({
        subjectType: "agent",
        subjectId: "agent",
        objectType: "connection",
        connectionId: "mail",
        actions: "mail.search",
        binding: null,
        workspace: chat.workspaceId,
        chat: chat.chatId,
        why: "chat_deleted",
      });
    }
  });

  it("waits in few cards, asked for all at once, and what was turned down isn't asked for again", async () => {
    const person = await signedInApi(idp, "user");
    const mine = await personalMail(person.userId);
    const ask = (binding: string, actions: string[]) =>
      `tools.requestConnection({ connectionId: ${JSON.stringify(mine.id)}, actions: ${JSON.stringify(actions)}, binding: "${binding}", reason: "To help." }).then(({ binding }) => binding, (error) => error.message)`;
    const chats = await personalChatsOf(
      person.userId,
      codeStep(
        `return await Promise.all([${["A", "B", "C", "D", "E", "F", "G"].map((binding) => ask(binding, ["mail.search"])).join(", ")}]);`
      ),
      says("Some wait."),
      codeStep(
        `return await Promise.all([${ask("AGAIN", ["mail.search"])}, ${ask("SEND", ["mail.send"])}]);`
      ),
      says("Asked.")
    );
    const { chat, ask: question } = await chats.newChat();

    await question("Find the invoice.");
    const waiting = await connectionRequestsOf(person.api.chats, chat.id);
    const [first] = waiting;
    await person.api.chats.denyConnection(chat.id, first?.id ?? "");
    await question("Try again.");

    const [all, again] = await results(chats.stub, chat.id);
    const tooMany = permissionErrors.create(
      "permission.too_many_requests"
    ).message;
    expect({
      waiting: waiting.length,
      all: all?.split(tooMany).length,
      again,
    }).toStrictEqual({
      waiting: 5,
      // Two of the seven refused: the text splits in three.
      all: 3,
      again: returned([
        permissionErrors.create("permission.denied_before").message,
        "SEND",
      ]),
    });
  });

  it("never lets a later grant take over a name a chat's code calls, either way", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await personalMail(person.userId);
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id, "OUTLOOK"),
      asks(mine.id, "MAIL"),
      asks(mine.id, "RACE", ["mail.send"]),
      says("They wait.")
    );
    const { chat, ask } = await chats.newChat();
    // A permission that holds everywhere, asked for first.
    await admin.api.permissions.request({
      subject: chats.agent,
      object: { type: "connection", connectionId: mine.id },
      actions: ["mail.search"],
      binding: "OUTLOOK",
    });

    await ask("Find the invoice.");
    const requests = await connectionRequestsOf(person.api.chats, chat.id);
    const idOf = (binding: string) =>
      requests.find((request) => request.binding === binding)?.id ?? "";
    await person.api.chats.grantConnection(chat.id, idOf("MAIL"));
    // One that holds everywhere, landing while RACE waits.
    const everywhere = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at) VALUES (?, 'agent', ?, 'connection', ?, '[\"mail.search\"]', 'RACE', 'requested', ?, ?)"
    )
      .bind(everywhere, chats.agent.agentId, mine.id, admin.userId, Date.now())
      .run();

    const conflict = permissionErrors.create("permission.conflict").message;
    expect({
      asked: await resultAt(chats.stub, chat.id, 0),
      everywhereAfter: await outcome(
        admin.api.permissions.request({
          subject: chats.agent,
          object: { type: "connection", connectionId: mine.id },
          actions: ["mail.search"],
          binding: "MAIL",
        })
      ),
      chatGrant: await outcome(
        person.api.chats.grantConnection(chat.id, idOf("RACE"))
      ),
      everywhereGrant: await outcome(grantReviewed(admin.api, everywhere)),
    }).toStrictEqual({
      asked: refusedWith(conflict),
      everywhereAfter: "permission.conflict",
      chatGrant: "permission.conflict",
      everywhereGrant: "permission.conflict",
    });
  });

  it("goes with its person: removing them revokes their chats' grants, audited", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await personalMail(person.userId);
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id),
      says("It waits.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Find the invoice.");
    const [request] = await connectionRequestsOf(person.api.chats, chat.id);
    const id = request?.id ?? "";
    await person.api.chats.grantConnection(chat.id, id);

    await admin.api.members.remove(person.userId);

    const events = await permissionEvents(id, 3);
    expect({ status: await statusOf(id), last: events.at(-1) }).toMatchObject({
      status: "revoked",
      last: {
        action: "permission.revoked",
        actor: { type: "person", userId: admin.userId },
        detail: { chat: chat.id, why: "person_removed" },
      },
    });
  });

  it("goes with its person even when their removal's revoke didn't finish: the retry revokes it", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const mine = await personalMail(person.userId);
    const chats = await personalChatsOf(
      person.userId,
      asks(mine.id),
      says("It waits.")
    );
    const { chat, ask } = await chats.newChat();
    await ask("Find the invoice.");
    const [request] = await connectionRequestsOf(person.api.chats, chat.id);
    const id = request?.id ?? "";
    await person.api.chats.grantConnection(chat.id, id);
    // Removed, but as if the revoke hadn't gone through: still granted,
    // and the removal not finished.
    await admin.api.members.remove(person.userId);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE permissions SET status = 'active', revoked_by = NULL, revoked_at = NULL WHERE id = ?"
      ).bind(id),
      env.DB.prepare(
        "UPDATE users SET disconnected_at = NULL WHERE id = ?"
      ).bind(person.userId),
    ]);
    // Someone else removed then too, whose revoke fails every time: a
    // chat grant of theirs that can't be read.
    const broken = `removed-${crypto.randomUUID()}`;
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Removed', ?, 1, ?, ?)"
      ).bind(broken, `${broken}@acme.test`, now, now),
      env.DB.prepare(
        "UPDATE users SET banned = 1, ban_reason = 'removed', banned_at = ?2 WHERE id = ?1"
      ).bind(broken, now),
      env.DB.prepare(
        "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, workspace_id, chat_id) VALUES (?, 'agent', ?, 'connection', ?, 'not json', 'BROKEN', 'active', ?, ?, ?, ?)"
      ).bind(
        crypto.randomUUID(),
        chats.agent.agentId,
        mine.id,
        broken,
        now,
        personalWorkspaceId(broken),
        crypto.randomUUID()
      ),
    ]);

    await retryDisconnects(env);

    const events = await permissionEvents(id, 4);
    const seen = {
      status: await statusOf(id),
      last: events.at(-1),
      // The failing one waits for the next run; the other one finished.
      brokenPending: await pending(broken),
      personPending: await pending(person.userId),
    };
    // No removal left failing for the other tests' retries.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM permissions WHERE requested_by = ?").bind(
        broken
      ),
      env.DB.prepare(
        "UPDATE users SET banned = 0, ban_reason = NULL, banned_at = NULL WHERE id = ?"
      ).bind(broken),
    ]);
    expect(seen).toMatchObject({
      status: "revoked",
      last: {
        action: "permission.revoked",
        actor: { type: "system" },
        detail: { chat: chat.id, why: "person_removed" },
      },
      brokenPending: true,
      personPending: false,
    });
  });
});

/**
 * Core's binding of connect with each read of a person's connections
 * (`listConnections`) going through `through`, which `read` does.
 */
const connectWith = (
  through: (read: () => Promise<unknown>) => Promise<unknown>
): object =>
  new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "listConnections" && typeof value === "function") {
        return async (...args: unknown[]): Promise<unknown> =>
          await through(
            async (): Promise<unknown> =>
              await Reflect.apply(value, target, args)
          );
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** The ref of `userId`'s own chat `chatId`, which its own object is named for. */
const chatRefOf = (userId: string, chatId: string) => ({
  workspaceId: personalWorkspaceId(userId),
  chatId: chatIdSchema.parse(chatId),
});

/**
 * A page of the person's on `chats` that follows chat `chatId`, from the
 * start: every update it took, whether core let go of it, and the IDs of
 * the connection requests it was sent last (`ChatUpdate.waits`); none
 * before any.
 */
const followedPage = async (
  chats: Awaited<ReturnType<typeof signedInApi>>["api"]["chats"],
  chatId: string
) => {
  const updates: ChatUpdate[] = [];
  const ended = { now: false };
  const subscription = await chats.watch(
    chatId,
    null,
    Object.assign(
      (update: ChatUpdate) => {
        updates.push(update);
      },
      {
        [Symbol.dispose]: () => {
          ended.now = true;
        },
      }
    )
  );
  onTestFinished(() => {
    subscription[Symbol.dispose]();
  });
  const asked = (): string[] | undefined => {
    const waits = updates.findLast(
      (update) => update.waits !== undefined
    )?.waits;
    const read = waits && waitingOf(waits, "connection");
    return read === undefined || "refused" in read
      ? undefined
      : read.found.map(({ id }) => id);
  };
  return { updates, ended, asked };
};

/** Until every page in `pages` was sent the connection requests `ids`. */
const sentTo = async (
  pages: readonly { asked: () => string[] | undefined }[],
  ids: readonly string[]
): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(pages.map(({ asked }) => asked())).toStrictEqual(
        pages.map(() => ids)
      );
    },
    { timeout: 20_000, interval: 50 }
  );
};

describe(
  "a connection request, as the chat's follow sends it",
  setUpTime,
  () => {
    it("comes to every page following the chat as the agent asks, is there for one that follows after the chat's object restarted, and goes from each once granted in one", async () => {
      const person = await signedInApi(idp, "user");
      const mail = await personalMail(person.userId);
      const chats = await personalChatsOf(
        person.userId,
        asks(mail.id),
        says("It waits for you.")
      );
      const { chat, ask } = await chats.newChat();
      const pages = [
        await followedPage(person.api.chats, chat.id),
        await followedPage(person.api.chats, chat.id),
      ];
      await sentTo(pages, []);

      await ask("Find the invoice in my mail.");
      const id = await vi.waitFor(
        () => {
          const [asked] = pages[0]?.asked() ?? [];
          expect(asked).toBeDefined();
          return asked ?? "";
        },
        { timeout: 20_000, interval: 50 }
      );
      await sentTo(pages, [id]);
      await evictDurableObject(
        chatSession(env, chatRefOf(person.userId, chat.id))
      );
      const after = await followedPage(person.api.chats, chat.id);
      await sentTo([after], [id]);
      // Granted from one page: it goes from every page.
      await person.api.chats.grantConnection(chat.id, id);
      await sentTo([...pages, after], []);

      expect(
        ["connectionRequests", "packageRequests"].filter(
          (method) => method in ChatsRpc.prototype
        )
      ).toStrictEqual([]);
    });

    it("reaches no page of a person no longer a member while it follows, its connection still open", async () => {
      const person = await signedInApi(idp, "user");
      const mail = await personalMail(person.userId);
      const chats = await personalChatsOf(
        person.userId,
        asks(mail.id),
        says("It waits for you.")
      );
      const { chat } = await chats.newChat();
      const object = chatSession(env, chatRefOf(person.userId, chat.id));
      const page = await followedPage(person.api.chats, chat.id);
      await sentTo([page], []);
      // Core's own view of the chat, beside the person's page: what goes out.
      const sent = await followedChat(object, person.userId);
      await vi.waitFor(() => {
        expect(sent.frames.length).toBeGreaterThan(0);
      });

      // No longer a member, the connection left open: only the session
      // check each frame passes on its way to the page refuses it.
      await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
        .bind(person.userId)
        .run();
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        // Past the few seconds one reading of the session holds.
        vi.setSystemTime(Date.now() + sessionRecheckMs);
        const from = page.updates.length;
        const sentFrom = sent.frames.length;
        // Something waits anew: the chat sends what waits again.
        await object.heldChanged(person.userId);
        await vi.waitFor(
          () => {
            expect(
              sent.frames
                .slice(sentFrom)
                .some(({ waits }) => waits !== undefined)
            ).toBeTruthy();
          },
          { timeout: 20_000, interval: 50 }
        );

        expect(page.updates.slice(from)).toStrictEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends a part it couldn't read as refused, by a permission's code, the rest as found", async () => {
      const person = await signedInApi(idp, "user");
      const chats = await personalChatsOf(person.userId, says("Hello."));
      const { chat } = await chats.newChat();
      await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
        .bind(person.userId)
        .run();
      const page = await followedChat(
        chatSession(env, chatRefOf(person.userId, chat.id)),
        person.userId
      );
      const waits = await vi.waitFor(
        () => {
          const sent = page.frames.findLast(
            (frame) => frame.waits !== undefined
          )?.waits;
          expect(sent).toBeDefined();
          return sent;
        },
        { timeout: 20_000, interval: 50 }
      );

      const connections = waits && waitingOf(waits, "connection");
      expect({
        connections:
          connections === undefined || "found" in connections
            ? undefined
            : connections.refused.code,
        packages: waits && waitingOf(waits, "packages"),
      }).toStrictEqual({
        connections: "permission.person_inactive",
        packages: { found: [] },
      });
    });

    it("reads what waits again a moment after a read that failed, and sends it as found", async () => {
      const person = await signedInApi(idp, "user");
      const mail = await personalMail(person.userId);
      const chats = await personalChatsOf(
        person.userId,
        asks(mail.id),
        says("It waits for you.")
      );
      const { chat, ask } = await chats.newChat();
      await ask("Find the invoice in my mail.");
      const object = chatSession(env, chatRefOf(person.userId, chat.id));
      // Connect fails the first read of the person's connections.
      const fails = { left: 1 };
      const restore = await setObjectEnv(object, {
        CONNECT: connectWith(async (read) => {
          if (fails.left > 0) {
            fails.left -= 1;
            await Promise.resolve();
            throw new Error("Connect is out of reach");
          }
          return await read();
        }),
      });
      onTestFinished(restore);
      const page = await followedChat(object, person.userId);
      const parts = await vi.waitFor(
        () => {
          const sent = page.frames
            .flatMap(({ waits }) => (waits === undefined ? [] : [waits]))
            .map((waits) => {
              const connections = waitingOf(waits, "connection");
              return "refused" in connections
                ? "refused"
                : connections.found.length;
            });
          expect(sent.at(-1)).toBe(1);
          return sent;
        },
        { timeout: 20_000, interval: 50 }
      );

      expect(parts).toStrictEqual(["refused", 1]);
    });

    it("reads what waits again quickly at first while a read keeps failing, then once a minute, logs the failure once, and stops once a read goes through", async () => {
      const person = await signedInApi(idp, "user");
      const mail = await personalMail(person.userId);
      const chats = await personalChatsOf(
        person.userId,
        asks(mail.id),
        says("It waits for you.")
      );
      const { chat, ask } = await chats.newChat();
      await ask("Find the invoice in my mail.");
      const object = chatSession(env, chatRefOf(person.userId, chat.id));
      // The object's clock, a day ahead: its alarm wakes it only when run
      // here.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const connect = { reads: 0, back: false };
      const restore = await setObjectEnv(object, {
        CONNECT: connectWith(async (read) => {
          connect.reads += 1;
          await Promise.resolve();
          if (!connect.back) {
            throw new Error("Connect is out of reach");
          }
          return await read();
        }),
      });
      onTestFinished(restore);
      const page = await followedChat(object, person.userId);
      /** How long after now what waits is read again; none once it isn't. */
      const nextIn = async (): Promise<number | null> => {
        const mark = await runInDurableObject(
          object,
          (_instance, state) =>
            state.storage.kv.get<{ at: number }>("delivery:waits") ?? null
        );
        // To the second: the object's clock and this one read a few
        // milliseconds apart.
        return mark === null
          ? null
          : Math.round((mark.at - Date.now()) / 1000) * 1000;
      };
      /** Runs the object's alarm once its pause is over: the reads made by then. */
      const due = async (): Promise<number> => {
        const pause = (await nextIn()) ?? 0;
        const before = connect.reads;
        vi.setSystemTime(Date.now() + pause);
        await runDurableObjectAlarm(object);
        await vi.waitFor(
          () => {
            expect(connect.reads).toBe(before + 1);
          },
          { timeout: 20_000, interval: 20 }
        );
        return pause;
      };
      await vi.waitFor(
        () => {
          expect(connect.reads).toBe(1);
        },
        { timeout: 20_000, interval: 20 }
      );
      // Quick for the first minute: 1 s, doubling, at most 5 s.
      const pauses: number[] = [];
      let waited = 0;
      while (waited < 60_000) {
        // oxlint-disable-next-line no-await-in-loop -- one read after another
        const pause = await due();
        pauses.push(pause);
        waited += pause;
      }
      // Then a minute each time; nothing before it is due.
      const slow = await nextIn();
      vi.setSystemTime(Date.now() + (slow ?? 0) - 1000);
      const early = connect.reads;
      await runDurableObjectAlarm(object);
      const notYet = connect.reads - early;
      const requestIds = new Set(
        page.frames.flatMap(({ waits }) => {
          const stop = waits?.refused.find(
            ({ kind }) => kind === "connection"
          )?.stop;
          return stop?.details === undefined ? [] : [stop.details.requestId];
        })
      );
      connect.back = true;
      await due();
      await vi.waitFor(
        async () => {
          await expect(nextIn()).resolves.toBeNull();
        },
        { timeout: 20_000, interval: 20 }
      );

      expect({
        first: pauses.slice(0, 4),
        rest: new Set(pauses.slice(4)),
        slow,
        notYet,
        logged: requestIds.size,
      }).toStrictEqual({
        first: [1000, 2000, 4000, 5000],
        rest: new Set([5000]),
        slow: 60_000,
        notYet: 0,
        logged: 1,
      });
    });

    it("sends a page that follows its first update at once, messages and the answer being written, while what waits is still being read", async () => {
      const person = await signedInApi(idp, "user");
      const mail = await personalMail(person.userId);
      const words = "All of it is in the depot now.";
      const answer = pausedReply(says(words), 4);
      const chats = await personalChatsOf(
        person.userId,
        asks(mail.id),
        says("It waits for you."),
        answer.reply
      );
      const { chat, ask } = await chats.newChat();
      await ask("Find the invoice in my mail.");
      const object = chatSession(env, chatRefOf(person.userId, chat.id));
      // Every read of the person's connections waits until let go of.
      // Told by flags: the object runs in its own context.
      const hold = { held: false, released: false };
      const restore = await setObjectEnv(object, {
        CONNECT: connectWith(async (read) => {
          hold.held = true;
          while (!hold.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(10);
          }
          return await read();
        }),
      });
      onTestFinished(async () => {
        hold.released = true;
        await restore();
      });
      const asking = ask("Where is it?");
      await vi.waitFor(
        async () => {
          await expect(object.turnUnderWay()).resolves.toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      const page = await followedChat(object, person.userId);
      // Sent while what waits is still read.
      const [first] = await vi.waitFor(
        () => {
          expect(hold.held).toBeTruthy();
          expect(page.frames.length).toBeGreaterThan(0);
          return page.frames;
        },
        { timeout: 20_000, interval: 50 }
      );
      // The answer ends; then what waits is read.
      answer.release();
      await asking;
      hold.released = true;
      await vi.waitFor(
        () => {
          expect(
            page.frames.some(({ waits }) => waits !== undefined)
          ).toBeTruthy();
          expect(
            page
              .messages()
              .some((message) => "text" in message && message.text === words)
          ).toBeTruthy();
        },
        { timeout: 20_000, interval: 50 }
      );
      // Each frame as the page takes it: once the answer is being written,
      // either it is, or its message is there.
      let writing = false;
      let shown = false;
      const flickers: number[] = [];
      for (const [at, frame] of page.frames.entries()) {
        shown ||= frame.messages.some(
          (message) => "text" in message && message.text === words
        );
        writing ||= frame.partial !== null;
        if (writing && frame.partial === null && !shown) {
          flickers.push(at);
        }
      }

      expect({ firstWaits: first?.waits, flickers }).toStrictEqual({
        firstWaits: undefined,
        flickers: [],
      });
    });

    it("reads what waits once for a page that follows, and never again for updates that change nothing of it", async () => {
      const person = await signedInApi(idp, "user");
      const mail = await personalMail(person.userId);
      const chats = await personalChatsOf(
        person.userId,
        asks(mail.id),
        says("It waits for you.")
      );
      const { chat, ask } = await chats.newChat();
      await ask("Find the invoice in my mail.");
      const object = chatSession(env, chatRefOf(person.userId, chat.id));
      // Each read of the person's connections that names a request, counted.
      const reads = { connections: 0 };
      const restore = await setObjectEnv(object, {
        CONNECT: connectWith(async (read) => {
          reads.connections += 1;
          return await read();
        }),
      });
      onTestFinished(restore);
      const page = await followedChat(object, person.userId);
      await vi.waitFor(() => {
        expect(page.frames.length).toBeGreaterThan(0);
      });
      const opened = reads.connections;
      // Five updates in a row that change nothing of what waits.
      for (const checking of [true, false, true, false, true]) {
        const before = page.frames.length;
        // oxlint-disable-next-line no-await-in-loop -- one update after the other
        await object.turnChecking(person.userId, checking);
        // oxlint-disable-next-line no-await-in-loop -- one update after the other
        await vi.waitFor(() => {
          expect(page.frames.slice(before).at(-1)).toMatchObject({ checking });
        });
      }

      expect({ opened, after: reads.connections }).toStrictEqual({
        opened: 1,
        after: 1,
      });
    });
  }
);

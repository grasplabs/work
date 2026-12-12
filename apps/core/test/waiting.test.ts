import type { WaitingFeed, WaitingKind } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { chatOf, codeStep, says } from "./agent-chat.ts";
import { endEarlierChatGrants, outlook, standInLive } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { countingRequests } from "./database-requests.ts";
import { mockIdp } from "./idp.ts";
import {
  decidingWorkflow,
  decisionOf,
  endLiveResourceRuns,
  jsonWorkflowAppsOf,
  startedBy,
} from "./json-workflow-apps.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { seededWorkflows } from "./seeded-workflows.ts";
import {
  openRpc,
  outcome,
  signedInApi,
  signedInWithRole,
  unique,
} from "./sign-in.ts";

// What waits on a person, in one feed (waiting-rpc.ts). Its threat model
// comes first: an item reaches someone it doesn't wait on (another
// person's held write, a permission request for someone who can't grant
// it); a verdict given through the feed reaches past the checks of its
// kind's own call, or skips its record; reading the feed changes what it
// reads (marks failures read); a verdict that isn't one is taken.

const idp = mockIdp();

/** Signing people in, chats and runs can be slow on CI. */
const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

const invoiceMail = { to: "ben@acme.test", subject: "Invoice INV-7" };

/** The feed's items of `kind`, for `person`. */
const itemsOf = async <Kind extends WaitingKind>(
  person: Person,
  kind: Kind
): Promise<Extract<WaitingFeed["items"][number], { kind: Kind }>[]> => {
  const { items } = await person.api.waiting.list();
  return items.filter(
    (item): item is Extract<WaitingFeed["items"][number], { kind: Kind }> =>
      item.kind === kind
  );
};

/** The feed's request for `permission`, if it lists one for `person`. */
const requestsOf = async (person: Person, permission: string) => {
  const requests = await itemsOf(person, "permissionRequest");
  return requests.filter(({ request }) => request.id === permission);
};

/** A chat of `person`'s whose agent, granted mail, holds a mail for them to approve. */
const heldMail = async (person: Person, admin: Person) => {
  const mail = await appConnection([], mailWithSearch, {
    audience: "everyone",
  });
  const chat = await chatOf(
    person.userId,
    codeStep(
      `return await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(invoiceMail)} });`
    ),
    says("It waits for you to approve it.")
  );
  const asked = {
    subject: chat.agent,
    object: { type: "connection" as const, connectionId: mail.id },
    actions: ["mail.send", "mail.search"],
    binding: "MAIL",
  };
  await endEarlierChatGrants(asked);
  const { id } = await admin.api.permissions.request(asked);
  return { mail, chat, permission: id };
};

describe("what waits", slow, () => {
  afterEach(endLiveResourceRuns);

  it("holds a person's write for them alone, and runs it once on their approval through the feed", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const { mail, chat, permission } = await heldMail(person, admin);
    await admin.api.waiting.settle({
      kind: "permissionRequest",
      id: permission,
      verdict: "grant",
      reviewed: { version: null },
    });
    await chat.ask("Send Ben the invoice.");

    const [held, ...others] = await itemsOf(person, "heldWrite");
    expect({
      kind: held?.kind,
      urgent: held?.urgent,
      waitsOn: held?.waitsOn,
      verdicts: held?.verdicts,
      input: held?.action.input,
      others: others.length,
      admin: await itemsOf(admin, "heldWrite"),
    }).toStrictEqual({
      kind: "heldWrite",
      urgent: true,
      waitsOn: { type: "person", userId: person.userId },
      verdicts: ["approve", "decline"],
      input: JSON.stringify(invoiceMail),
      others: 0,
      admin: [],
    });

    const id = held?.action.id ?? "";
    const inputHash = held?.action.inputHash ?? "";
    // Someone else's verdict is refused as their own call refuses it.
    await expect(
      outcome(
        admin.api.waiting.settle({ kind: "heldWrite", id, verdict: "decline" })
      )
    ).resolves.toBe("connect.pending_not_found");
    await person.api.waiting.settle({
      kind: "heldWrite",
      id,
      verdict: "approve",
      inputHash,
    });
    await expect(
      outcome(
        person.api.waiting.settle({
          kind: "heldWrite",
          id,
          verdict: "approve",
          inputHash,
        })
      )
    ).resolves.toBe("connect.pending_not_found");
    expect({
      waiting: await itemsOf(person, "heldWrite"),
      sent: await mail.did(),
    }).toStrictEqual({
      waiting: [],
      sent: { calls: 1, sent: [invoiceMail] },
    });
  });

  it("puts a permission request before the organization's own admins alone, and grants it through the feed, recorded", async () => {
    const member = await signedInApi(idp, "user");
    const builder = await signedInApi(idp, "builder");
    const admin = await signedInApi(idp, "admin");
    const { permission } = await heldMail(member, admin);

    const [request] = await requestsOf(admin, permission);
    expect({
      waitsOn: request?.waitsOn,
      verdicts: request?.verdicts,
      reviewedVersion: request?.reviewedVersion,
      // A builder lists permissions, but can't grant them: none waits on them.
      builder: await itemsOf(builder, "permissionRequest"),
      member: await itemsOf(member, "permissionRequest"),
    }).toStrictEqual({
      waitsOn: { type: "admin" },
      verdicts: ["grant", "reject"],
      reviewedVersion: null,
      builder: [],
      member: [],
    });

    const grant = {
      kind: "permissionRequest",
      id: permission,
      verdict: "grant",
      reviewed: { version: null },
    } as const;
    await expect(outcome(builder.api.waiting.settle(grant))).resolves.toBe(
      "role.forbidden"
    );
    await admin.api.waiting.settle(grant);

    const [events, permissions] = await Promise.all([
      allEvents(),
      admin.api.permissions.list(),
    ]);
    expect({
      status: permissions.find(({ id }) => id === permission)?.status,
      waiting: await requestsOf(admin, permission),
      by: events
        .filter(
          ({ action, target }) =>
            action === "permission.granted" && target?.id === permission
        )
        .map(({ actor }) => actor),
    }).toStrictEqual({
      status: "active",
      waiting: [],
      by: [{ type: "person", userId: admin.userId }],
    });
  });

  it("lists a decision a run waits on for the person it asks, urgent, to answer on its page", async () => {
    const { signedIn } = jsonWorkflowAppsOf(idp);
    const admin = await signedIn("admin");
    const builder = await signedIn("builder");
    const decider = await signedIn("user");
    const workflow = await decidingWorkflow(
      { admin, builder },
      { recipient: `person:${decider.userId}` }
    );
    const runId = await startedBy(builder, workflow.id);
    const decision = await decisionOf(decider, runId);

    const [item] = await itemsOf(decider, "decision");
    expect({
      id: item?.decision.id,
      urgent: item?.urgent,
      verdicts: item?.verdicts,
      builder: await itemsOf(builder, "decision"),
    }).toStrictEqual({
      id: decision,
      urgent: true,
      verdicts: [],
      builder: [],
    });
  });

  it("puts a live workflow's binding no admin approved before the organization's admins alone, urgent, never before the builder who owns it", async () => {
    const [admin, builder, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const {
      workflows: [workflow],
    } = await seededWorkflows(builder.userId, [
      { bindings: [{ alias: "approver", kind: "decision", contract: "ask" }] },
    ]);
    const waiting = await itemsOf(admin, "bindingApproval");

    expect({
      admin: waiting.filter(
        ({ pending }) => pending.subject.id === workflow?.id
      ),
      builder: await itemsOf(builder, "bindingApproval"),
      member: await itemsOf(member, "bindingApproval"),
    }).toStrictEqual({
      admin: [
        {
          kind: "bindingApproval",
          id: `bindingApproval:workflow:${workflow?.id}:1`,
          at: null,
          urgent: true,
          waitsOn: { type: "admin" },
          verdicts: [],
          pending: {
            subject: { type: "workflow", ...workflow },
            version: 1,
            bindings: [
              {
                alias: "approver",
                kind: "decision",
                contractId: "ask",
                offered: [],
              },
            ],
          },
        },
      ],
      builder: [],
      member: [],
    });
  });

  it("asks connect for no catalog while no connection waits to be signed in to again, and reads the Apps only to say which version a request approves", async () => {
    const admin = await signedInWithRole(idp, "admin");
    const builder = await signedInApi(idp, "builder");
    const { db, asked } = countingRequests();
    const connect: string[] = [];
    const counted: Env = {
      ...env,
      DB: db,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          // An RPC stub's method, called on the stub: never its `bind`,
          // which the stub would take for a method of connect's.
          return typeof value === "function"
            ? (...args: unknown[]): unknown => {
                connect.push(String(name));
                return Reflect.apply(value, target, args);
              }
            : value;
        },
      }),
    };
    const { core } = await openRpc(admin.session, { coreEnv: counted });
    const api = core.authenticate();
    /** What one read of the feed asked of connect and of the Apps. */
    const read = async () => {
      asked.length = 0;
      connect.length = 0;
      const { items } = await api.waiting.list();
      return {
        items,
        catalog: connect.includes("catalog"),
        // The Apps themselves, not a permission's check that its App is
        // still there.
        apps: asked.some((statement) =>
          /^select [^()]* from "apps"/u.test(statement)
        ),
      };
    };
    const quiet = await read();
    // An App of the builder's, live at version 1, asks for mail.
    const app = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Orders', '', ?, ?)"
      ).bind(app, builder.userId, Date.now()),
      env.DB.prepare(
        "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, 1, 'tree', '{}', 'hash', 0, ?, ?)"
      ).bind(app, builder.userId, Date.now()),
    ]);
    await standInLive(app);
    const { id } = await builder.api.permissions.request(
      outlook(app, `MAIL_${unique().toUpperCase()}`)
    );
    const requested = await read();
    await api.waiting.settle({
      kind: "permissionRequest",
      id,
      verdict: "reject",
    });

    expect({
      quiet: {
        requests: quiet.items.filter(
          ({ kind }) => kind === "permissionRequest"
        ),
        catalog: quiet.catalog,
        apps: quiet.apps,
      },
      requested: {
        reviewed: requested.items.flatMap((item) =>
          item.kind === "permissionRequest" && item.request.id === id
            ? [item.reviewedVersion]
            : []
        ),
        catalog: requested.catalog,
        apps: requested.apps,
      },
    }).toStrictEqual({
      quiet: { requests: [], catalog: false, apps: false },
      requested: { reviewed: [1], catalog: false, apps: true },
    });
  });

  it("refuses what isn't a verdict, and a verdict a kind settled on its own page doesn't take", async () => {
    const person = await signedInApi(idp, "user");
    const notVerdicts = [
      // Approving a held write names the input approved.
      { kind: "heldWrite", id: "held-1", verdict: "approve" },
      // A decision is confirmed on its own page.
      { kind: "decision", id: "decision-1", verdict: "approve" },
    ];
    await expect(
      Promise.all(
        notVerdicts.map(
          async (verdict) =>
            await outcome(
              person.api.waiting.settle(
                // SAFETY: invalid on purpose: anything a client can send, as
                // Cap'n Web checks no types, so core must.
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
                verdict as never
              )
            )
        )
      )
    ).resolves.toStrictEqual([
      "waiting.invalid_verdict",
      "waiting.invalid_verdict",
    ]);
  });
});

import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homeBriefFormat,
  briefItemIdPattern,
} from "@grasp-os/shared/home-preferences";
import type { HomeBrief } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema, identifierMaxLength } from "@grasp-os/shared/ids";
import { listedNotifications } from "@grasp-os/shared/notifications";
import { homeItemLimits } from "@grasp-os/shared/waiting";
import type { WaitingFeed, WaitingKind } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { homeBriefSyncStaleMs } from "../src/decisions/waiting-brief.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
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
import {
  appConnection,
  connectorConnection,
  mailWithSearch,
} from "./mail-connection.ts";
import { seededWorkflows } from "./seeded-workflows.ts";
import {
  openRpc,
  outcome,
  signedInApi,
  signedInWithRole,
  unique,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// What waits on a person, in one feed (decisions/waiting-rpc.ts). Its threat
// model comes first: an item reaches someone it doesn't wait on (another
// person's held write, a permission request for someone who can't grant
// it); a verdict given through the feed reaches past the checks of its
// kind's own call, or skips its record; reading the feed changes what it
// reads (marks failures read); a verdict that isn't one is taken.
// What a person sets aside of it (snoozed, dismissed): another person
// reads or changes it; a dismissal settles what waits on a decision; a
// snooze outlives its time, a dismissal outlives its notice or its owner,
// or a forged ID creates state for a notice the person never received.

const idp = mockIdp();

/** Signing people in, chats and runs can be slow on CI. */
const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** What the triage says of a mail's card beside its words. */
const triaged: Pick<
  Extract<HomeBrief["entries"][number], { kind: "reply" }>,
  | "dismissLabel"
  | "card"
  | "priority"
  | "consultSkills"
  | "skills"
  | "needsCalendar"
  | "needsBrain"
  | "earlier"
  | "written"
  | "declineSuitable"
  | "thread"
  | "snippet"
  | "latestAt"
  | "version"
  | "bodyLength"
  | "people"
  | "related"
> = {
  dismissLabel: null,
  card: "needs_reply",
  priority: 3,
  consultSkills: [],
  skills: "",
  needsCalendar: false,
  needsBrain: false,
  earlier: [],
  written: [],
  declineSuitable: false,
  thread: "t-1",
  snippet: null,
  latestAt: "2027-03-27T07:30:00.000Z",
  version: 1,
  bodyLength: 0,
  people: [],
  related: [],
};

/** The IDs of the decisions among `items`. */
const idsOf = (items: WaitingFeed["items"]) =>
  items.flatMap((item) => (item.kind === "decision" ? [item.decision.id] : []));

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

/** `ms` from now, as ISO 8601. */
const fromNow = (ms: number): string => new Date(Date.now() + ms).toISOString();

/** Any time core wrote, as ISO 8601. */
const anyTime: unknown = expect.any(String);

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;

/** The rows of what `userId` set aside, as core keeps them. */
const keptFor = async (userId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT item_id, status FROM home_item_state WHERE user_id = ? ORDER BY item_id"
  )
    .bind(userId)
    .all<{ item_id: string; status: string }>();
  return results.map(({ item_id: itemId, status }) => ({ itemId, status }));
};

/** Sets rows aside for `userId` directly: `count` snoozed for a day, by `prefix-<n>`. */
const keptAlready = async (userId: string, prefix: string, count: number) => {
  const now = Date.now();
  await env.DB.batch(
    Array.from({ length: count }, (_, index) =>
      env.DB.prepare(
        "INSERT INTO home_item_state (user_id, item_id, status, snooze_until, updated_at) VALUES (?, ?, 'snoozed', ?, ?)"
      ).bind(userId, `${prefix}-${index}`, now + dayMs, now)
    )
  );
};

/** An unread notification of an App's for `userId`: its ID. */
const appMessageFor = async (userId: string): Promise<string> => {
  const id = crypto.randomUUID();
  const now = Date.now();
  const app = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Orders', '', ?, ?)"
    ).bind(app, userId, now),
    env.DB.prepare(
      "INSERT INTO notifications (id, person_id, type, app_id, title, created_at, updated_at) VALUES (?, ?, 'app_message', ?, 'Shipped', ?, ?)"
    ).bind(id, userId, app, now, now),
  ]);
  return id;
};

/** Whether core keeps notification `id` as read. */
const isRead = async (id: string): Promise<boolean> =>
  (await env.DB.prepare("SELECT read_at FROM notifications WHERE id = ?")
    .bind(id)
    .first<{ read_at: number | null }>("read_at")) !== null;

/** Core's env with connect's calls, by method name, noted in `connect`. */
const countingConnect = (base: Env = env) => {
  const connect: string[] = [];
  const counted: Env = {
    ...base,
    CONNECT: new Proxy(base.CONNECT, {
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
  return { counted, connect };
};

/** Publishes `brief` into `person`'s own Workspace object and returns its HMAC brief item IDs. */
const keepBriefFor = async (
  person: Person,
  brief: HomeBrief
): Promise<string[]> => {
  const own = workspace(env, personalWorkspaceId(person.userId));
  const claim = crypto.randomUUID();
  const { version } = await person.api.home.preferences();
  const claimed = await own.claimHomeBrief(person.userId, claim);
  const published = await own.publishHomeBrief(
    person.userId,
    claim,
    brief,
    version
  );
  if (!claimed || published.status !== "kept") {
    throw new Error(
      `Failed to keep brief: ${String(claimed)}/${published.status}`
    );
  }
  return published.itemIds;
};

/** Has connect read `connectionId`'s sync of `type` for the Brain, as it says it stands. */
const seedReadAtConnect = async ({
  connectionId,
  type = "google-workspace/gmail",
  place = "",
  readAt = null,
  failures = 0,
}: {
  connectionId: string;
  type?: string;
  place?: string;
  /** When its last read that took everything began. */
  readAt?: number | null;
  /** How many reads in a row failed since. */
  failures?: number;
}) => {
  const now = Date.now();
  await connectDb()
    .prepare(
      `INSERT INTO event_sources (id, connection_id, type, resource, poll_at, failures, read_at, created_at, updated_at, consumer)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'brain')`
    )
    .bind(
      crypto.randomUUID(),
      connectionId,
      type,
      place,
      now,
      failures,
      readAt,
      now,
      now
    )
    .run();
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

    // Named by its connection as the catalog names it, connect asked for
    // the catalog and the connections once for the whole feed.
    const { counted, connect } = countingConnect();
    const { core } = await openRpc(person.session, { coreEnv: counted });
    const { items } = await core.authenticate().waiting.list();
    const [catalog, connections] = await Promise.all([
      person.api.connections.catalog(),
      person.api.connections.list(),
    ]);
    const listed = connections.find(({ id }) => id === mail.id);
    const entry = catalog.entries.find(
      ({ source, id }) => source === listed?.source && id === listed.provider
    );
    expect({
      source: items.find(({ id }) => id === held?.id)?.source,
      catalog: connect.filter((name) => name === "catalog").length,
      connections: connect.filter((name) => name === "listConnections").length,
    }).toStrictEqual({
      source: {
        id: listed?.provider,
        name: entry?.name ?? listed?.name,
        logo: entry?.logo ?? null,
        account: listed?.accountName,
      },
      catalog: 1,
      connections: 1,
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

  it("lists a page of decisions, and the rest a page at a time after it, each as the feed lists one", async () => {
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
    // The run asks 50 times more, each a little earlier.
    const asked = Array.from({ length: 50 }, (_, index) => ({
      id: crypto.randomUUID(),
      step: `again-${index}`,
      earlier: index + 1,
    }));
    await env.DB.prepare(
      `INSERT INTO workflow_decisions (id, resource_run_id, step, deciders, description, status, opened_at, expires_at)
       SELECT each.value ->> 'id', resource_run_id, each.value ->> 'step', deciders, description, status,
         opened_at - (each.value ->> 'earlier'), expires_at
       FROM workflow_decisions, json_each(?) AS each WHERE workflow_decisions.id = ?`
    )
      .bind(JSON.stringify(asked), decision)
      .run();
    const feed = await decider.api.waiting.list();
    const rest = await decider.api.waiting.decisions(feed.nextDecisions ?? "");
    expect({
      listed: idsOf(feed.items).toSorted(),
      rest: rest.items.map(({ id, kind, urgent, waitsOn }) => ({
        id,
        kind,
        urgent,
        waitsOn,
      })),
      next: rest.next,
      // Another person's cursor shows nobody else what waits on them.
      builder: await builder.api.waiting.decisions(feed.nextDecisions ?? ""),
    }).toStrictEqual({
      listed: [decision, ...asked.slice(0, 49).map(({ id }) => id)].toSorted(),
      rest: [
        {
          id: `decision:${asked.at(-1)?.id}`,
          kind: "decision",
          urgent: true,
          waitsOn: { type: "person", userId: decider.userId },
        },
      ],
      next: null,
      builder: { items: [], next: null },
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
    const { counted, connect } = countingConnect({ ...env, DB: db });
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

  it("sets an item aside for the person alone until they reopen it, however often", async () => {
    const [ann, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    // An unknown outcome's ID holds its key as JSON.
    const key = {
      subject: { type: "workflow", workflowId: "workflow-1" },
      connectionId: "c-1",
      action: "mail.send",
      idempotencyKey: "k".repeat(identifierMaxLength),
    };
    const itemId = `unknownOutcome:${JSON.stringify([key, 5])}`;
    const tooLong = { ...key, idempotencyKey: `${key.idempotencyKey}x` };
    const until = fromNow(hourMs);

    await expect(
      outcome(
        ann.api.waiting.snooze({
          itemId: `unknownOutcome:${JSON.stringify([tooLong, 5])}`,
          snoozeUntil: until,
        })
      )
    ).resolves.toBe("waiting.invalid_item");
    const snoozed = await ann.api.waiting.snooze({
      itemId,
      snoozeUntil: until,
    });
    // Ben's own: neither reads nor changes Ann's.
    await ben.api.waiting.reopen({ itemId });
    await ben.api.waiting.snooze({ itemId, snoozeUntil: fromNow(dayMs) });
    const [annFeed, benFeed] = await Promise.all([
      ann.api.waiting.list(),
      ben.api.waiting.list(),
    ]);
    expect({
      snoozed,
      ann: annFeed.itemStates[itemId],
      ben: benFeed.itemStates[itemId]?.status,
      annKept: await keptFor(ann.userId),
    }).toStrictEqual({
      snoozed: {
        status: "snoozed",
        snoozeUntil: until,
        updatedAt: anyTime,
      },
      ann: snoozed,
      ben: "snoozed",
      annKept: [{ itemId, status: "snoozed" }],
    });

    await ann.api.waiting.reopen({ itemId });
    await ann.api.waiting.reopen({ itemId });
    const { itemStates } = await ann.api.waiting.list();
    expect({
      ann: itemStates,
      ben: await keptFor(ben.userId),
    }).toStrictEqual({ ann: {}, ben: [{ itemId, status: "snoozed" }] });
  });

  it("keeps open questions and urgent notices alongside one page of recent messages", async () => {
    const { api, userId } = await signedInApi(idp, "admin");
    const app = crypto.randomUUID();
    const stopped = crypto.randomUUID();
    const source = crypto.randomUUID();
    const gap = crypto.randomUUID();
    const asked = crypto.randomUUID();
    await api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "interview",
        title: "Orders",
        date: "2026-10-20",
      },
      {
        type: "gap",
        id: gap,
        question: "Who signs?",
        owner: "Finance",
        sourceId: source,
        about: [],
      },
    ]);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Orders', '', ?, ?)"
      ).bind(app, userId, now),
      env.DB.prepare(
        "INSERT INTO notifications (id, person_id, type, connection_id, event_type, created_at, updated_at) VALUES (?, ?, 'events_dropped', ?, 'new_mail', ?, ?)"
      ).bind(stopped, userId, crypto.randomUUID(), now - 1, now - 1),
      env.DB.prepare(
        "INSERT INTO notifications (id, person_id, type, gap_id, created_at, updated_at, read_at) VALUES (?, ?, 'gap_asked', ?, ?, ?, ?)"
      ).bind(asked, userId, gap, now - 1, now - 1, now),
      ...Array.from({ length: listedNotifications + 1 }, () =>
        env.DB.prepare(
          "INSERT INTO notifications (id, person_id, type, app_id, title, created_at, updated_at) VALUES (?, ?, 'app_message', ?, 'Shipped', ?, ?)"
        ).bind(crypto.randomUUID(), userId, app, now, now)
      ),
    ]);
    const { items, unreadNotifications } = await api.waiting.list();
    const notices = items.filter((item) => "notification" in item);
    expect(notices).toHaveLength(listedNotifications + 2);
    expect(notices[0]).toMatchObject({
      id: `droppedEvents:${stopped}`,
      urgent: true,
    });
    expect(notices.find(({ kind }) => kind === "openQuestion")).toMatchObject({
      id: `openQuestion:${asked}`,
      notification: { question: "Who signs?", read: true },
    });
    expect(unreadNotifications).toBe(listedNotifications + 2);
    // Even when a full page cannot be rendered, the question still waits.
    await env.DB.prepare(
      "UPDATE notifications SET title = NULL WHERE app_id = ?"
    )
      .bind(app)
      .run();
    const waiting = await api.waiting.list();
    expect(
      waiting.items.filter((item) => "notification" in item).map(({ id }) => id)
    ).toStrictEqual([`droppedEvents:${stopped}`, `openQuestion:${asked}`]);
  });

  it("dismisses a notice for its person alone, read as it goes, until they reopen it", async () => {
    const [ann, ben] = await Promise.all([
      signedInApi(idp, "builder"),
      signedInApi(idp, "user"),
    ]);
    const notification = await appMessageFor(ann.userId);
    const itemId = `appMessage:${notification}`;

    // A foreign, absent or wrongly named notice gets the same refusal.
    await expect(
      Promise.all([
        outcome(ben.api.waiting.dismiss({ itemId, kind: "appMessage" })),
        outcome(
          ann.api.waiting.dismiss({
            itemId: "appMessage:unknown",
            kind: "appMessage",
          })
        ),
        outcome(
          ann.api.waiting.dismiss({
            itemId: `droppedEvents:${notification}`,
            kind: "droppedEvents",
          })
        ),
      ])
    ).resolves.toStrictEqual([
      "waiting.invalid_item",
      "waiting.invalid_item",
      "waiting.invalid_item",
    ]);
    const unreadAfterBen = !(await isRead(notification));
    const dismissed = await ann.api.waiting.dismiss({
      itemId,
      kind: "appMessage",
    });
    const { itemStates } = await ann.api.waiting.list();
    expect({
      unreadAfterBen,
      dismissed,
      listed: itemStates[itemId],
      read: await isRead(notification),
    }).toStrictEqual({
      unreadAfterBen: true,
      dismissed: { status: "dismissed", updatedAt: anyTime },
      listed: dismissed,
      read: true,
    });

    // No new notification has led to another markRead. The notice still exists.
    const old = Date.now() - 31 * dayMs;
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE home_item_state SET updated_at = ? WHERE user_id = ? AND item_id = ?"
      ).bind(old, ann.userId, itemId),
      env.DB.prepare("UPDATE notifications SET read_at = ? WHERE id = ?").bind(
        old,
        notification
      ),
    ]);
    const later = await ann.api.waiting.list();
    expect(later.items.map(({ id }) => id)).toContain(itemId);
    expect(later.itemStates[itemId]?.status).toBe("dismissed");

    await ann.api.waiting.reopen({ itemId });
    await ann.api.waiting.reopen({ itemId });
    expect({
      ann: await keptFor(ann.userId),
      ben: await keptFor(ben.userId),
    }).toStrictEqual({ ann: [], ben: [] });
  });

  it("drops the dismissal with a read notice and clears all Home choices on removal", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "builder");
    const old = await appMessageFor(member.userId);
    const current = await appMessageFor(member.userId);
    const adminNotice = await appMessageFor(admin.userId);
    const itemId = `appMessage:${current}`;
    const reminder = "heldWrite:later";
    await member.api.waiting.dismiss({
      itemId: `appMessage:${old}`,
      kind: "appMessage",
    });
    await member.api.waiting.dismiss({ itemId, kind: "appMessage" });
    await member.api.waiting.snooze({
      itemId: reminder,
      snoozeUntil: fromNow(hourMs),
    });
    await admin.api.waiting.dismiss({
      itemId: `appMessage:${adminNotice}`,
      kind: "appMessage",
    });
    await env.DB.prepare("UPDATE notifications SET read_at = ? WHERE id = ?")
      .bind(Date.now() - 31 * dayMs, old)
      .run();
    await member.api.notifications.markRead([], new Date().toISOString());
    const feed = await member.api.waiting.list();
    expect(
      feed.items
        .filter((item) => item.kind === "appMessage")
        .map(({ id }) => id)
    ).toStrictEqual([itemId]);
    await expect(keptFor(member.userId)).resolves.toStrictEqual([
      { itemId, status: "dismissed" },
      { itemId: reminder, status: "snoozed" },
    ]);
    await expect(
      outcome(
        member.api.waiting.dismiss({
          itemId: `appMessage:${old}`,
          kind: "appMessage",
        })
      )
    ).resolves.toBe("waiting.invalid_item");

    await admin.api.members.remove(member.userId);
    expect({
      member: await keptFor(member.userId),
      admin: await keptFor(admin.userId),
    }).toStrictEqual({
      member: [],
      admin: [{ itemId: `appMessage:${adminNotice}`, status: "dismissed" }],
    });
  });

  it("dismisses notices alone: what waits on a decision is only snoozed", async () => {
    // An admin, whom alone a company connection's stop is for.
    const person = await signedInApi(idp, "admin");
    const notices = [
      ["stoppedSchedule", "trigger_stopped"],
      ["workflowChanged", "trigger_workflow_changed"],
      ["packageNotice", "package_revoked"],
      ["packageNotice", "package_advisory"],
      ["stoppedEvents", "events_stopped"],
      ["stoppedEvents", "brain_sync_stopped"],
      ["stoppedEvents", "company_brain_sync_stopped"],
      ["droppedEvents", "events_dropped"],
      ["appMessage", "app_message"],
    ] as const;
    const now = Date.now();
    await env.DB.batch(
      notices.map(([, type]) =>
        env.DB.prepare(
          "INSERT INTO notifications (id, person_id, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
        ).bind(`${person.userId}-${type}`, person.userId, type, now, now)
      )
    );
    const decisions = [
      "heldWrite",
      "heldStart",
      "unknownOutcome",
      "permissionRequest",
      "decision",
      "openQuestion",
      "signInAgain",
      "bindingApproval",
      "skillShare",
    ] as const;
    const dismissed = await Promise.all(
      notices.map(
        async ([kind, type]) =>
          await outcome(
            person.api.waiting.dismiss({
              itemId: `${kind}:${person.userId}-${type}`,
              kind,
            })
          )
      )
    );
    const refused = await Promise.all(
      [
        ...decisions.map((kind) => ({
          itemId: `${kind}:${crypto.randomUUID()}`,
          kind,
        })),
        // A notice's kind, naming another item.
        { itemId: `heldWrite:${crypto.randomUUID()}`, kind: "appMessage" },
      ].map(
        async (input) =>
          await outcome(
            person.api.waiting.dismiss(
              // SAFETY: invalid on purpose: anything a client can send, as
              // Cap'n Web checks no types, so core must.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
              input as never
            )
          )
      )
    );
    const kept = await keptFor(person.userId);
    expect({
      dismissed,
      refused,
      kept: kept.map(({ itemId, status }) => [
        itemId.slice(0, itemId.indexOf(":")),
        status,
      ]),
    }).toStrictEqual({
      dismissed: notices.map(() => "ok"),
      refused: [...decisions, "mismatch"].map(() => "waiting.not_dismissible"),
      kept: notices
        .map(([kind]) => kind)
        .toSorted()
        .map((kind) => [kind, "dismissed"]),
    });
  });

  it("snoozes between one minute and thirty days on, an item named by any printable ID", async () => {
    const person = await signedInApi(idp, "user");
    const snoozing = async (itemId: string, snoozeUntil: string) =>
      await outcome(person.api.waiting.snooze({ itemId, snoozeUntil }));
    const conflict = "conflict:store-1:record-1#title";
    await expect(
      Promise.all([
        snoozing("heldWrite:soon", fromNow(30_000)),
        snoozing("heldWrite:past", fromNow(-hourMs)),
        snoozing("heldWrite:far", fromNow(31 * dayMs)),
        snoozing("heldWrite:not-a-time", "tomorrow"),
        snoozing("", fromNow(hourMs)),
        snoozing("heldWrite:line\nbreak", fromNow(hourMs)),
        snoozing(
          `heldWrite:${"x".repeat(homeItemLimits.maxItemIdLength)}`,
          fromNow(hourMs)
        ),
        snoozing(conflict, fromNow(hourMs)),
        snoozing("heldWrite:a-month", fromNow(29 * dayMs)),
      ])
    ).resolves.toStrictEqual([
      "waiting.invalid_snooze",
      "waiting.invalid_snooze",
      "waiting.invalid_snooze",
      "waiting.invalid_snooze",
      "waiting.invalid_item",
      "waiting.invalid_item",
      "waiting.invalid_item",
      "ok",
      "ok",
    ]);
    await expect(keptFor(person.userId)).resolves.toStrictEqual([
      { itemId: conflict, status: "snoozed" },
      { itemId: "heldWrite:a-month", status: "snoozed" },
    ]);
  });

  it("lets go of a snooze that ran out on the next read or write", async () => {
    const person = await signedInApi(idp, "user");
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO home_item_state (user_id, item_id, status, snooze_until, updated_at) VALUES (?, 'heldWrite:ran-out', 'snoozed', ?, ?)"
      ).bind(person.userId, now - 1000, now - hourMs),
    ]);
    await person.api.waiting.snooze({
      itemId: "heldWrite:on",
      snoozeUntil: fromNow(hourMs),
    });
    // The write pruned the expired snooze.
    await expect(keptFor(person.userId)).resolves.toStrictEqual([
      { itemId: "heldWrite:on", status: "snoozed" },
    ]);

    await env.DB.prepare(
      "INSERT INTO home_item_state (user_id, item_id, status, snooze_until, updated_at) VALUES (?, 'heldWrite:ran-out', 'snoozed', ?, ?)"
    )
      .bind(person.userId, now - 1000, now - hourMs)
      .run();
    const { itemStates } = await person.api.waiting.list();
    expect(Object.keys(itemStates)).toStrictEqual(["heldWrite:on"]);
    // A read prunes after it answers.
    await vi.waitFor(
      async () => {
        await expect(keptFor(person.userId)).resolves.toStrictEqual([
          { itemId: "heldWrite:on", status: "snoozed" },
        ]);
      },
      { timeout: 10_000 }
    );
  });

  it("lists all reminders while adding a new one and rescheduling an existing one", async () => {
    const person = await signedInApi(idp, "user");
    const count = 501;
    await keptAlready(person.userId, "heldWrite:kept", count);
    const later = fromNow(hourMs);
    const added = await person.api.waiting.snooze({
      itemId: "heldWrite:new",
      snoozeUntil: later,
    });
    const moved = await person.api.waiting.snooze({
      itemId: "heldWrite:kept-0",
      snoozeUntil: later,
    });
    const { itemStates } = await person.api.waiting.list();
    expect(Object.keys(itemStates)).toHaveLength(count + 1);
    expect(itemStates["heldWrite:new"]).toStrictEqual(added);
    expect(itemStates["heldWrite:kept-0"]).toStrictEqual(moved);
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

  it("enforces ownership, opaque IDs, and personal-only boundaries on brief items, dismissals, snoozes, and muting", async () => {
    const alice = await signedInApi(idp, "user");
    const bob = await signedInApi(idp, "user");
    const { id: aliceConn } = await connectorConnection([], alice.userId);
    const { id: sharedConn } = await connectorConnection([]);
    const connId = connectionIdSchema.parse(aliceConn);
    const sharedId = connectionIdSchema.parse(sharedConn);
    const meetingKey = `event:${connId}/ev-1`;
    const mailKey = `mail:${connId}/${await sha256Hex("thread-1")}`;
    const sharedKey = `event:${sharedId}/ev-shared`;
    const [meetingId = "", mailId = ""] = await keepBriefFor(alice, {
      format: homeBriefFormat,
      entries: [
        {
          kind: "meeting",
          key: meetingKey,
          text: "Van Dijk renewal",
          at: "2027-03-27T10:00:00.000Z",
          end: "2027-03-27T10:30:00.000Z",
          organizer: null,
          attendees: [{ name: "Thomas Vermeer", response: "accepted" }],
          myResponse: "accepted",
          pending: false,
          location: null,
          joinUrl: null,
          eventUrl: null,
          description: null,
          cites: [{ key: `sync:${connId}/1/ev-1`, connectionId: connId }],
        },
        {
          kind: "reply",
          ...triaged,
          key: mailKey,
          text: "Lena asks for the signed contract",
          at: "2027-03-27T07:30:00.000Z",
          from: "Lena de Vries",
          subject: "Signed contract",
          summary: "Can you sign before Friday?",
          mailUrl: "https://mail.google.com/mail/#all/t-1",
          messages: 2,
          cites: [{ key: `sync:${connId}/1/msg-1`, connectionId: connId }],
        },
        // Even if a shared connection entry somehow landed in storage, the feed never serves it.
        {
          kind: "meeting",
          key: sharedKey,
          text: "Company all-hands",
          at: "2027-03-27T15:00:00.000Z",
          end: null,
          organizer: null,
          attendees: [],
          myResponse: "accepted",
          pending: false,
          location: null,
          joinUrl: null,
          eventUrl: null,
          description: null,
          cites: [
            { key: `sync:${sharedId}/1/ev-shared`, connectionId: sharedId },
          ],
        },
      ],
      sources: [],
    });

    const aliceFeed = await alice.api.waiting.list();
    const aliceBrief = aliceFeed.items.filter(({ kind }) => kind === "brief");
    const unkeyedDigest = `brief:${await sha256Hex(meetingKey)}`;

    // Threat: Bob cannot see, dismiss, snooze, or mute Alice's brief item ID,
    // and forged/mismatched brief IDs are refused for Alice too.
    const bobBrief = await itemsOf(bob, "brief");
    const forgedId = `brief:${"f".repeat(64)}`;
    const refused = await Promise.all([
      outcome(bob.api.waiting.dismiss({ itemId: meetingId, kind: "brief" })),
      outcome(
        bob.api.waiting.snooze({
          itemId: meetingId,
          snoozeUntil: fromNow(hourMs),
        })
      ),
      outcome(bob.api.home.muteSimilar({ itemId: meetingId })),
      outcome(alice.api.waiting.dismiss({ itemId: forgedId, kind: "brief" })),
      outcome(
        alice.api.waiting.snooze({
          itemId: forgedId,
          snoozeUntil: fromNow(hourMs),
        })
      ),
      outcome(
        alice.api.waiting.dismiss({
          itemId: meetingId,
          kind: "appMessage",
        })
      ),
      outcome(alice.api.home.muteSimilar({ itemId: forgedId })),
    ]);
    expect({
      aliceIds: aliceBrief.map(({ id }) => id),
      opaqueHmac:
        briefItemIdPattern.test(meetingId) &&
        !meetingId.includes(connId) &&
        meetingId !== unkeyedDigest,
      bobBrief,
      refused,
      keptBob: await keptFor(bob.userId),
      keptAlice: await keptFor(alice.userId),
    }).toStrictEqual({
      aliceIds: [meetingId, mailId],
      opaqueHmac: true,
      bobBrief: [],
      refused: [
        "waiting.invalid_item",
        "waiting.invalid_item",
        "waiting.invalid_item",
        "waiting.invalid_item",
        "waiting.invalid_item",
        "waiting.not_dismissible",
        "waiting.invalid_item",
      ],
      keptBob: [],
      keptAlice: [],
    });

    // Alice dismisses her meeting and snoozes her mail: both keep their keyed
    // HMAC ID across a brief refresh AND survive notification orphan cleanup.
    await alice.api.waiting.dismiss({
      itemId: meetingId,
      kind: "brief",
    });
    await alice.api.waiting.snooze({
      itemId: mailId,
      snoozeUntil: fromNow(hourMs),
    });
    const oldNotice = await appMessageFor(alice.userId);
    await env.DB.prepare(
      "UPDATE notifications SET created_at = ?, updated_at = ? WHERE id = ?"
    )
      .bind(Date.now() - 40 * dayMs, Date.now() - 40 * dayMs, oldNotice)
      .run();
    const refreshedIds = await keepBriefFor(alice, {
      format: homeBriefFormat,
      entries: [
        {
          kind: "meeting",
          key: meetingKey,
          text: "Van Dijk renewal",
          at: "2027-03-27T10:00:00.000Z",
          end: "2027-03-27T10:30:00.000Z",
          organizer: null,
          attendees: [{ name: "Thomas Vermeer", response: "accepted" }],
          myResponse: "accepted",
          pending: false,
          location: null,
          joinUrl: null,
          eventUrl: null,
          description: null,
          cites: [{ key: `sync:${connId}/2/ev-1`, connectionId: connId }],
        },
        {
          kind: "reply",
          ...triaged,
          key: mailKey,
          text: "Lena asks for the signed contract",
          at: "2027-03-27T07:30:00.000Z",
          from: "Lena de Vries",
          subject: "Signed contract",
          summary: "Can you sign before Friday?",
          mailUrl: "https://mail.google.com/mail/#all/t-1",
          messages: 2,
          cites: [{ key: `sync:${connId}/2/msg-1`, connectionId: connId }],
        },
      ],
      sources: [],
    });
    const afterRefresh = await alice.api.waiting.list();

    // Turning off the connection in Home preferences immediately hides its brief items.
    const prefsBefore = await alice.api.home.preferences();
    await alice.api.home.setPreferences(
      { enabledConnectionIds: [], focusRules: [], muteRules: [] },
      prefsBefore.version
    );
    expect({
      stableIds: refreshedIds,
      meetingState: afterRefresh.itemStates[meetingId]?.status,
      mailState: afterRefresh.itemStates[mailId]?.status,
      afterDisabled: await itemsOf(alice, "brief"),
    }).toStrictEqual({
      stableIds: [meetingId, mailId],
      meetingState: "dismissed",
      mailState: "snoozed",
      afterDisabled: [],
    });
  });

  it("deduplicates brief items via exact PK lookups against held writes and sign-in-again, ignores generic id, and disambiguates personal sync health", async () => {
    const person = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const { id: myConn } = await connectorConnection([], person.userId);
    const { id: secondConn } = await connectorConnection([], person.userId);
    const { id: reauthConn } = await connectorConnection([], person.userId);
    const { id: otherConn } = await connectorConnection([], other.userId);
    const { id: sharedConn } = await connectorConnection([]);
    const { id: missedConn } = await connectorConnection([], person.userId);
    const { id: caughtUpConn } = await connectorConnection([], person.userId);
    const missedId = connectionIdSchema.parse(missedConn);
    const caughtUpId = connectionIdSchema.parse(caughtUpConn);
    // Connected just now, so neither has a sync here yet: a mailbox, and an
    // app that has no mail to miss.
    const { id: freshConn } = await connectorConnection([], person.userId);
    const { id: crmConn } = await connectorConnection([], person.userId);
    const freshId = connectionIdSchema.parse(freshConn);
    const crmId = connectionIdSchema.parse(crmConn);
    const myId = connectionIdSchema.parse(myConn);
    const secondId = connectionIdSchema.parse(secondConn);
    const reauthId = connectionIdSchema.parse(reauthConn);

    // Give the two active personal connections the same provider name with
    // distinct account names so syncIssues disambiguates them, and mark
    // reauthConn as needs_reauth.
    await connectDb()
      .prepare(
        "UPDATE connections SET provider = 'google', server_kind = 'native', server = 'google-workspace', account_name = ? WHERE id = ?"
      )
      .bind("work@acme.test", myConn)
      .run();
    await connectDb()
      .prepare(
        "UPDATE connections SET provider = 'google', server_kind = 'native', server = 'google-workspace', account_name = ? WHERE id = ?"
      )
      .bind("ops@acme.test", secondConn)
      .run();
    await connectDb()
      .prepare(
        "UPDATE connections SET provider = 'google', server_kind = 'native', server = 'google-workspace', account_name = 'zoe@acme.test' WHERE id IN (?, ?)"
      )
      .bind(missedConn, caughtUpConn)
      .run();
    await connectDb()
      .prepare(
        "UPDATE connections SET provider = 'microsoft', server_kind = 'native', server = 'microsoft-365', account_name = 'new@acme.test' WHERE id = ?"
      )
      .bind(freshConn)
      .run();
    await connectDb()
      .prepare("UPDATE connections SET status = 'needs_reauth' WHERE id = ?")
      .bind(reauthConn)
      .run();

    // Seed brain_sync_items for calendar event, Outlook mail (<place>/<message>),
    // and a Gmail message whose item_id must NOT match a generic `{ id }` field.
    const heldThreadId = "thread-held";
    const heldEventId = "event-held";
    const heldEventCiteKey = `${myId}/1/hash-ev-held`;
    const outlookFolder = "folder-inbox-1";
    const heldOutlookMsgId = "outlook-msg-held";
    const heldOutlookCiteKey = `${myId}/1/hash-outlook-held`;
    const keptMsgId = "gmail-msg-keep";
    const keptMsgCiteKey = `${myId}/1/hash-gmail-keep`;
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO brain_sync_items (connection_id, feed, item_id, place, key, generation, store, listing)
       VALUES
         (?, 'calendar', ?, 'own', ?, 1, 'own', 1),
         (?, 'mail', ?, ?, ?, 1, 'own', 1),
         (?, 'gmail', ?, 'own', ?, 1, 'own', 1)`
    )
      .bind(
        myId,
        heldEventId,
        heldEventCiteKey,
        myId,
        `${outlookFolder}/${heldOutlookMsgId}`,
        outlookFolder,
        heldOutlookCiteKey,
        myId,
        keptMsgId,
        keptMsgCiteKey
      )
      .run();
    const seedHeld = async (id: string, input: Record<string, unknown>) => {
      const json = JSON.stringify(input);
      await connectDb()
        .prepare(
          `INSERT INTO pending_actions (id, subject_type, subject_id, on_behalf_of, mode, connection_id, action, idempotency_key, input, input_hash, context, created_at)
           VALUES (?, 'app', 'app-1', ?, 'interactive', ?, 'reply', ?, ?, ?, ?, ?)`
        )
        .bind(
          id,
          person.userId,
          myId,
          `idem-${id}`,
          json,
          await sha256Hex(json),
          JSON.stringify({ type: "app", appId: "app-1" }),
          now
        )
        .run();
    };
    await seedHeld("held-mail-1", { threadId: heldThreadId });
    await seedHeld("held-event-1", { eventId: heldEventId });
    await seedHeld("held-outlook-1", { message: heldOutlookMsgId });
    // Generic `id` must never hide an unrelated brief item.
    await seedHeld("held-generic-id", { id: keptMsgId });

    const keptMailKey = `mail:${myId}/${await sha256Hex("thread-keep")}`;
    await keepBriefFor(person, {
      format: homeBriefFormat,
      entries: [
        {
          kind: "meeting",
          key: `event:${myId}/hash-ev-held`,
          text: "Held meeting",
          at: "2027-03-27T10:00:00.000Z",
          end: null,
          organizer: null,
          attendees: [],
          myResponse: "accepted",
          pending: false,
          location: null,
          joinUrl: null,
          eventUrl: null,
          description: null,
          cites: [{ key: `sync:${heldEventCiteKey}`, connectionId: myId }],
        },
        {
          kind: "meeting",
          key: `event:${reauthId}/ev-reauth`,
          text: "Reauth meeting",
          at: "2027-03-27T11:00:00.000Z",
          end: null,
          organizer: null,
          attendees: [],
          myResponse: "accepted",
          pending: false,
          location: null,
          joinUrl: null,
          eventUrl: null,
          description: null,
          cites: [
            { key: `sync:${reauthId}/1/ev-reauth`, connectionId: reauthId },
          ],
        },
        {
          kind: "reply",
          ...triaged,
          key: `mail:${myId}/${await sha256Hex(heldThreadId)}`,
          thread: heldThreadId,
          text: "Held mail thread",
          at: "2027-03-27T07:00:00.000Z",
          from: "Sam",
          subject: "Held",
          summary: null,
          mailUrl: null,
          messages: 1,
          cites: [{ key: `sync:${myId}/1/m-held`, connectionId: myId }],
        },
        {
          kind: "reply",
          ...triaged,
          key: `mail:${myId}/${await sha256Hex("thread-outlook-held")}`,
          text: "Held Outlook message",
          at: "2027-03-27T07:10:00.000Z",
          from: "Noor",
          subject: "Outlook held",
          summary: null,
          mailUrl: null,
          messages: 1,
          cites: [{ key: `sync:${heldOutlookCiteKey}`, connectionId: myId }],
        },
        {
          kind: "reply",
          ...triaged,
          key: keptMailKey,
          text: "Kept mail thread",
          at: "2027-03-27T07:30:00.000Z",
          from: "Lena",
          subject: "Kept",
          summary: "Please reply",
          mailUrl: null,
          messages: 1,
          cites: [{ key: `sync:${keptMsgCiteKey}`, connectionId: myId }],
        },
      ],
      // The last Look again couldn't fetch what is new in either: the one
      // synced since, all of it is there again.
      sources: [
        { connectionId: missedId, unreadAt: new Date(now).toISOString() },
        { connectionId: caughtUpId, unreadAt: new Date(now).toISOString() },
        { connectionId: freshId, unreadAt: new Date(now).toISOString() },
        { connectionId: crmId, unreadAt: new Date(now).toISOString() },
      ],
    });
    await seedReadAtConnect({ connectionId: missedId, readAt: now - 60_000 });
    await seedReadAtConnect({
      connectionId: missedId,
      type: "google-workspace/calendar",
      readAt: now + 1,
    });
    // The last read of its mail failed, just after one that didn't.
    await seedReadAtConnect({
      connectionId: caughtUpId,
      readAt: now + 1,
      failures: 1,
    });

    // Not read for over an hour: an Outlook folder, and a Gmail whose
    // calendar is read as ever. The last read of the drive failed, and
    // so did those of the shared connection and the other person's.
    const longAgo = now - homeBriefSyncStaleMs - 60_000;
    await seedReadAtConnect({
      connectionId: myId,
      type: "microsoft-365/mail",
      place: outlookFolder,
      readAt: longAgo,
    });
    await seedReadAtConnect({ connectionId: secondId, readAt: longAgo });
    await seedReadAtConnect({
      connectionId: secondId,
      type: "google-workspace/calendar",
      readAt: now,
    });
    await seedReadAtConnect({
      connectionId: caughtUpId,
      type: "google-workspace/drive",
      readAt: longAgo,
      failures: 3,
    });
    await seedReadAtConnect({ connectionId: sharedConn, failures: 1 });
    await seedReadAtConnect({ connectionId: otherConn, failures: 1 });
    // What core keeps of the folder, by which its held mail is known.
    await env.DB.prepare(
      `INSERT INTO brain_sync_sources
        (connection_id, feed, place, person_id, provider, listing, listing_open, last_success_at, added, changed, removed, relisting, relist_at, leaves_owed, dropped)
       VALUES (?, 'mail', ?, ?, 'microsoft', 1, 0, ?, 0, 0, 0, 0, ?, 0, 0)`
    )
      .bind(myId, outlookFolder, person.userId, longAgo, now)
      .run();

    const feed = await person.api.waiting.list();
    const briefTitles = feed.items
      .filter((item) => item.kind === "brief")
      .map((item) => item.entry.text);
    const issueAccounts = (feed.brief?.syncIssues ?? []).map(
      ({ connectionId, name, status }) => ({ connectionId, name, status })
    );
    const freshSince = feed.brief?.syncIssues.find(
      ({ connectionId }) => connectionId === freshId
    )?.lastSuccessAt;

    // Failing, still under its account's name: one that connect can't read,
    // and one whose items core couldn't keep.
    await connectDb()
      .prepare("UPDATE event_sources SET failures = 1 WHERE connection_id = ?")
      .bind(secondId)
      .run();
    await env.DB.prepare(
      "UPDATE brain_sync_sources SET last_error = 'sync.provider_failed', last_error_at = ? WHERE connection_id = ?"
    )
      .bind(now, myId)
      .run();
    const failingFeed = await person.api.waiting.list();
    // Connect lists the connections, then can't say how their syncs stand:
    // what the last Look again missed may still be missing.
    const { core } = await openRpc(person.session, {
      coreEnv: {
        ...env,
        CONNECT: new Proxy(env.CONNECT, {
          get: (target, name): unknown => {
            if (name === "brainSyncStates") {
              return async () => {
                await Promise.reject(new Error("connect unreachable"));
              };
            }
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function"
              ? (...args: unknown[]): unknown =>
                  Reflect.apply(value, target, args)
              : value;
          },
        }),
      },
    });
    const unansweredFeed = await core.authenticate().waiting.list();
    // One the provider's rate limit has held since before its first read,
    // and one long quiet and read just now, whose newest page core failed
    // to keep once.
    await connectDb().batch([
      connectDb()
        .prepare(
          "UPDATE event_sources SET failures = 0, read_at = NULL, limited_since = ? WHERE connection_id = ?"
        )
        .bind(longAgo, secondId),
      connectDb()
        .prepare("UPDATE event_sources SET read_at = ? WHERE connection_id = ?")
        .bind(now, myId),
    ]);
    const heldFeed = await person.api.waiting.list();

    expect({
      briefTitles,
      issueAccounts,
      freshSince,
      failingThen: failingFeed.brief?.syncIssues
        .slice(0, 2)
        .map(({ connectionId, status }) => ({ connectionId, status })),
      unanswered: new Map(
        unansweredFeed.brief?.syncIssues.map(({ connectionId, status }) => [
          connectionId,
          status,
        ])
      ),
      heldFirst: heldFeed.brief?.syncIssues
        .filter(({ connectionId: id }) => id === secondId || id === myId)
        .map(({ connectionId, status }) => ({ connectionId, status })),
    }).toStrictEqual({
      briefTitles: ["Kept mail thread"],
      issueAccounts: [
        {
          connectionId: secondId,
          name: "Google Workspace (ops@acme.test)",
          status: "stale",
        },
        {
          connectionId: myId,
          name: "Google Workspace (work@acme.test)",
          status: "stale",
        },
        {
          connectionId: missedId,
          name: "Google Workspace (zoe@acme.test)",
          status: "failing",
        },
        {
          connectionId: freshId,
          name: "Microsoft 365",
          status: "failing",
        },
      ],
      freshSince: null,
      failingThen: [
        { connectionId: secondId, status: "failing" },
        { connectionId: myId, status: "failing" },
      ],
      unanswered: new Map([
        [missedId, "failing"],
        [caughtUpId, "failing"],
        [freshId, "failing"],
        [myId, "failing"],
      ]),
      heldFirst: [{ connectionId: secondId, status: "failing" }],
    });
  });

  it("builds a sanitized Don't show me rule on core for mail cards only via muteSimilar, preserves connections on version 0, and enforces the 20-rule cap", async () => {
    const person = await signedInApi(idp, "user");
    const { id: conn } = await connectorConnection([], person.userId);
    const connId = connectionIdSchema.parse(conn);
    const meetingKey = `event:${connId}/ev-mute`;
    const mailKey = `mail:${connId}/${await sha256Hex("t-mute")}`;
    const [meetingId = "", itemId = ""] = await keepBriefFor(person, {
      format: homeBriefFormat,
      entries: [
        {
          kind: "meeting",
          key: meetingKey,
          text: "Weekly check-in",
          at: "2027-03-27T10:00:00.000Z",
          end: "2027-03-27T10:30:00.000Z",
          organizer: null,
          attendees: [],
          myResponse: "accepted",
          pending: false,
          location: null,
          joinUrl: null,
          eventUrl: null,
          description: null,
          cites: [{ key: `sync:${connId}/1/ev-1`, connectionId: connId }],
        },
        {
          kind: "reply",
          ...triaged,
          key: mailKey,
          // Cover every quote family: Pi/Pf («»‛”), low (‚„), fullwidth (＂＇),
          // CJK (〝〞〟), ornament (❝❞), angle brackets, and control chars.
          text: "Weekly «‛”‚„＂＇〝〞〟❝❞» <tag>\tcheck-in",
          at: "2027-03-27T07:00:00.000Z",
          from: "Ops",
          subject: "Weekly digest",
          summary: null,
          mailUrl: null,
          messages: 1,
          cites: [{ key: `sync:${connId}/1/m-1`, connectionId: connId }],
        },
      ],
      sources: [],
    });

    // Calendar meetings cannot be muted via muteSimilar (rules apply to mail only).
    const refusedMeeting = await outcome(
      person.api.home.muteSimilar({ itemId: meetingId })
    );

    // Client-supplied rule field is rejected (strict schema takes itemId alone).
    const rejectedRule = await outcome(
      person.api.home.muteSimilar(
        // SAFETY: invalid input on purpose to verify core rejects client-supplied rules.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        { itemId, rule: "Injected rule" } as never
      )
    );

    // First mute at version 0 builds a sanitized rule on core (all quote classes,
    // angle brackets, and control chars stripped), preserves enabled connections,
    // and dismisses the card.
    const muted = await person.api.home.muteSimilar({ itemId });
    const afterMute = await person.api.waiting.list();
    const kept = await person.api.home.preferences();

    // Calling muteSimilar again on the same entry is idempotent.
    const dup = await person.api.home.muteSimilar({ itemId });

    // At 20 rules, muteSimilar is refused with home.rules_limit_reached.
    await person.api.waiting.reopen({ itemId });
    await person.api.home.setPreferences(
      {
        enabledConnectionIds: [connId],
        focusRules: [],
        muteRules: Array.from({ length: 20 }, (_, i) => `Rule ${i + 1}`),
      },
      1
    );
    const full = await outcome(person.api.home.muteSimilar({ itemId }));

    expect({
      refusedMeeting,
      rejectedRule,
      muted: {
        rulePrefix: muted.rule.startsWith("Things like “Weekly tag check-in”"),
        noBreakout:
          (muted.rule.match(/”/gu) ?? []).length === 1 &&
          !/[«»‛‚„＂＇〝〞〟❝❞<>\t]/u.test(muted.rule),
        added: muted.added,
        version: kept.version,
        enabled: kept.preferences.enabledConnectionIds,
        muteRules: kept.preferences.muteRules,
      },
      afterMute: {
        status: afterMute.itemStates[itemId]?.status,
        muteRuleCount: afterMute.brief?.muteRuleCount,
      },
      dup: dup.added,
      full,
      keptWhenFull: await keptFor(person.userId),
    }).toStrictEqual({
      refusedMeeting: "home.mute_not_supported",
      rejectedRule: "waiting.invalid_item",
      muted: {
        rulePrefix: true,
        noBreakout: true,
        added: true,
        version: 1,
        enabled: [connId],
        muteRules: [muted.rule],
      },
      afterMute: {
        status: "dismissed",
        muteRuleCount: 1,
      },
      dup: false,
      full: "home.rules_limit_reached",
      keptWhenFull: [],
    });
  });

  it("takes one rule off the Don't show me list and leaves what was saved since", async () => {
    const person = await signedInApi(idp, "user");
    const saved = await person.api.home.setPreferences(
      {
        enabledConnectionIds: [],
        focusRules: ["Contracts"],
        muteRules: ["Things like “Digest”", "Things like “Lunch”"],
      },
      0
    );
    await person.api.home.removeMuteRule({ rule: "Things like “Digest”" });
    const after = await person.api.home.preferences();
    // Pressed again after an answer that got lost, it changes nothing.
    await person.api.home.removeMuteRule({ rule: "Things like “Digest”" });

    expect({
      after,
      again: await person.api.home.preferences(),
      empty: await outcome(person.api.home.removeMuteRule({ rule: "" })),
    }).toStrictEqual({
      after: {
        preferences: {
          ...saved.preferences,
          muteRules: ["Things like “Lunch”"],
        },
        version: 2,
      },
      again: after,
      empty: "home.invalid_preferences",
    });
  });

  it("resolves askedBy only from chats and apps the caller may read, never leaking another person's chat or private app", async () => {
    const alice = await signedInApi(idp, "builder");
    const bob = await signedInApi(idp, "builder");
    const admin = await signedInApi(idp, "admin");
    const { id: conn } = await connectorConnection([], alice.userId);
    const connId = connectionIdSchema.parse(conn);

    // Real held write from Alice's own chat, renamed so its title is checked end-to-end.
    const { chat: aliceChat, permission } = await heldMail(alice, admin);
    await admin.api.waiting.settle({
      kind: "permissionRequest",
      id: permission,
      verdict: "grant",
      reviewed: { version: null },
    });
    await aliceChat.ask("Send Ben the invoice.");
    await alice.api.chats.rename(aliceChat.chat.id, "Q4 budget wrap-up");

    // Bob's private chat and a removed chat of Alice's: neither title may ever resolve for Alice.
    const bobChat = await chatOf(bob.userId, says("Done."));
    await bob.api.chats.rename(bobChat.chat.id, "Bob's private salary review");
    const removedChat = await chatOf(alice.userId, says("Done."));
    await alice.api.chats.rename(removedChat.chat.id, "Removed draft");
    await alice.api.chats.delete(removedChat.chat.id);

    // Real apps: one Alice owns, one Bob owns privately.
    const aliceApp = await alice.api.apps.create({ name: "Deal Desk" });
    const bobApp = await bob.api.apps.create({ name: "Bob's Private Tool" });

    const now = Date.now();
    const seedPending = async (
      id: string,
      subjectType: "agent" | "app" | "workflow",
      subjectId: string,
      mode: "interactive" | "workflow",
      context: Record<string, unknown>
    ) => {
      const json = JSON.stringify({ to: "ben@acme.test" });
      await connectDb()
        .prepare(
          `INSERT INTO pending_actions (id, subject_type, subject_id, on_behalf_of, mode, connection_id, action, idempotency_key, input, input_hash, context, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'mail.send', ?, ?, ?, ?, ?)`
        )
        .bind(
          id,
          subjectType,
          subjectId,
          alice.userId,
          mode,
          connId,
          `idem-asked-${id}`,
          json,
          await sha256Hex(json),
          JSON.stringify(context),
          now
        )
        .run();
    };

    // Hostile cross-person chat reference and removed-chat reference in connectDb.
    await seedPending(
      "pa-bob-chat",
      "agent",
      aliceChat.agent.agentId,
      "interactive",
      {
        type: "chat",
        workspaceId: personalWorkspaceId(bob.userId),
        chatId: bobChat.chat.id,
      }
    );
    await seedPending(
      "pa-removed-chat",
      "agent",
      aliceChat.agent.agentId,
      "interactive",
      {
        type: "chat",
        workspaceId: personalWorkspaceId(alice.userId),
        chatId: removedChat.chat.id,
      }
    );
    // A chat-app conversation (`channel:<person>`) is never a Grasp chat: even
    // if its chatId matches an active Grasp chat, askedBy must never resolve a title.
    await seedPending(
      "pa-channel-chat",
      "agent",
      aliceChat.agent.agentId,
      "interactive",
      {
        type: "chat",
        workspaceId: `channel:${alice.userId}`,
        chatId: aliceChat.chat.id,
      }
    );
    await seedPending("pa-own-app", "app", aliceApp.id, "interactive", {
      type: "app",
      appId: aliceApp.id,
    });
    await seedPending("pa-bob-app", "app", bobApp.id, "interactive", {
      type: "app",
      appId: bobApp.id,
    });
    await seedPending("pa-workflow", "workflow", "wf-nightly", "workflow", {
      type: "app",
      appId: aliceApp.id,
    });

    const held = await itemsOf(alice, "heldWrite");
    const chatHeld = held.find(
      ({ action }) =>
        action.context.type === "chat" &&
        action.context.workspaceId === personalWorkspaceId(alice.userId) &&
        action.context.chatId === aliceChat.chat.id
    );
    const byId = Object.fromEntries(
      held.map(({ action, askedBy }) => [action.id, askedBy])
    );

    // Direct Workspace.chatTitles boundary: Alice's object returns only her active
    // chat, and even calling Bob's object with Alice's userId returns nothing.
    const ownTitles = await workspace(
      env,
      personalWorkspaceId(alice.userId)
    ).chatTitles(alice.userId, [
      aliceChat.chat.id,
      bobChat.chat.id,
      removedChat.chat.id,
    ]);
    const crossObjectTitles = await workspace(
      env,
      personalWorkspaceId(bob.userId)
    ).chatTitles(alice.userId, [bobChat.chat.id]);

    expect({
      ownChat: chatHeld?.askedBy,
      bobChatInFeed: byId["pa-bob-chat"],
      removedChatInFeed: byId["pa-removed-chat"],
      channelChatInFeed: byId["pa-channel-chat"],
      ownApp: byId["pa-own-app"],
      bobApp: byId["pa-bob-app"],
      workflow: byId["pa-workflow"],
      ownTitles,
      crossObjectTitles,
    }).toStrictEqual({
      ownChat: { kind: "chat", name: "Q4 budget wrap-up" },
      bobChatInFeed: undefined,
      removedChatInFeed: undefined,
      channelChatInFeed: undefined,
      ownApp: { kind: "app", name: "Deal Desk" },
      bobApp: { kind: "app", name: null },
      workflow: { kind: "workflow", name: null },
      ownTitles: { [aliceChat.chat.id]: "Q4 budget wrap-up" },
      crossObjectTitles: {},
    });
  });
});

import { v } from "@grasp-os/runtime/app";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  connectionIdSchema,
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectorEvent } from "@grasp-os/shared/workflows";
import { decode } from "@grasp-os/workerflow/codec";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { invoiceMail } from "../../connect/test/fixtures/graph-events.ts";
import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { personOf } from "../src/connections.ts";
import { workspace } from "../src/durable-objects.ts";
import { createEventSource } from "../src/event-sources.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { createTriggerResource } from "../src/trigger-resources.ts";
import {
  approveWorkflowBinding,
  revokeWorkflowBinding,
} from "../src/workflow-bindings.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import {
  createWorkflowResource,
  deleteWorkflowResource,
} from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import {
  deliverConnectorEvent,
  listenersOf,
  pumpConnectorEvents,
} from "../src/workflows/connector-events.ts";
import { matchHashOf } from "../src/workflows/event-matches.ts";
import {
  connectorEventIdOf,
  deliveryQueries,
  drainQueries,
  enterMatchWait,
  eventsPerMinute,
  handOffQueries,
  keptWindowMs,
  keptPerSource,
  newTally,
  routeConnectorEvent,
  routedQueries,
  routeSourceEvent,
  stampQueries,
  sweepEventWaits,
  waitsPerDelivery,
} from "../src/workflows/event-waits.ts";
import { keptPerStatement } from "../src/workflows/kept-events.ts";
import { stampedEventRun, stampedMail } from "../src/workflows/mail-stamps.ts";
import { callingRunOf } from "../src/workflows/resource-authority.ts";
import { allEvents } from "./audit-events.ts";
import { consentCode, graphControlUrl } from "./connect-providers.ts";
import { countingQueries } from "./counting-queries.ts";
import { interleaving } from "./d1-interleaving.ts";
import { mockIdp } from "./idp.ts";
import {
  jsonWorkflowAppsOf,
  objectSchema,
  settles,
} from "./json-workflow-apps.ts";
import type { Person } from "./json-workflow-apps.ts";
import { runMinuteTasks } from "./maintenance.ts";
import {
  aroundEngine,
  liveStatus,
  runInstance,
  runObject,
  runObjectId,
  woken,
} from "./runs.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { routed, signedInApi, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Waits on a connection's own events by a match (event-waits.ts,
// GRA-1660), from their threat model. A run waits for the mail of its
// own conversation, `m365.mail.received` whose payload's
// `/conversationId` is its own; connect reads the mail and core delivers
// the event (`deliverConnectorEvent`), as its clock does. The ways it can fail,
// each closed:
//
// - another run's event: only an event whose payload has the run's own
//   value, from the connection and part its approval's grant is on, of a
//   type its contract takes from a connection, reaches it; an event
//   source's event of the same type and data never does;
// - a personal connection's events reaching someone else's run: only its
//   owner's runs wait on them, never another admin's;
// - an admin reading a person's mailbox: a personal connection is
//   listened at, and its events kept, only where its owner approved the
//   binding themself; another admin's approval reads and keeps nothing,
//   and a wait on it is refused with a plain message; what was kept goes
//   in the act that ends the owner's approval or its consent;
// - a personal connection's event kept past what made it usable: its
//   payload goes with its row (a disconnect, its use ending, its owner's
//   erasure beginning), never outliving it;
// - a personal connection's values guessed from D1: kept there only
//   keyed by its owner's own key, its payload in their own object;
// - a disconnect racing a delivery: nothing kept after its deletion, in
//   D1 or the owner's object;
// - the grant revoked: before the wait, it is refused and takes nothing
//   kept; while the event is routed, between finding the wait and taking
//   the event for it, nothing is handed, and the refusal is audited;
// - the last approval naming the connection revoked: nothing more is
//   kept, connect stops listening there, and what was kept is refused at
//   the wait, never handed, and expires;
// - a delivery again: the same event once in the run's inbox, and one
//   event a wait;
// - more waits than one delivery's bound, or waits refused for good in
//   front of a healthy one: the rest get it as it is delivered again,
//   and a wait refused for good is never tried again;
// - a run's own mail: never its answer;
// - an approval that would hear what its grant doesn't allow: refused.
//
// Each run is a real start of a real published workflow, and what
// reaches it is read off its real inbox. Where the claim is about a run
// waiting, the run reaches its wait itself, through the run host
// (`runAtWait`). Where it is about a wait reached after something else
// (an event kept before it, a refusal at registration, a take holding
// the wait), the run waits out its hour and its wait is entered as the
// run host enters it (`reachesWait`, `enterMatchWait`), in the order the
// test sets: the engine can't be held between two steps.

const person = async (role: Role): Promise<Identity> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return {
    userId,
    email: `${userId}@acme.test`,
    name: "Person",
    role,
    teams: [],
    staff: false,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
};

const received = "m365.mail.received";

/** The read action whose data `m365.mail.received` carries. */
const readAction = "users.messages.list";

/** A message's payload, as the contract takes it. */
const mailData = JSON.stringify(
  v.object({
    conversationId: v.string(),
    subject: v.string(),
    from: v.object({ address: v.string() }),
  }).descriptor
);

/** The mailbox of connection `connectionId` (`connection`). */
const mailboxOf = (connectionId: string): string => `${connectionId}@acme.test`;

/**
 * A Microsoft 365 connection in connect's registry: shared, or `owner`'s
 * own; disconnected when said. Its mailbox is `mailboxOf` its ID.
 */
const connection = async ({
  owner,
  status = "active",
}: { owner?: string; status?: string } = {}): Promise<string> => {
  const id = `connection-${unique()}`;
  const account = mailboxOf(id);
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, tools, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', ?, ?, ?, 'native', 'microsoft-365', '[]', ?, ?, ?, ?)"
    )
    .bind(
      id,
      owner === undefined ? "shared" : "personal",
      owner ?? null,
      status,
      account,
      account,
      now,
      now
    )
    .run();
  return id;
};

/** `request`, asked for and granted by `admin`: the permission's ID. */
const granted = async (
  admin: Identity,
  request: Omit<PermissionRequest, "binding">
): Promise<string> => {
  const { id } = await requestPermission(
    env,
    admin,
    {
      ...request,
      binding: `GRANT_${unique().toUpperCase().replaceAll("-", "_")}`,
    },
    {
      app: () => {
        throw new Error("No App here");
      },
      resource: async (ref, needed) => {
        await requireResourceRole(env, admin, ref, needed);
      },
    }
  );
  await grantPermission(env, admin, id, { version: null });
  return id;
};

/**
 * An event contract taking `m365.mail.received` from a connection, its
 * data `data` (`mailData`'s shape unless said).
 */
const mailContract = async (
  admin: Identity,
  data: string = mailData
): Promise<string> => {
  const contract = `mail-${unique()}`;
  await publishCatalogContract(env, admin, {
    key: contract,
    kind: "event",
    events: {
      [received]: { data, browser: false, ingress: "connector" },
    },
  });
  return contract;
};

/**
 * A workflow of `admin`'s on input `{ conversation }` whose run waits out
 * its hour (unless `lingers` is false), then waits for the mail of its
 * conversation through `mail`, approved on the workflow's own grant to
 * read `connectionId` (its part `resource`, if given; allowing
 * `actions`), its contract's data `data`.
 */
const mailWorkflow = async (
  admin: Identity,
  connectionId: string,
  {
    resource,
    actions = [readAction],
    lingers = true,
    data,
  }: {
    resource?: string;
    actions?: string[];
    lingers?: boolean;
    data?: string;
  } = {}
) => {
  const contract = await mailContract(admin, data);
  const workflow = await createWorkflowResource(env, admin, `mail-${unique()}`);
  /** Its definition, waiting `timeout` for the mail. */
  const definition = (timeout: string): string =>
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ conversation: { kind: "string" } }),
      permissions: { events: { mail: { contract } } },
      steps: [
        ...(lingers ? [{ id: "linger", type: "wait", for: "1 hour" }] : []),
        {
          id: "awaitMail",
          type: "waitForEvent",
          events: "mail",
          eventType: received,
          match: {
            field: "/conversationId",
            equals: { $expr: "args.conversation" },
          },
          timeout,
        },
      ],
    });
  await publishDefinition(env, admin, workflow.id, definition("5 minutes"));
  const grant = await granted(admin, {
    subject: { type: "workflow", workflowId: workflow.id },
    object: {
      type: "connection",
      connectionId,
      ...(resource === undefined ? {} : { resource }),
    },
    actions,
  });
  const approval = await approveWorkflowBinding(env, admin, workflow.id, {
    alias: "mail",
    target: { kind: "event", permissionId: grant },
    reviewed: { version: 1 },
  });
  return {
    admin,
    workflow,
    connectionId,
    grant,
    approval: approval.id,
    /** Publishes its next version, its binding declared the same. */
    publishAgain: async (): Promise<void> => {
      await publishDefinition(env, admin, workflow.id, definition("6 minutes"));
    },
  };
};

type MailWorkflow = Awaited<ReturnType<typeof mailWorkflow>>;

/**
 * A run of the workflow's version `expected` (the first unless it was
 * published again) for `conversation`, by `by`, once it waits out its hour.
 */
const waitingRun = async (
  { admin, workflow }: MailWorkflow,
  conversation: string,
  by: Identity = admin,
  expected = 1
): Promise<string> => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: by },
    workflow.id,
    { expected, args: { conversation }, key: unique() }
  );
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  await vi.waitFor(
    async () => {
      await expect(liveStatus(runId)).resolves.toBe("waiting");
    },
    { timeout: 30_000, interval: 100 }
  );
  return runId;
};

/** A run of the workflow for `conversation`, by `by`, as its start admitted it. */
const started = async (
  { admin, workflow }: MailWorkflow,
  conversation: string,
  by: Identity = admin
): Promise<string> => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: by },
    workflow.id,
    { expected: 1, args: { conversation }, key: unique() }
  );
  if (runId === null) {
    throw new Error("The start admitted no run");
  }
  return runId;
};

/**
 * A run of the workflow (one that doesn't linger) for `conversation`, by
 * `by`, once it reached its wait itself, through the run host: its wait
 * registered.
 */
const runAtWait = async (
  mailing: MailWorkflow,
  conversation: string,
  by?: Identity
): Promise<string> => {
  const runId = await started(mailing, conversation, by);
  await vi.waitFor(async () => {
    const row = await env.DB.prepare(
      "SELECT 1 AS waiting FROM event_waits WHERE run_id = ?"
    )
      .bind(runId)
      .first();
    expect(row).not.toBeNull();
  }, settles);
  return runId;
};

/** What run `runId` failed with, by its error's code, once it ended: `ended` if it didn't fail. */
const failedWith = async (runId: string): Promise<string> =>
  await vi.waitFor(async () => {
    const live = await runInstance(runId).status();
    if (live.status === "errored") {
      return live.error.code ?? live.error.message;
    }
    if (live.status === "complete" || live.status === "terminated") {
      return "ended";
    }
    throw new Error(`Run ${runId} is still ${live.status}`);
  }, settles);

/**
 * Run `runId` reaching its wait for the mail of `conversation` (at
 * `step`), as the run host enters it (`enterMatchWait`): for what a wait
 * reached after something else must find, in the order the test sets.
 */
const reachesWait = async (
  { workflow }: MailWorkflow,
  runId: string,
  conversation: string,
  step = "awaitMail"
): Promise<void> => {
  const run = await callingRunOf(env, workflow.id, runId);
  if (run === undefined) {
    throw new Error(`Run ${runId} isn't live`);
  }
  await enterMatchWait(
    env,
    {
      run,
      step,
      binding: "mail",
      types: [received],
      matchHash: await matchHashOf("/conversationId", conversation),
    },
    Date.now() + 3_600_000
  );
};

/** A message of `conversation` arriving at `connectionId`, as connect reads it. */
const mail = (
  connectionId: string,
  conversation: string,
  changes: Partial<ConnectorEvent> = {}
): ConnectorEvent => ({
  id: `message-${unique()}`,
  connection: connectionIdSchema.parse(connectionId),
  owner: null,
  action: readAction,
  type: received,
  payload: {
    conversationId: conversation,
    subject: "Re: the order",
    from: { address: "customer@outside.test" },
  },
  ...changes,
});

/** The conversations of the events in run `runId`'s inbox, oldest first. */
const inboxOf = async (runId: string): Promise<unknown[]> => {
  const journal = await runObject(runId).journal();
  return (journal?.events ?? []).map(
    (each) =>
      z
        .object({ data: z.object({ conversationId: z.string() }) })
        .parse(decode(each.payload)).data.conversationId
  );
};

/** How many events connection `connectionId`'s whole account keeps. */
const keptCount = async (connectionId: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM kept_events WHERE origin = ?"
  )
    .bind(`connection:${JSON.stringify([connectionId, null])}`)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/** The `field` of each audit event of `action` on `target`. */
const auditedOf = async (
  action: string,
  target: string,
  field: string
): Promise<unknown[]> => {
  const events = await allEvents();
  return events
    .filter((event) => event.action === action && event.target?.id === target)
    .map(({ detail }) => detail[field]);
};

/** The listeners connect is told of for `connectionId`. */
const listenedAt = async (connectionId: string) => {
  const listeners = await listenersOf(env);
  return listeners.filter(({ connection: at }) => at === connectionId);
};

/** What `promise` was refused with, by its code, or `fulfilled`. */
const outcomeOf = async (promise: Promise<unknown>): Promise<unknown> =>
  await promise.then(
    () => "fulfilled",
    (error: unknown) =>
      z.object({ code: z.string() }).safeParse(error).data?.code ?? "failed"
  );

describe("waits on a connection's events", () => {
  it("hands a connection's event to the run waiting on its match alone, and keeps it for one that waits later", async () => {
    const admin = await person("admin");
    const connectionId = await connection();
    const mailing = await mailWorkflow(admin, connectionId, { lingers: false });
    // A run of a workflow that lingers first, on the same connection,
    // reaches its wait once the event came.
    const lingering = await mailWorkflow(admin, connectionId);
    const first = await runAtWait(mailing, "conv-1");
    const other = await runAtWait(mailing, "conv-2");
    const later = await waitingRun(lingering, "conv-1");
    const delivered = await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1")
    );
    await reachesWait(lingering, later, "conv-1");

    expect({
      delivered,
      first: await inboxOf(first),
      other: await inboxOf(other),
      later: await inboxOf(later),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({
      delivered: { runs: 0 },
      first: ["conv-1"],
      other: [],
      later: ["conv-1"],
      kept: 1,
    });
  });

  it("takes the same event once however often it is delivered", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
    const event = mail(mailing.connectionId, "conv-1");
    await deliverConnectorEvent(env, event);
    await deliverConnectorEvent(env, event);

    await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-1"]);
  });

  it("takes a kept event once when its run is cut off in the middle of entering its wait and tries the step again", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection(), {
      lingers: false,
    });
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));
    // The run's activation dies once its inbox admitted the event, before
    // its take is marked handed: the step isn't journaled, and the engine
    // runs it again, as after a kill there.
    const prepare = env.DB.prepare.bind(env.DB);
    let cut = 0;
    const cutting = vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
      if (
        cut === 0 &&
        /^update "kept_event_takes" set "handed_at"/iu.test(query)
      ) {
        cut += 1;
        throw new Error("the run's activation went down");
      }
      return prepare(query);
    });
    try {
      const runId = await started(mailing, "conv-1");
      await vi.waitFor(async () => {
        const take = await env.DB.prepare(
          "SELECT handed_at AS handedAt FROM kept_event_takes WHERE run_id = ?"
        )
          .bind(runId)
          .first<{ handedAt: number | null }>();
        expect(take?.handedAt ?? null).not.toBeNull();
      }, settles);

      expect({
        cut,
        inbox: await inboxOf(runId),
        ended: await failedWith(runId),
      }).toStrictEqual({ cut: 1, inbox: ["conv-1"], ended: "ended" });
    } finally {
      cutting.mockRestore();
    }
  });

  it("keeps the same event ID from two parts of a connection as two events, each handed to its own part's run", async () => {
    const admin = await person("admin");
    const connectionId = await connection();
    const [inbox, archive] = await Promise.all(
      ["inbox", "archive"].map(
        async (resource) =>
          await mailWorkflow(admin, connectionId, {
            resource,
            lingers: false,
          })
      )
    );
    if (inbox === undefined || archive === undefined) {
      throw new Error("Expected both workflows");
    }
    const inInbox = await runAtWait(inbox, "conv-1");
    const inArchive = await runAtWait(archive, "conv-1");
    const id = `message-${unique()}`;
    const delivered = await Promise.all(
      ["inbox", "archive"].map(
        async (resource) =>
          await outcomeOf(
            deliverConnectorEvent(
              env,
              mail(connectionId, "conv-1", { id, resource })
            )
          )
      )
    );

    expect({
      delivered,
      inbox: await inboxOf(inInbox),
      archive: await inboxOf(inArchive),
    }).toStrictEqual({
      delivered: ["fulfilled", "fulfilled"],
      inbox: ["conv-1"],
      archive: ["conv-1"],
    });
  });

  it("hands nothing from another connection, another part of it, or an event source sending the same type and data", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
    const { source } = await createEventSource(env, admin, {
      name: `Forger ${unique()}`,
    });
    await deliverConnectorEvent(env, mail(await connection(), "conv-1"));
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { resource: "invoices@acme.test" })
    );
    const forged = await routeSourceEvent(
      env,
      {
        source: source.id,
        same: await sha256Hex(unique()),
        type: received,
        data: {
          conversationId: "conv-1",
          subject: "Re: the order",
          from: { address: "customer@outside.test" },
        },
      },
      sql`1`
    );
    const before = await inboxOf(runId);
    // The one that is its answer, last: the wait still takes it.
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));

    expect({ forged, before, after: await inboxOf(runId) }).toStrictEqual({
      forged: "unkept",
      before: [],
      after: ["conv-1"],
    });
  });

  it("wakes only the owner's runs on a personal connection they approved themself, refusing anyone else's wait, another admin's too", async () => {
    // The owner, an admin, grants and approves; another admin and a
    // colleague run it too.
    const owner = await person("admin");
    const admin = await person("admin");
    const colleague = await person("user");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId }),
      { lingers: false }
    );
    for (const each of [admin, colleague]) {
      // oxlint-disable-next-line no-await-in-loop -- two shares
      await shareWorkflowResource(env, owner, mailing.workflow.id, {
        type: "person",
        id: each.userId,
        role: "user",
      });
    }
    const own = await runAtWait(mailing, "conv-1", owner);
    const admins = await started(mailing, "conv-1", admin);
    const theirs = await started(mailing, "conv-1", colleague);
    const adminRefused = await failedWith(admins);
    const refused = await failedWith(theirs);
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    const listening = await listenedAt(mailing.connectionId);

    expect({
      refused,
      adminRefused,
      own: await inboxOf(own),
      listened: listening.map(({ owner: listener }) => listener),
    }).toStrictEqual({
      refused: "workflow.event_denied",
      adminRefused: "workflow.event_denied",
      own: ["conv-1"],
      listened: [owner.userId],
    });
  });

  it("refuses the owner's wait with a plain message, listening to and keeping nothing, where another admin approved their connection", async () => {
    const admin = await person("admin");
    const owner = await person("user");
    const mailing = await mailWorkflow(
      admin,
      await connection({ owner: owner.userId }),
      { lingers: false }
    );
    await shareWorkflowResource(env, admin, mailing.workflow.id, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    const runId = await started(mailing, "conv-1", owner);
    const refused = await failedWith(runId);
    const live = await runInstance(runId).status();
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    expect({
      refused,
      message: live.status === "errored" ? live.error.message : live.status,
      listened: await listenedAt(mailing.connectionId),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({
      refused: "workflow.event_unconsented",
      message:
        "This run can't wait for events of a personal connection until its owner approves this workflow's use of it. Ask the connection's owner to approve it.",
      listened: [],
      kept: 0,
    });
  });

  it("hands nothing to a run whose grant is revoked between finding its wait and taking the event, audited, and keeps it", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection(), {
      lingers: false,
    });
    const runId = await runAtWait(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1");
    const racing = interleaving(
      { pattern: /^insert into "kept_event_takes"/u, bound: runId },
      async () => {
        await revokePermission(env, admin, mailing.grant);
      }
    );
    await deliverConnectorEvent(racing, event);

    expect({
      inbox: await inboxOf(runId),
      refused: await auditedOf("workflow.event.wait_refused", runId, "reason"),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ inbox: [], refused: ["grant_revoked"], kept: 1 });
  });

  it("hands nothing to a waiting run once its connection is disconnected between finding its wait and taking the event", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection(), {
      lingers: false,
    });
    const runId = await runAtWait(mailing, "conv-1");
    // The disconnect, and core's record of it, land once the delivery
    // found the wait, before its take.
    const racing = interleaving(
      { pattern: /^insert into "kept_event_takes"/u, bound: runId },
      async () => {
        await env.CONNECT.disconnect({
          person: await personOf(env, admin),
          connectionId: mailing.connectionId,
        });
        await drainAuditOutboxes(env);
      }
    );
    await deliverConnectorEvent(racing, mail(mailing.connectionId, "conv-1"));

    expect({
      inbox: await inboxOf(runId),
      kept: await keptCount(mailing.connectionId),
      refused: await auditedOf("workflow.event.wait_refused", runId, "reason"),
    }).toStrictEqual({ inbox: [], kept: 0, refused: ["connection_stopped"] });
  });

  it("hands nothing to a run whose approval is revoked between finding its wait and taking the event, audited as that", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection(), {
      lingers: false,
    });
    const runId = await runAtWait(mailing, "conv-1");
    const racing = interleaving(
      { pattern: /^insert into "kept_event_takes"/u, bound: runId },
      async () => {
        await revokeWorkflowBinding(
          env,
          admin,
          mailing.workflow.id,
          mailing.approval
        );
      }
    );
    await deliverConnectorEvent(racing, mail(mailing.connectionId, "conv-1"));

    expect({
      inbox: await inboxOf(runId),
      refused: await auditedOf("workflow.event.wait_refused", runId, "reason"),
    }).toStrictEqual({ inbox: [], refused: ["approval_revoked"] });
  });

  it("refuses a wait whose grant was revoked while its event was kept, taking nothing", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));
    const keptBefore = await keptCount(mailing.connectionId);
    await revokePermission(env, admin, mailing.grant);

    expect({
      keptBefore,
      refused: await outcomeOf(reachesWait(mailing, runId, "conv-1")),
      inbox: await inboxOf(runId),
      listened: await listenedAt(mailing.connectionId),
    }).toStrictEqual({
      keptBefore: 1,
      refused: "workflow.event_denied",
      inbox: [],
      listened: [],
    });
  });

  it("keeps nothing more once the last approval naming the connection is revoked, and hands what it kept to no run", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const listening = await listenedAt(mailing.connectionId);
    const runId = await waitingRun(mailing, "conv-1");
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));
    await revokeWorkflowBinding(
      env,
      admin,
      mailing.workflow.id,
      mailing.approval
    );
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-2"));
    const keptAfter = await keptCount(mailing.connectionId);
    await reachesWait(mailing, runId, "conv-1");
    const inbox = await inboxOf(runId);
    // Past its day, the clock deletes what was kept, audited.
    await env.DB.prepare(
      "UPDATE kept_events SET expires_at = ? WHERE origin = ?"
    )
      .bind(
        Date.now() - 1,
        `connection:${JSON.stringify([mailing.connectionId, null])}`
      )
      .run();
    await sweepEventWaits(env);

    expect({
      listening,
      listened: await listenedAt(mailing.connectionId),
      keptAfter,
      inbox,
      refused: await auditedOf("workflow.event.wait_refused", runId, "reason"),
      keptSwept: await keptCount(mailing.connectionId),
      expired: await auditedOf(
        "workflow.event.kept_expired",
        mailing.connectionId,
        "events"
      ),
    }).toStrictEqual({
      listening: [
        {
          type: received,
          connection: mailing.connectionId,
          resource: null,
          owner: null,
          action: readAction,
        },
      ],
      listened: [],
      keptAfter: 1,
      inbox: [],
      // Its claim reads the approval, which no longer is: it takes
      // nothing, so its run refuses nothing either.
      refused: [],
      keptSwept: 0,
      expired: [1],
    });
  });

  it("never hands a run its own mail: not live, not kept before its wait, not at a later wait", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    /** Run `run`'s own mail in `conversation`, arriving at the connection. */
    const ownMail = async (run: string, conversation: string) => {
      const { stamp } = await stampedMail(
        env,
        { run, stepKey: `step-${unique()}` },
        {
          connectionId: mailing.connectionId,
          action: "users.sendMail",
          input: {
            mailbox: mailboxOf(mailing.connectionId),
            message: {
              toRecipients: [
                { emailAddress: { address: mailboxOf(mailing.connectionId) } },
              ],
              subject: "Re: the order",
              body: { content: "On its way." },
            },
          },
        }
      );
      await deliverConnectorEvent(env, {
        ...mail(mailing.connectionId, conversation),
        payload: {
          conversationId: conversation,
          subject: "Re: the order",
          from: { address: mailboxOf(mailing.connectionId) },
        },
        stamp,
      });
    };
    // Its mail arrives before it waits, so it is kept: its wait, reached
    // after, doesn't take it; another run's does.
    const early = await waitingRun(mailing, "conv-1");
    const another = await waitingRun(mailing, "conv-1");
    await ownMail(early, "conv-1");
    await reachesWait(mailing, early, "conv-1");
    await reachesWait(mailing, another, "conv-1");
    // Its mail arrives while it waits: not handed live, but kept; its
    // next wait, reached after, doesn't take it either.
    const looping = await waitingRun(mailing, "conv-2");
    await reachesWait(mailing, looping, "conv-2");
    await ownMail(looping, "conv-2");
    await reachesWait(mailing, looping, "conv-2", "awaitMailAgain");

    expect({
      early: await inboxOf(early),
      another: await inboxOf(another),
      looping: await inboxOf(looping),
    }).toStrictEqual({ early: [], another: ["conv-1"], looping: [] });
  });

  it("hands the next event it couldn't keep to a wait whose hand-off was cut off past its take, and the cut-off one delivered again to it no more: one wait, one event", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const origin = `connection:${JSON.stringify([mailing.connectionId, null])}`;
    // The connection keeps all it may: what comes now isn't kept.
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
        INSERT INTO kept_events (id, origin, event_type, data, received_at, expires_at)
        SELECT ? || i, ?, ?, '{}', ?, ? FROM n`
    )
      .bind(
        keptPerSource,
        `filler-${unique()}-`,
        origin,
        received,
        Date.now(),
        Date.now() + 3_600_000
      )
      .run();
    // Entered by the test, the run lingering: its wait stays registered
    // after it is handed an event, as a run's does until the engine
    // takes the event, so the cut-off one delivered again finds it.
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
    const first = mail(mailing.connectionId, "conv-1");
    // Core dies once the wait's take is written, before handing it.
    const cut = interleaving(
      { pattern: /^insert into "kept_event_takes"/u, bound: runId },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    const broken = await outcomeOf(deliverConnectorEvent(cut, first));
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));
    const next = await inboxOf(runId);
    await deliverConnectorEvent(env, first);

    expect({ broken, next, again: await inboxOf(runId) }).toStrictEqual({
      broken: "failed",
      next: ["conv-1"],
      again: ["conv-1"],
    });
  });

  it("refuses a start once its connection reads its events by another action than when approved", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    await env.DB.prepare(
      "UPDATE workflow_binding_approvals SET event_listen = ? WHERE id = ?"
    )
      .bind(
        JSON.stringify({
          owner: null,
          actions: { [received]: "users.messages.get" },
        }),
        mailing.approval
      )
      .run();

    await expect(
      outcomeOf(
        startWorkflow(
          env,
          { type: "person", person: admin },
          mailing.workflow.id,
          { expected: 1, args: { conversation: "conv-1" }, key: unique() }
        )
      )
    ).resolves.toBe("workflow.binding_unapproved");
  });
});

/** The ID core keeps message `eventId` at `connectionId` under. */
const keptIdOf = async (
  connectionId: string,
  eventId: string
): Promise<string> =>
  await connectorEventIdOf({
    connection: connectionIdSchema.parse(connectionId),
    type: received,
    id: eventId,
  });

/** What `owner`'s own object holds of event `eventId` at `connectionId`. */
const payloadIn = async (
  owner: Identity,
  connectionId: string,
  eventId: string
): Promise<string | undefined> =>
  await workspace(env, personalWorkspaceId(owner.userId)).keptEventPayload(
    await keptIdOf(connectionId, eventId)
  );

/**
 * `count` more kept events of connection `connectionId`'s whole account,
 * of `owner`'s if given, as many deliveries would leave them.
 */
const keptRowsOf = async (
  connectionId: string,
  count: number,
  owner: string | null = null
): Promise<void> => {
  await env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
      INSERT INTO kept_events (id, origin, event_type, data, received_at, expires_at, action, owner_id)
      SELECT ? || i, ?, ?, CASE WHEN ? IS NULL THEN '{}' END, ?, ?, ?, ? FROM n`
  )
    .bind(
      count,
      `filler-${unique()}-`,
      `connection:${JSON.stringify([connectionId, null])}`,
      received,
      owner,
      Date.now(),
      Date.now() + 3_600_000,
      readAction,
      owner
    )
    .run();
};

describe("what a connection's kept events are", () => {
  const idp = mockIdp();

  it("are only of a type an approval's contract takes, not another a trigger hears by the same read", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    // A type no contract of a wait takes, read by the same action (a
    // release connector's own type, say), as a trigger hears it.
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { type: `${received}.flagged` })
    );
    const other = await keptCount(mailing.connectionId);
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));

    expect({
      other,
      received: await keptCount(mailing.connectionId),
    }).toStrictEqual({ other: 0, received: 1 });
  });

  it("are deleted once their connection is disconnected, before connect's record of it leaves its outbox", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const elsewhere = await mailWorkflow(admin, await connection());
    await deliverConnectorEvent(env, mail(mailing.connectionId, "conv-1"));
    await deliverConnectorEvent(env, mail(elsewhere.connectionId, "conv-1"));
    // More than one batch of deletion's worth.
    await keptRowsOf(mailing.connectionId, 250);
    const before = await keptCount(mailing.connectionId);
    await env.CONNECT.disconnect({
      person: await personOf(env, admin),
      connectionId: mailing.connectionId,
    });
    await drainAuditOutboxes(env);

    expect({
      before,
      after: await keptCount(mailing.connectionId),
      elsewhere: await keptCount(elsewhere.connectionId),
    }).toStrictEqual({ before: 251, after: 0, elsewhere: 1 });
  });

  it("are never kept from a delivery read before the disconnect that lands after its deletion", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1");
    // The disconnect and its deletion land once core found the connection
    // used, before it keeps the event.
    const late = interleaving(
      {
        pattern: /^insert into "kept_events"/u,
        bound: await keptIdOf(mailing.connectionId, event.id),
      },
      async () => {
        await env.CONNECT.disconnect({
          person: await personOf(env, admin),
          connectionId: mailing.connectionId,
        });
        await drainAuditOutboxes(env);
      }
    );
    const delivered = await deliverConnectorEvent(late, event);
    const kept = await keptCount(mailing.connectionId);
    await deliverConnectorEvent(env, event);

    expect({
      routed: delivered,
      kept,
      again: await keptCount(mailing.connectionId),
      inbox: await inboxOf(runId),
    }).toStrictEqual({ routed: { runs: 0 }, kept: 0, again: 0, inbox: [] });
  });

  it("are deleted with a personal connection's owner's erasure, and no one else's", async () => {
    const owner = await person("admin");
    const admin = await signedInApi(idp, "admin");
    const personal = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const shared = await mailWorkflow(owner, await connection());
    // Their run is live: their personal connection's events are kept.
    await waitingRun(personal, "conv-1");
    const event = mail(personal.connectionId, "conv-1", {
      owner: owner.userId,
    });
    await deliverConnectorEvent(env, event);
    await deliverConnectorEvent(env, mail(shared.connectionId, "conv-1"));
    const kept = await payloadIn(owner, personal.connectionId, event.id);
    // More than one batch of deletion's worth of theirs.
    await keptRowsOf(personal.connectionId, 250, owner.userId);
    const before = await keptCount(personal.connectionId);
    await admin.api.members.remove(owner.userId);
    await admin.api.members.erase(owner.userId, "Person");

    expect({
      kept: kept !== undefined,
      before,
      personal: await keptCount(personal.connectionId),
      payload: await payloadIn(owner, personal.connectionId, event.id),
      shared: await keptCount(shared.connectionId),
    }).toStrictEqual({
      kept: true,
      before: 251,
      personal: 0,
      payload: undefined,
      shared: 1,
    });
  });
});

describe("a personal connection's kept events", () => {
  const idp = mockIdp();

  /** A workflow of `owner`'s waiting on their own personal connection. */
  const personalMail = async (owner: Identity) =>
    await mailWorkflow(owner, await connection({ owner: owner.userId }));

  it("hands what it kept to the owner's wait reached later, read from their own object", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    const kept = await payloadIn(owner, mailing.connectionId, event.id);
    await reachesWait(mailing, runId, "conv-1");

    expect({
      kept: kept === undefined ? undefined : z.json().parse(JSON.parse(kept)),
      inbox: await inboxOf(runId),
    }).toStrictEqual({ kept: event.payload, inbox: ["conv-1"] });
  });

  it("hands nothing from D1 when core died between keeping it in D1 and in the owner's object, and hands it to the same wait once delivered again", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    const cut = interleaving(
      { pattern: /^insert into "kept_events"/u, bound: owner.userId },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    const broken = await outcomeOf(deliverConnectorEvent(cut, event));
    const kept = await keptCount(mailing.connectionId);
    await reachesWait(mailing, runId, "conv-1");
    const reached = await inboxOf(runId);
    // Connect delivers it again, as it does an event core failed.
    const again = await outcomeOf(deliverConnectorEvent(env, event));

    expect({
      broken,
      kept,
      reached,
      again,
      inbox: await inboxOf(runId),
    }).toStrictEqual({
      broken: "failed",
      kept: 1,
      reached: [],
      again: "fulfilled",
      inbox: ["conv-1"],
    });
  });

  it("hands an event to the owner's wait reached between keeping it in D1 and in their object", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    // The wait claims it as D1 kept it, before its payload is in the
    // owner's object: it passes it over, and the delivery hands it live.
    const reachedMeanwhile = interleaving(
      { pattern: /^insert into "kept_events"/u, bound: owner.userId },
      async () => {},
      async () => {
        await reachesWait(mailing, runId, "conv-1");
      }
    );
    const delivered = await outcomeOf(
      deliverConnectorEvent(
        reachedMeanwhile,
        mail(mailing.connectionId, "conv-1", { owner: owner.userId })
      )
    );

    expect({ delivered, inbox: await inboxOf(runId) }).toStrictEqual({
      delivered: "fulfilled",
      inbox: ["conv-1"],
    });
  });

  it("hands nothing once its day is past, its payload gone from the owner's object with it", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    const before = await payloadIn(owner, mailing.connectionId, event.id);
    await sweepEventWaits(env, new Date(Date.now() + 2 * 86_400_000));
    await reachesWait(mailing, runId, "conv-1");

    expect({
      before: before !== undefined,
      after: await payloadIn(owner, mailing.connectionId, event.id),
      kept: await keptCount(mailing.connectionId),
      inbox: await inboxOf(runId),
    }).toStrictEqual({ before: true, after: undefined, kept: 0, inbox: [] });
  });

  it("leaves no payload in the owner's object when their erasure comes between keeping it in D1 and in their object", async () => {
    const owner = await person("admin");
    const admin = await signedInApi(idp, "admin");
    const mailing = await personalMail(owner);
    await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    // Their erasure runs whole once D1 kept it and core read it back,
    // before core writes their object.
    const erasedMeanwhile = interleaving(
      {
        pattern: /from "kept_events" where "kept_events"\."id" = \?/iu,
        bound: await keptIdOf(mailing.connectionId, event.id),
      },
      async () => {},
      async () => {
        await admin.api.members.remove(owner.userId);
        await admin.api.members.erase(owner.userId, "Person");
      }
    );
    await deliverConnectorEvent(erasedMeanwhile, event);

    expect({
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ payload: undefined, kept: 0 });
  });

  it("keeps their match values in D1 only keyed by the owner's own key", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const shared = await mailWorkflow(owner, await connection());
    await waitingRun(mailing, "conv-1");
    const personal = mail(mailing.connectionId, "conv-1", {
      owner: owner.userId,
    });
    const other = mail(shared.connectionId, "conv-1");
    await deliverConnectorEvent(env, personal);
    await deliverConnectorEvent(env, other);
    const guessed = await matchHashOf("/conversationId", "conv-1");
    /** The keys D1 keeps of `event`: how many, and how many are `guessed`. */
    const keysOf = async (event: ConnectorEvent, connectionId: string) =>
      await env.DB.prepare(
        "SELECT COUNT(*) AS keys, COALESCE(SUM(match_hash = ?), 0) AS guessed FROM kept_event_keys WHERE event_id = ?"
      )
        .bind(guessed, await keptIdOf(connectionId, event.id))
        .first<{ keys: number; guessed: number }>();
    const personalKeys = await keysOf(personal, mailing.connectionId);
    const sharedKeys = await keysOf(other, shared.connectionId);

    expect({
      personal: personalKeys?.guessed,
      personalKept: (personalKeys?.keys ?? 0) > 0,
      shared: sharedKeys?.guessed,
    }).toStrictEqual({ personal: 0, personalKept: true, shared: 1 });
  });

  it("hands nothing of an event delivered again under its ID with other data", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const first = await waitingRun(mailing, "conv-1");
    const second = await waitingRun(mailing, "conv-2");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    await deliverConnectorEvent(env, {
      ...event,
      payload: {
        conversationId: "conv-2",
        subject: "Re: the order",
        from: { address: "customer@outside.test" },
      },
    });
    await reachesWait(mailing, first, "conv-1");
    await reachesWait(mailing, second, "conv-2");

    expect({
      first: await inboxOf(first),
      second: await inboxOf(second),
    }).toStrictEqual({ first: ["conv-1"], second: [] });
  });

  it("hands nothing once its payload's day is past in the owner's object, before the sweep comes", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    await workspace(env, personalWorkspaceId(owner.userId)).expireEventPayloads(
      Date.now() + 2 * 86_400_000
    );
    await reachesWait(mailing, runId, "conv-1");

    expect({
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      inbox: await inboxOf(runId),
    }).toStrictEqual({ payload: undefined, inbox: [] });
  });

  it("are deleted from the owner's object too once the connection is disconnected", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    const before = await payloadIn(owner, mailing.connectionId, event.id);
    await env.CONNECT.disconnect({
      person: await personOf(env, owner),
      connectionId: mailing.connectionId,
    });
    await drainAuditOutboxes(env);

    expect({
      before: before !== undefined,
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ before: true, payload: undefined, kept: 0 });
  });

  it("leaves no payload in the owner's object when the disconnect's deletion comes between keeping it in D1 and in their object", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    const disconnectedMeanwhile = interleaving(
      {
        pattern: /from "kept_events" where "kept_events"\."id" = \?/iu,
        bound: await keptIdOf(mailing.connectionId, event.id),
      },
      async () => {},
      async () => {
        await env.CONNECT.disconnect({
          person: await personOf(env, owner),
          connectionId: mailing.connectionId,
        });
        await drainAuditOutboxes(env);
      }
    );
    await deliverConnectorEvent(disconnectedMeanwhile, event);

    expect({
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ payload: undefined, kept: 0 });
  });

  it("never lets go a take its delivery again handed while the wait found the payload gone", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    // Core dies once D1 kept it, before the owner's object did.
    const cut = interleaving(
      { pattern: /^insert into "kept_events"/u, bound: owner.userId },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    await outcomeOf(deliverConnectorEvent(cut, event));
    // Its wait claims it and finds its payload gone; before it lets go,
    // the delivery again keeps the payload and hands it to the wait.
    const redelivered = interleaving(
      {
        pattern:
          /^delete from "kept_event_takes" where \("kept_event_takes"\."event_id" = \?/u,
        bound: runId,
      },
      async () => {
        await deliverConnectorEvent(env, event);
      }
    );
    const run = await callingRunOf(redelivered, mailing.workflow.id, runId);
    if (run === undefined) {
      throw new Error(`Run ${runId} isn't live`);
    }
    await enterMatchWait(
      redelivered,
      {
        run,
        step: "awaitMail",
        binding: "mail",
        types: [received],
        matchHash: await matchHashOf("/conversationId", "conv-1"),
      },
      Date.now() + 3_600_000
    );
    const handed = await inboxOf(runId);
    // Its next wait takes the next mail, not the one it was handed.
    await reachesWait(mailing, runId, "conv-1", "awaitMailAgain");
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    expect({ handed, next: await inboxOf(runId) }).toStrictEqual({
      handed: ["conv-1"],
      next: ["conv-1", "conv-1"],
    });
  });

  it("leaves no payload in the owner's object when the last consented use goes between keeping it in D1 and in their object", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    // Its workflow is deleted once D1 kept it, before the owner's object
    // does: its row stays for the sweep, its payload goes at once.
    const unusedMeanwhile = interleaving(
      { pattern: /^insert into "kept_events"/u, bound: owner.userId },
      async () => {},
      async () => {
        await deleteWorkflowResource(env, owner, mailing.workflow.id);
      }
    );
    await deliverConnectorEvent(unusedMeanwhile, event);
    const payload = await payloadIn(owner, mailing.connectionId, event.id);
    await sweepEventWaits(env);

    expect({
      payload,
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ payload: undefined, kept: 0 });
  });

  it("keeps nothing, in D1 or the owner's object, once their erasure began as their key was asked for", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    // Their erasure is recorded once core found it not begun, before it
    // asks their object for its key.
    const erasingMeanwhile = interleaving(
      { pattern: /from "person_erasures"/iu, bound: owner.userId },
      async () => {},
      async () => {
        await env.DB.prepare(
          "INSERT INTO person_erasures (user_id, name, email_key_version, requested_by, requested_at) VALUES (?, 'Person', 1, ?, ?)"
        )
          .bind(owner.userId, owner.userId, Date.now())
          .run();
      }
    );
    await deliverConnectorEvent(erasingMeanwhile, event);

    expect({
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ payload: undefined, kept: 0 });
  });

  it("passes over kept events whose payload is gone, however many, without counting them against what its wait tries", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const gone = Array.from({ length: 12 }, () =>
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );
    for (const event of gone) {
      // oxlint-disable-next-line no-await-in-loop -- in the order they came
      await deliverConnectorEvent(env, event);
    }
    await workspace(env, personalWorkspaceId(owner.userId)).deleteEventPayloads(
      await Promise.all(
        gone.map(async ({ id }) => await keptIdOf(mailing.connectionId, id))
      )
    );
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");

    await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-1"]);
  });

  it("audits a refused wait on a personal connection's event without naming the event, once a step and reason", async () => {
    const owner = await person("admin");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId }),
      { lingers: false }
    );
    const runId = await runAtWait(mailing, "conv-1", owner);
    const racing = interleaving(
      { pattern: /^insert into "kept_event_takes"/u, bound: runId },
      async () => {
        await revokePermission(env, owner, mailing.grant);
      }
    );
    await deliverConnectorEvent(
      racing,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );
    const events = await allEvents();

    expect(
      events
        .filter(
          ({ action, target }) =>
            action === "workflow.event.wait_refused" && target?.id === runId
        )
        .map(({ detail }) => Object.keys(detail).toSorted())
    ).toStrictEqual([["binding", "reason", "workflow"]]);
  });
});

describe("a personal connection's consent", () => {
  // A personal connection's events wake a wait only where its owner
  // approved the binding themself (`owner_consented_by`): from that
  // approval on, connect listens there and core keeps what comes for its
  // day in the owner's own object, before any run exists; an approval by
  // another admin reads nothing and keeps nothing, and the act that ends
  // the owner's approval or its consent deletes what was kept with it.

  it("listens from the owner's own approval, before any run, keeping what comes for the owner's run that reaches its wait after", async () => {
    const owner = await person("admin");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId }),
      { lingers: false }
    );
    const listened = await listenedAt(mailing.connectionId);
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );
    const kept = await keptCount(mailing.connectionId);
    const runId = await started(mailing, "conv-1", owner);
    await vi.waitFor(async () => {
      await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-1"]);
    }, settles);

    expect({
      listened: listened.map(({ owner: listener }) => listener),
      kept,
      approved: await auditedOf(
        "workflow.binding.approved",
        mailing.workflow.id,
        "ownerConsent"
      ),
    }).toStrictEqual({
      listened: [owner.userId],
      kept: 1,
      approved: [owner.userId],
    });
  });

  it("listens to and keeps nothing where another admin approves a binding a new version adds while the owner's run of the old one is live", async () => {
    const admin = await person("admin");
    const owner = await person("user");
    const connectionId = await connection({ owner: owner.userId });
    const contract = await mailContract(admin);
    const workflow = await createWorkflowResource(
      env,
      admin,
      `mail-${unique()}`
    );
    await shareWorkflowResource(env, admin, workflow.id, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    const definition = (bound: boolean) =>
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: objectSchema({ conversation: { kind: "string" } }),
        ...(bound ? { permissions: { events: { mail: { contract } } } } : {}),
        steps: [{ id: "linger", type: "wait", for: "1 hour" }],
      });
    await publishDefinition(env, admin, workflow.id, definition(false));
    const { runId } = await startWorkflow(
      env,
      { type: "person", person: owner },
      workflow.id,
      { expected: 1, args: { conversation: "conv-1" }, key: unique() }
    );
    await publishDefinition(env, admin, workflow.id, definition(true));
    const grant = await granted(admin, {
      subject: { type: "workflow", workflowId: workflow.id },
      object: { type: "connection", connectionId },
      actions: [readAction],
    });
    await approveWorkflowBinding(env, admin, workflow.id, {
      alias: "mail",
      target: { kind: "event", permissionId: grant },
      reviewed: { version: 2 },
    });
    await deliverConnectorEvent(
      env,
      mail(connectionId, "conv-1", { owner: owner.userId })
    );

    expect({
      live: runId === null ? "none" : await liveStatus(runId),
      listened: await listenedAt(connectionId),
      kept: await keptCount(connectionId),
      approved: await auditedOf(
        "workflow.binding.approved",
        workflow.id,
        "ownerConsent"
      ),
    }).toStrictEqual({
      live: "waiting",
      listened: [],
      kept: 0,
      approved: [undefined],
    });
  });

  it("listens to and keeps nothing at a second connection of the owner's that another admin approved, beside the one the owner approved", async () => {
    const owner = await person("admin");
    const admin = await person("admin");
    const consented = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const other = await mailWorkflow(
      admin,
      await connection({ owner: owner.userId })
    );
    for (const { connectionId } of [consented, other]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await deliverConnectorEvent(
        env,
        mail(connectionId, "conv-1", { owner: owner.userId })
      );
    }
    const listenedThere = await listenedAt(consented.connectionId);

    expect({
      consented: {
        listened: listenedThere.map(({ owner: listener }) => listener),
        kept: await keptCount(consented.connectionId),
      },
      other: {
        listened: await listenedAt(other.connectionId),
        kept: await keptCount(other.connectionId),
      },
    }).toStrictEqual({
      consented: { listened: [owner.userId], kept: 1 },
      other: { listened: [], kept: 0 },
    });
  });

  it("stops listening and deletes what it kept, from the owner's object too, in the batch where another admin's approval replaces the owner's", async () => {
    const owner = await person("admin");
    const admin = await person("admin");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    await shareWorkflowResource(env, owner, mailing.workflow.id, {
      type: "person",
      id: admin.userId,
      role: "user",
    });
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    const before = {
      kept: await keptCount(mailing.connectionId),
      payload:
        (await payloadIn(owner, mailing.connectionId, event.id)) !== undefined,
    };
    await approveWorkflowBinding(env, admin, mailing.workflow.id, {
      alias: "mail",
      target: { kind: "event", permissionId: mailing.grant },
      reviewed: { version: 1 },
    });
    const approvedDeleted = await auditedOf(
      "workflow.binding.approved",
      mailing.workflow.id,
      "keptDeleted"
    );

    expect({
      before,
      listened: await listenedAt(mailing.connectionId),
      kept: await keptCount(mailing.connectionId),
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      // The act's own audit event says how many went with it.
      deleted: approvedDeleted.at(-1),
    }).toStrictEqual({
      before: { kept: 1, payload: true },
      listened: [],
      kept: 0,
      payload: undefined,
      deleted: 1,
    });
  });

  it("deletes what it kept, from the owner's object too, in the act that revokes the owner's approval, or the grant it names", async () => {
    const owner = await person("admin");
    const approved = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const grantedOnly = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const events = await Promise.all(
      [approved, grantedOnly].map(async ({ connectionId }) => {
        const event = mail(connectionId, "conv-1", { owner: owner.userId });
        await deliverConnectorEvent(env, event);
        return event;
      })
    );
    await revokeWorkflowBinding(
      env,
      owner,
      approved.workflow.id,
      approved.approval
    );
    await revokePermission(env, owner, grantedOnly.grant);

    await expect(
      Promise.all(
        [approved, grantedOnly].map(async ({ connectionId }, at) => ({
          listened: await listenedAt(connectionId),
          kept: await keptCount(connectionId),
          payload: await payloadIn(owner, connectionId, events[at]?.id ?? ""),
        }))
      )
    ).resolves.toStrictEqual([
      { listened: [], kept: 0, payload: undefined },
      { listened: [], kept: 0, payload: undefined },
    ]);
    // Each act's own audit event says how many went with it.
    expect({
      approval: await auditedOf(
        "workflow.binding.revoked",
        approved.workflow.id,
        "keptDeleted"
      ),
      grant: await auditedOf(
        "permission.revoked",
        grantedOnly.grant,
        "keptDeleted"
      ),
    }).toStrictEqual({ approval: [1], grant: [1] });
  });

  it("hands a personal connection's events only to runs of the version its owner reviewed: a later version waits on them only once they approve it, and nothing is kept for it meanwhile", async () => {
    const owner = await person("admin");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    // A run of the version the owner reviewed, its reply kept before it
    // reaches its wait.
    const consentedRun = await waitingRun(mailing, "conv-1", owner);
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );
    await mailing.publishAgain();
    const listenedAfterPublish = await listenedAt(mailing.connectionId);
    const afterPublish = {
      kept: await keptCount(mailing.connectionId),
      listened: listenedAfterPublish.length,
    };
    // The later version's run is refused as it reaches its wait.
    const laterRun = await waitingRun(mailing, "conv-2", owner, 2);
    const refused = await outcomeOf(reachesWait(mailing, laterRun, "conv-2"));
    // The earlier version's run still takes what it was owed.
    await reachesWait(mailing, consentedRun, "conv-1");
    const consentedInbox = await inboxOf(consentedRun);
    // Its hour passes: it takes its reply and ends.
    await woken(consentedRun, "linger:task");
    const consentedEnd = await failedWith(consentedRun);
    // With no run of it left, the consent is of no use: nothing more is
    // listened for or kept, and the sweep deletes what was.
    await sweepEventWaits(env);
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-2", { owner: owner.userId })
    );
    const listenedAfterRun = await listenedAt(mailing.connectionId);
    const afterRun = {
      kept: await keptCount(mailing.connectionId),
      listened: listenedAfterRun.length,
      inbox: await inboxOf(laterRun),
    };
    // The owner approves the version live now: its runs wait again.
    await approveWorkflowBinding(env, owner, mailing.workflow.id, {
      alias: "mail",
      target: { kind: "event", permissionId: mailing.grant },
      reviewed: { version: 2 },
    });
    const approvedRun = await waitingRun(mailing, "conv-3", owner, 2);
    await reachesWait(mailing, approvedRun, "conv-3");
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-3", { owner: owner.userId })
    );

    expect({
      afterPublish,
      refused,
      consentedInbox,
      consentedEnd,
      afterRun,
      approvedInbox: await inboxOf(approvedRun),
    }).toStrictEqual({
      afterPublish: { kept: 1, listened: 1 },
      refused: "workflow.event_unconsented",
      consentedInbox: ["conv-1"],
      consentedEnd: "ended",
      afterRun: { kept: 0, listened: 0, inbox: [] },
      approvedInbox: ["conv-3"],
    });
  });

  it("deletes in the act ending its use what one statement may, and the rest by the sweep, handing none of it meanwhile", async () => {
    const owner = await person("admin");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    // As many more as one statement deletes, ordered before it.
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
        INSERT INTO kept_events (id, origin, event_type, received_at, expires_at, action, owner_id)
        SELECT ? || i, ?, ?, ?, ?, ?, ? FROM n`
    )
      .bind(
        keptPerStatement,
        `!filler-${unique()}-`,
        `connection:${JSON.stringify([mailing.connectionId, null])}`,
        received,
        Date.now(),
        Date.now() + 3_600_000,
        readAction,
        owner.userId
      )
      .run();
    await revokePermission(env, owner, mailing.grant);
    const afterAct = {
      kept: await keptCount(mailing.connectionId),
      payload:
        (await payloadIn(owner, mailing.connectionId, event.id)) !== undefined,
    };
    const reached = await outcomeOf(reachesWait(mailing, runId, "conv-1"));
    const handed = await inboxOf(runId);
    await sweepEventWaits(env);

    expect({
      afterAct,
      reached,
      handed,
      kept: await keptCount(mailing.connectionId),
      payload: await payloadIn(owner, mailing.connectionId, event.id),
    }).toStrictEqual({
      afterAct: { kept: 1, payload: true },
      reached: "workflow.event_denied",
      handed: [],
      kept: 0,
      payload: undefined,
    });
  });
});

describe("approving a wait on a connection's events", () => {
  /** What approving `target` for a fresh mail workflow of `admin`'s is refused with. */
  const approving = async (
    admin: Identity,
    target: (workflowId: string) => unknown
  ): Promise<unknown> => {
    const contract = await mailContract(admin);
    const workflow = await createWorkflowResource(
      env,
      admin,
      `mail-${unique()}`
    );
    await publishDefinition(
      env,
      admin,
      workflow.id,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        permissions: { events: { mail: { contract } } },
        steps: [],
      })
    );
    return await outcomeOf(
      (async () => {
        await approveWorkflowBinding(env, admin, workflow.id, {
          alias: "mail",
          target: await target(workflow.id),
          reviewed: { version: 1 },
        });
      })()
    );
  };

  /** The workflow's grant on `connectionId`, allowing `actions`. */
  const grantOn = async (
    admin: Identity,
    workflowId: string,
    connectionId: string,
    actions = [readAction]
  ) =>
    await granted(admin, {
      subject: { type: "workflow", workflowId },
      object: { type: "connection", connectionId },
      actions,
    });

  it("refuses a grant that doesn't allow the read, another workflow's, one on a disconnected connection, a webhook source, or none", async () => {
    const admin = await person("admin");
    const shared = await connection();
    const elsewhere = await createWorkflowResource(
      env,
      admin,
      `mail-${unique()}`
    );
    const othersGrant = await grantOn(admin, elsewhere.id, shared);
    const { source } = await createEventSource(env, admin, {
      name: `Mail ${unique()}`,
    });

    expect({
      notReading: await approving(admin, async (id) => ({
        kind: "event",
        permissionId: await grantOn(admin, id, shared, ["users.sendMail"]),
      })),
      othersGrant: await approving(admin, () => ({
        kind: "event",
        permissionId: othersGrant,
      })),
      disconnected: await approving(admin, async (id) => {
        const gone = await connection({ status: "disconnected" });
        return { kind: "event", permissionId: await grantOn(admin, id, gone) };
      }),
      source: await approving(admin, () => ({
        kind: "event",
        source: source.id,
      })),
      none: await approving(admin, () => ({ kind: "event" })),
      reading: await approving(admin, async (id) => ({
        kind: "event",
        permissionId: await grantOn(admin, id, shared),
      })),
    }).toStrictEqual({
      notReading: "workflow.binding_invalid",
      othersGrant: "workflow.binding_invalid",
      disconnected: "workflow.binding_invalid",
      source: "workflow.binding_invalid",
      none: "workflow.binding_invalid",
      reading: "fulfilled",
    });
  });

  it("refuses a contract taking events from a webhook source and a connection both", async () => {
    const admin = await person("admin");
    const refused = await outcomeOf(
      publishCatalogContract(env, admin, {
        key: `mixed-${unique()}`,
        kind: "event",
        events: {
          [received]: { data: mailData, browser: false, ingress: "connector" },
          "payment.paid": {
            data: mailData,
            browser: false,
            ingress: "webhook",
          },
        },
      })
    );

    expect(refused).toBe("workflow.contract_invalid");
  });
});

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The person's own Microsoft 365 account, connected: its ID. */
const connectOwn = async (who: Person): Promise<string> => {
  const { url } = await who.api.connections.start({
    provider: "microsoft",
    scope: "personal",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(authorization, acmeTenant, String(who.person.oid)),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: who.session },
  });
  const [own] = await who.api.connections.list();
  if (own === undefined) {
    throw new Error("Expected the connection");
  }
  return own.id;
};

/** A message arriving in `mailbox`'s inbox at Graph, read by connect a minute later. */
const arrives = async (mailbox: string, message: unknown): Promise<void> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  await providers.fetch(graphControlUrl, {
    method: "POST",
    body: JSON.stringify({ mailbox, message }),
  });
  await connectDb().prepare("UPDATE event_sources SET poll_at = 0").run();
  await runMinuteTasks();
};

/** That connect listens on `connectionId` and primed every source there: each reads from a position. */
const primed = async (connectionId: string): Promise<boolean> => {
  const row = await connectDb()
    .prepare(
      "SELECT COUNT(*) AS sources, COUNT(cursor) AS primed FROM event_sources WHERE connection_id = ?"
    )
    .bind(connectionId)
    .first<{ sources: number; primed: number }>();
  return (row?.sources ?? 0) > 0 && row?.sources === row?.primed;
};

/**
 * Core's database, failing each statement of SQL `pattern` that `fails`
 * names by the values bound to it, as it is bound, as when D1 can't read
 * it. Every other statement is D1's own.
 */
const failingWhere = (
  pattern: RegExp,
  fails: (values: readonly unknown[]) => boolean
): D1Database =>
  new Proxy(env.DB, {
    get: (target, name): unknown => {
      if (name === "prepare") {
        return (query: string) =>
          pattern.test(query)
            ? new Proxy(target.prepare(query), {
                get: (inner, key): unknown => {
                  const value: unknown = Reflect.get(inner, key);
                  if (key === "bind" && typeof value === "function") {
                    return (...values: unknown[]) => {
                      if (fails(values)) {
                        throw new Error("D1 can't read it now");
                      }
                      return inner.bind(...values);
                    };
                  }
                  return typeof value === "function"
                    ? value.bind(inner)
                    : value;
                },
              })
            : target.prepare(query);
      }
      const member: unknown = Reflect.get(target, name);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });

/** How many waits of `runs` are still registered. */
const registered = async (runs: readonly string[]): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM event_waits WHERE run_id IN (SELECT value FROM json_each(?))"
  )
    .bind(JSON.stringify(runs))
    .first<{ count: number }>();
  return row?.count ?? 0;
};

describe("what one delivery hands, past its bound and its refusals", () => {
  /** `count` waits of runs that ended, for `conversation`, ordered before any real run's. */
  const endedWaits = async (
    { workflow, connectionId }: MailWorkflow,
    conversation: string,
    count: number
  ): Promise<string[]> => {
    const runs = Array.from(
      { length: count },
      (_, at) => `!ended-${unique()}-${String(at).padStart(4, "0")}`
    );
    const matchHash = await matchHashOf("/conversationId", conversation);
    for (const runId of runs) {
      // oxlint-disable-next-line no-await-in-loop -- one row after another
      await env.DB.prepare(
        "INSERT INTO event_waits (run_id, step, event_type, workflow_id, binding, origin, match_hash, expires_at) VALUES (?, 'awaitMail', ?, ?, 'mail', ?, ?, ?)"
      )
        .bind(
          runId,
          received,
          workflow.id,
          `connection:${JSON.stringify([connectionId, null])}`,
          matchHash,
          Date.now() + 3_600_000
        )
        .run();
    }
    return runs;
  };

  it("hands an event to the waits past its bound as it is delivered again, each run once", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runs: string[] = [];
    for (let at = 0; at < waitsPerDelivery + 2; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      const runId = await waitingRun(mailing, "conv-1");
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await reachesWait(mailing, runId, "conv-1");
      runs.push(runId);
    }
    const event = mail(mailing.connectionId, "conv-1");
    const first = await outcomeOf(deliverConnectorEvent(env, event));
    const handedFirst = await Promise.all(runs.map(inboxOf));
    const again = await outcomeOf(deliverConnectorEvent(env, event));
    const handedAgain = await Promise.all(runs.map(inboxOf));

    expect({
      first,
      handedFirst: handedFirst.filter((inbox) => inbox.length === 1).length,
      again,
      handedAgain: handedAgain.map((inbox) => inbox.length),
    }).toStrictEqual({
      first: "failed",
      handedFirst: waitsPerDelivery,
      again: "fulfilled",
      handedAgain: runs.map(() => 1),
    });
  });

  it("hands an event it couldn't keep to the waits past its bound as it is delivered again, each run once", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    // The connection keeps all it may: what comes now isn't kept.
    await keptRowsOf(mailing.connectionId, keptPerSource);
    const runs: string[] = [];
    for (let at = 0; at < waitsPerDelivery + 2; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      const runId = await waitingRun(mailing, "conv-1");
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await reachesWait(mailing, runId, "conv-1");
      runs.push(runId);
    }
    const event = mail(mailing.connectionId, "conv-1");
    const first = await outcomeOf(deliverConnectorEvent(env, event));
    const handedFirst = await Promise.all(runs.map(inboxOf));
    const again = await outcomeOf(deliverConnectorEvent(env, event));
    const handedAgain = await Promise.all(runs.map(inboxOf));

    expect({
      first,
      handedFirst: handedFirst.filter((inbox) => inbox.length === 1).length,
      again,
      handedAgain: handedAgain.map((inbox) => inbox.length),
    }).toStrictEqual({
      first: "failed",
      handedFirst: waitsPerDelivery,
      again: "fulfilled",
      handedAgain: runs.map(() => 1),
    });
  });

  /**
   * Waits past the bound whose hand-off fails on every delivery (`fails`
   * makes each delivery fail theirs), and one behind them: what the
   * delivery and the one again came to, and what the one behind got.
   */
  const behindFailing = async (
    fails: (
      failing: ReadonlySet<string>,
      deliver: (on: Env) => Promise<string>
    ) => Promise<string>
  ) => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runs: string[] = [];
    for (let at = 0; at < waitsPerDelivery + 1; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      const runId = await waitingRun(mailing, "conv-1");
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await reachesWait(mailing, runId, "conv-1");
      runs.push(runId);
    }
    // Waits never tried are tried by their run's ID: the bound's worth
    // first, which fail, and one behind them.
    const [healthy, ...failing] = runs.toSorted().toReversed();
    const event = mail(mailing.connectionId, "conv-1");
    const delivered = async () =>
      await fails(new Set(failing), async (on) =>
        String(await outcomeOf(deliverConnectorEvent(on, event)))
      );
    const first = await delivered();
    const before = await inboxOf(healthy ?? "");
    const again = await delivered();
    return {
      failing: failing.length,
      first,
      before,
      again,
      after: await inboxOf(healthy ?? ""),
    };
  };

  const behindFailingWas = {
    failing: waitsPerDelivery,
    first: "failed",
    before: [],
    again: "failed",
    after: ["conv-1"],
  };

  it("tries a wait it never tried before those whose run's object keeps refusing the event, however many of them come first", async () => {
    const outcome = await behindFailing(
      async (failing, deliver) =>
        await aroundEngine(
          async (method, call, object) => {
            if (
              method === "sendEvent" &&
              [...failing].some(
                (runId) => runObjectId(runId).toString() === object.toString()
              )
            ) {
              throw new Error("the run's object is down");
            }
            return await call();
          },
          async () => await deliver(env)
        )
    );

    expect(outcome).toStrictEqual(behindFailingWas);
  });

  it("tries a wait it never tried before those whose run can't be read, however many of them come first", async () => {
    // Its run's row read (resource-authority.ts `callingRunOf`) fails.
    const outcome = await behindFailing(
      async (failing, deliver) =>
        await deliver({
          ...env,
          DB: failingWhere(
            /^select [\s\S]*"origin_app_version"[\s\S]* from "workflow_resource_runs"/iu,
            (values) =>
              values.some(
                (value) => typeof value === "string" && failing.has(value)
              )
          ),
        })
    );

    expect(outcome).toStrictEqual(behindFailingWas);
  });

  it("removes each wait refused for good with its refusal, never trying it again, so a healthy wait behind more of them than the bound gets the event", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const healthy = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, healthy, "conv-1");
    const refusing = await endedWaits(mailing, "conv-1", waitsPerDelivery + 5);
    const event = mail(mailing.connectionId, "conv-1");
    const first = await outcomeOf(deliverConnectorEvent(env, event));
    const afterFirst = {
      registered: await registered(refusing),
      inbox: await inboxOf(healthy),
    };
    const again = await outcomeOf(deliverConnectorEvent(env, event));
    const next = mail(mailing.connectionId, "conv-1");
    const refusedOnce = await Promise.all(
      refusing.map(async (runId) => {
        const reasons = await auditedOf(
          "workflow.event.wait_refused",
          runId,
          "reason"
        );
        return reasons.length;
      })
    );

    expect({
      first,
      afterFirst,
      again,
      registered: await registered(refusing),
      inbox: await inboxOf(healthy),
      refusedOnce: refusedOnce.every((count) => count === 1),
      next: await outcomeOf(deliverConnectorEvent(env, next)),
    }).toStrictEqual({
      first: "failed",
      afterFirst: { registered: 5, inbox: [] },
      again: "fulfilled",
      registered: 0,
      inbox: ["conv-1"],
      refusedOnce: true,
      next: "fulfilled",
    });
  });

  it("deletes in its sweep only what is still due as it deletes, not a personal event its owner's approval made used again meanwhile", async () => {
    const owner = await person("admin");
    const admin = await person("admin");
    const connectionId = await connection({ owner: owner.userId });
    const ending = await mailWorkflow(owner, connectionId);
    const staying = await mailWorkflow(admin, connectionId, { lingers: false });
    await shareWorkflowResource(env, admin, staying.workflow.id, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    const event = mail(connectionId, "conv-1", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    // Its only consented use goes with its workflow, which deletes
    // nothing kept: the sweep does.
    await deleteWorkflowResource(env, owner, ending.workflow.id);
    const sweeping = interleaving(
      {
        pattern: /^delete from "kept_event_takes"/iu,
        // The batch binds the IDs it deletes as one list (`inList`).
        bound: JSON.stringify([await keptIdOf(connectionId, event.id)]),
      },
      async () => {
        await approveWorkflowBinding(env, owner, staying.workflow.id, {
          alias: "mail",
          target: { kind: "event", permissionId: staying.grant },
          reviewed: { version: 1 },
        });
      }
    );
    await sweepEventWaits(sweeping);
    const kept = await keptCount(connectionId);
    const runId = await started(staying, "conv-1", owner);
    await vi.waitFor(async () => {
      await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-1"]);
    }, settles);

    expect(kept).toBe(1);
  });
});

describe("a reply to its owner's own mailbox, end to end", () => {
  // Through core's clock, which tells the real connect where to listen,
  // connect's own sync priming the mailbox and reading Graph's answer
  // (the tests' stand-in, test/connect-providers.ts), and core's clock
  // again delivering what it read.
  const idp = mockIdp();
  const { signedIn } = jsonWorkflowAppsOf(idp);

  it("reaches the owner's run, which waits for it only after it came, once the owner approved the workflow's use of their mailbox", async () => {
    const owner = await signedIn("admin");
    const connectionId = await connectOwn(owner);
    const mailbox = String(owner.person.oid);
    const mailing = await mailWorkflow(owner.acting, connectionId, {
      lingers: false,
      data: JSON.stringify(v.json().descriptor),
    });
    // The clock tells connect to listen there, and connect's sync, in
    // the same minute, primes the mailbox: it reads from now on. A sync
    // that ran out of its time (`syncTimeMs`, read off the wall clock)
    // primes it a minute later, which would read the reply as already
    // there and never deliver it: so the reply comes only once it is
    // primed.
    await vi.waitFor(async () => {
      await runMinuteTasks();
      await expect(primed(connectionId)).resolves.toBeTruthy();
    }, settles);
    // The reply comes before the run reaches its wait: here, before the
    // run even starts.
    await arrives(mailbox, {
      ...invoiceMail(mailbox, 1, new Date().toISOString()),
      conversationId: "conv-reply",
    });
    await vi.waitFor(async () => {
      if ((await keptCount(connectionId)) === 0) {
        await connectDb().prepare("UPDATE event_sources SET poll_at = 0").run();
        await runMinuteTasks();
      }
      await expect(keptCount(connectionId)).resolves.toBe(1);
    }, settles);
    const runId = await started(mailing, "conv-reply", owner.acting);
    await vi.waitFor(async () => {
      await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-reply"]);
    }, settles);

    await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-reply"]);
  });
});

/**
 * `events` in connect's outbox as its sync read them (at `createdAt`),
 * due now in the order given after anything due at `retryAt`, their
 * triggers started already when `triggeredAt` is given: their outbox IDs.
 */
const outboxed = async (
  events: readonly ConnectorEvent[],
  {
    retryAt = 0,
    createdAt = Date.now(),
    triggeredAt = null,
  }: { retryAt?: number; createdAt?: number; triggeredAt?: number | null } = {}
): Promise<string[]> => {
  const ids = events.map(() => crypto.randomUUID());
  const db = connectDb();
  await db.batch(
    events.map((event, at) =>
      db
        .prepare(
          "INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at, triggered_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)"
        )
        .bind(
          ids[at],
          // A key as connect writes one: a source, and an event's own ID.
          JSON.stringify([
            `source-${event.connection}`,
            `${event.id}-${unique()}`,
          ]),
          event.connection,
          JSON.stringify(event),
          retryAt + at,
          createdAt,
          triggeredAt
        )
    )
  );
  return ids;
};

/** What connect's outbox holds of `connectionId`: how many, put off, failed. */
const outboxOf = async (connectionId: string) => {
  const row = await connectDb()
    .prepare(
      "SELECT COUNT(*) AS held, COUNT(triggered_at) AS putOff, COALESCE(SUM(attempts), 0) AS attempts FROM connector_events WHERE connection_id = ?"
    )
    .bind(connectionId)
    .first<{ held: number; putOff: number; attempts: number }>();
  return row ?? { held: 0, putOff: 0, attempts: 0 };
};

/**
 * A trigger of `admin`'s starting a workflow of theirs on each mail
 * received at `connectionId`, granted to hear it: its ID.
 */
const mailTrigger = async (
  admin: Identity,
  connectionId: string
): Promise<string> => {
  const workflow = await createWorkflowResource(env, admin, `file-${unique()}`);
  await publishDefinition(
    env,
    admin,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ subject: { kind: "string" } }),
      steps: [],
    })
  );
  const trigger = await createTriggerResource(env, admin, {
    kind: "connector",
    workflowId: workflow.id,
    config: {
      connection: { connectionId },
      event: received,
      input: { fields: { subject: "/payload/subject" }, defaults: {} },
    },
  });
  const subject = {
    type: "trigger",
    triggerId: triggerIdSchema.parse(trigger.id),
  } as const;
  await granted(admin, {
    subject,
    object: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(workflow.id),
    },
    actions: ["start"],
  });
  await granted(admin, {
    subject,
    object: {
      type: "connection",
      connectionId: connectionIdSchema.parse(connectionId),
    },
    actions: [readAction],
  });
  return trigger.id;
};

/** How many runs trigger `id` started. */
const startedBy = async (id: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM workflow_start_receipts WHERE invoker_type = 'trigger' AND invoker_id = ?"
  )
    .bind(id)
    .first<{ count: number }>();
  return row?.count ?? 0;
};

/**
 * One minute's delivery (`pumpConnectorEvents`), measured: the D1 queries
 * it made (`countingQueries`, the audit drain apart), and its other
 * subrequests, connect's calls and its calls to Durable Objects.
 */
const pumpMeasured = async (): Promise<{ queries: number; calls: number }> => {
  const { db, queries } = countingQueries();
  let calls = 0;
  /** `target`, counting each method called on it (`calls`). */
  const callsOf = <T extends object>(target: T): T =>
    new Proxy(target, {
      get: (inner, key): unknown => {
        const value: unknown = Reflect.get(inner, key);
        if (typeof value !== "function") {
          return value;
        }
        return (...args: unknown[]): unknown => {
          calls += 1;
          const result: unknown = Reflect.apply(value, inner, args);
          return result;
        };
      },
    });
  /** Namespace `target`, its objects' stubs counting each call. */
  const objectsOf = <T extends object>(target: T): T =>
    new Proxy(target, {
      get: (inner, key): unknown => {
        const value: unknown = Reflect.get(inner, key);
        if (typeof value !== "function") {
          return value;
        }
        if (key === "get" || key === "getByName" || key === "jurisdiction") {
          return (...args: unknown[]): unknown => {
            const made: unknown = Reflect.apply(value, inner, args);
            if (typeof made !== "object" || made === null) {
              return made;
            }
            return key === "jurisdiction" ? objectsOf(made) : callsOf(made);
          };
        }
        return value.bind(inner);
      },
    });
  // The env, its database counting queries, connect counting calls, and
  // each namespace's objects counting calls.
  const measured = new Proxy(env, {
    get: (target, name): unknown => {
      const binding: unknown = Reflect.get(target, name);
      if (name === "DB") {
        return db;
      }
      if (typeof binding !== "object" || binding === null) {
        return binding;
      }
      if (name === "CONNECT") {
        return callsOf(binding);
      }
      return "idFromName" in binding ? objectsOf(binding) : binding;
    },
  });
  await pumpConnectorEvents(measured);
  return { queries: queries(), calls };
};

describe("a minute's delivery", () => {
  it("delivers as many events no wait may take as connect hands it, as before waits came", async () => {
    const admin = await person("admin");
    // Waits on another connection: these events' use check finds none.
    await mailWorkflow(admin, await connection());
    const quiet = await connection();
    await outboxed(
      Array.from({ length: eventsPerMinute }, (_, at) =>
        mail(quiet, `conv-${at}`)
      )
    );
    await pumpConnectorEvents(env);

    await expect(outboxOf(quiet)).resolves.toStrictEqual({
      held: 0,
      putOff: 0,
      attempts: 0,
    });
  });

  it("starts every trigger of the events connect hands it in the same minute, however many events with waits on a busy connection come first, and routes those it puts off in the minutes after, each once", async () => {
    const admin = await person("admin");
    // An approved binding on the busy connection: each of its events has
    // a use, and is routed, more than one minute's share holds.
    const busy = await mailWorkflow(admin, await connection());
    const waiting = await waitingRun(busy, "conv-last");
    await reachesWait(busy, waiting, "conv-last");
    const busyEvents = Array.from({ length: 40 }, (_, at) =>
      mail(busy.connectionId, at === 39 ? "conv-last" : `conv-${at}`)
    );
    await outboxed(busyEvents);
    // A second connection's trigger events, behind all of them.
    const quiet = await connection();
    const trigger = await mailTrigger(admin, quiet);
    await outboxed(
      Array.from({ length: 5 }, (_, at) => mail(quiet, `trigger-${at}`)),
      { retryAt: busyEvents.length }
    );
    await pumpConnectorEvents(env);
    const first = {
      started: await startedBy(trigger),
      quiet: await outboxOf(quiet),
      busy: await outboxOf(busy.connectionId),
    };
    // The minutes after, until the busy connection's are all routed.
    let minutes = 1;
    let { held } = first.busy;
    while (held > 0 && minutes < 10) {
      // oxlint-disable-next-line no-await-in-loop -- one minute after another
      await pumpConnectorEvents(env);
      // oxlint-disable-next-line no-await-in-loop -- as above
      ({ held } = await outboxOf(busy.connectionId));
      minutes += 1;
    }

    expect({
      started: first.started,
      quiet: first.quiet,
      // What the first minute couldn't route waits in the second queue,
      // nothing failed.
      putOff: first.busy.held > 0 && first.busy.putOff === first.busy.held,
      failed: first.busy.attempts,
      routedLater: minutes > 1,
      left: await outboxOf(busy.connectionId),
      kept: await keptCount(busy.connectionId),
      inbox: await inboxOf(waiting),
      // Its triggers started once, though routed a minute later.
      startedOnce: await startedBy(trigger),
    }).toStrictEqual({
      started: 5,
      quiet: { held: 0, putOff: 0, attempts: 0 },
      putOff: true,
      failed: 0,
      routedLater: true,
      left: { held: 0, putOff: 0, attempts: 0 },
      kept: busyEvents.length,
      inbox: ["conv-last"],
      startedOnce: 5,
    });
  });

  it("adds to what a minute of trigger starts makes at most its share of D1 queries and one routing's most, with as many events as connect hands at once in each queue", async () => {
    const admin = await person("admin");
    // A minute as before waits came: as many events as connect hands at
    // once, each starting a trigger, none with a use.
    const quiet = await connection();
    await mailTrigger(admin, quiet);
    await outboxed(
      Array.from({ length: eventsPerMinute }, (_, at) =>
        mail(quiet, `conv-${at}`)
      )
    );
    const triggersOnly = await pumpMeasured();
    // A minute at its most: as many again, each also with a use, and as
    // many put off before, every one routed, some handed to waiting runs.
    const busy = await mailWorkflow(admin, await connection());
    await mailTrigger(admin, busy.connectionId);
    for (let at = 0; at < 3; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      const runId = await waitingRun(busy, "conv-0");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await reachesWait(busy, runId, "conv-0");
    }
    const events = (length: number) =>
      Array.from({ length }, (_, at) =>
        mail(busy.connectionId, at % 10 === 0 ? "conv-0" : `conv-${at}`)
      );
    await outboxed(events(eventsPerMinute), { triggeredAt: Date.now() });
    await outboxed(events(eventsPerMinute), { retryAt: eventsPerMinute });
    const most = await pumpMeasured();
    // Routing's most: its share, then one more routing at its most, and
    // the one query finding which events have a use.
    const routingMost =
      deliveryQueries +
      stampQueries +
      routedQueries +
      drainQueries +
      waitsPerDelivery * (handOffQueries + drainQueries) +
      1;
    console.info("a minute's D1 queries and other subrequests", {
      triggersOnly,
      most,
      routingMost,
    });

    expect({
      queries: most.queries - triggersOnly.queries <= routingMost,
      // Its other subrequests: connect's three calls and each run's
      // object a routing hands an event to.
      calls: most.calls - triggersOnly.calls <= routingMost,
    }).toStrictEqual({ queries: true, calls: true });
  });

  it("drops an event put off past its day, never routing it, and audits it once with how many", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
    const now = Date.now();
    const old = now - keptWindowMs - 60_000;
    const late = await outboxed(
      [
        mail(mailing.connectionId, "conv-1"),
        mail(mailing.connectionId, "conv-1"),
      ],
      { createdAt: old, triggeredAt: old }
    );
    await pumpConnectorEvents(env, new Date(now));
    await drainAuditOutboxes(env);
    const audited = await allEvents();
    const dropped = audited.filter(
      ({ action, target }) =>
        action === "connection.events.dropped" &&
        target?.id === mailing.connectionId
    );

    expect({
      late: late.length,
      left: await outboxOf(mailing.connectionId),
      kept: await keptCount(mailing.connectionId),
      inbox: await inboxOf(runId),
      dropped: dropped.map(({ detail }) => detail),
    }).toStrictEqual({
      late: 2,
      left: { held: 0, putOff: 0, attempts: 0 },
      kept: 0,
      inbox: [],
      dropped: [{ reason: "expired", count: 2 }],
    });
  });
});

describe("what a delivery costs", () => {
  // Each part of a routing, as event-waits.ts bounds it to fit the
  // minute's share (`waitsPerDelivery`), measured through the real path
  // with a counting D1,
  // at its most: an event no wait may take, one routed (kept, its
  // origin full, a personal one's), each hand-off (handed, refused at
  // admission, an event not kept handed), and a run's own mail's stamp.
  // The audit drains a write starts are counted apart (`drainQueries`).
  it("charges each part of a delivery what it makes of D1 at its most", async () => {
    /** The D1 queries routing `event` makes, and what came of it. */
    const routing = async (event: ConnectorEvent) => {
      const { db, queries } = countingQueries();
      const tally = newTally();
      await outcomeOf(
        routeConnectorEvent({ ...env, DB: db }, event, undefined, tally)
      );
      return { made: queries(), tally };
    };
    const admin = await person("admin");
    const unused = await connection();
    const shared = await mailWorkflow(admin, await connection());
    const full = await mailWorkflow(admin, await connection());
    await keptRowsOf(full.connectionId, keptPerSource);
    const owner = await person("admin");
    const personal = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const at = async (
      mailing: MailWorkflow,
      conversation: string,
      by?: Identity
    ): Promise<string> => {
      const runId = await waitingRun(mailing, conversation, by);
      await reachesWait(mailing, runId, conversation);
      return runId;
    };
    for (let each = 0; each < 3; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await at(shared, "conv-3");
    }
    await at(shared, "conv-1");
    await at(shared, "conv-r");
    await at(full, "conv-1");
    await at(personal, "conv-1", owner);
    const personalMail = (conversation: string) =>
      mail(personal.connectionId, conversation, { owner: owner.userId });

    const unrouted = await routing(mail(unused, "conv-1"));
    const bases = {
      shared: await routing(mail(shared.connectionId, "nobody")),
      full: await routing(mail(full.connectionId, "nobody")),
      personal: await routing(personalMail("nobody")),
    };
    // Each hand-off's shape, beside the routing of the same shape with
    // none, whose queries it adds to.
    const handing = [
      {
        base: bases.shared,
        delivery: await routing(mail(shared.connectionId, "conv-1")),
      },
      {
        base: bases.shared,
        delivery: await routing(mail(shared.connectionId, "conv-3")),
      },
      {
        base: bases.shared,
        // Its contract refuses the data: refused as the run's inbox admits it.
        delivery: await routing(
          mail(shared.connectionId, "conv-r", {
            payload: { conversationId: "conv-r", subject: 7, from: null },
          })
        ),
      },
      {
        base: bases.full,
        delivery: await routing(mail(full.connectionId, "conv-1")),
      },
      {
        base: bases.personal,
        delivery: await routing(personalMail("conv-1")),
      },
    ];
    const perHandOff = handing.map(({ base, delivery: { made, tally } }) =>
      tally.handOffs === 0 ? Number.NaN : (made - base.made) / tally.handOffs
    );
    const { stamp } = await stampedMail(
      env,
      { run: await waitingRun(shared, "conv-s"), stepKey: `step-${unique()}` },
      {
        connectionId: shared.connectionId,
        action: "users.sendMail",
        input: {
          mailbox: mailboxOf(shared.connectionId),
          message: {
            toRecipients: [
              { emailAddress: { address: mailboxOf(shared.connectionId) } },
            ],
            subject: "Re: the order",
            body: { content: "On its way." },
          },
        },
      }
    );
    const stamping = countingQueries();
    await stampedEventRun(
      { ...env, DB: stamping.db },
      {
        ...mail(shared.connectionId, "conv-s"),
        payload: {
          conversationId: "conv-s",
          subject: "Re: the order",
          from: { address: mailboxOf(shared.connectionId) },
        },
        stamp,
      }
    );
    expect({
      // An event no wait may take, should one get past the minute's use
      // filter: its use check alone.
      unrouted: { made: unrouted.made, routed: unrouted.tally.routed },
      routed: Math.max(...Object.values(bases).map(({ made }) => made)),
      handOff: Math.max(...perHandOff),
      stamp: stamping.queries(),
      handedAll: handing.map(({ delivery }) => delivery.tally.handOffs),
      // So the most one routing makes fits the minute's share.
      fits:
        stampQueries +
          routedQueries +
          drainQueries +
          waitsPerDelivery * (handOffQueries + drainQueries) <=
        deliveryQueries,
    }).toStrictEqual({
      unrouted: { made: 1, routed: false },
      routed: routedQueries,
      handOff: handOffQueries,
      stamp: stampQueries,
      handedAll: [1, 3, 1, 1, 1],
      fits: true,
    });
  });
});

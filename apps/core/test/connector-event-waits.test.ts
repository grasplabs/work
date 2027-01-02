import { v } from "@grasp-os/runtime/app";
import {
  connectorEventDayMs,
  eventListenersMax,
} from "@grasp-os/shared/connector-events";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  connectionIdSchema,
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { maxLiveRunsPerPrincipal } from "@grasp-os/shared/workflow-resources";
import type { ConnectorEvent } from "@grasp-os/shared/workflows";
import { decode } from "@grasp-os/workerflow/codec";
import {
  formatLimits,
  workflowSchemaUrl,
} from "@grasp-os/workflow-schema/format";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { invoiceMail } from "../../connect/test/fixtures/graph-events.ts";
import { drainQueries, isOutboxWrite } from "../src/audit/outbox.ts";
import { approveBinding, revokeBinding } from "../src/bindings/approvals.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { WorkflowClock, workflowClocks } from "../src/clock/workflow-clock.ts";
import { setConnectionAudience } from "../src/connections/audiences.ts";
import { personOf } from "../src/connections/person.ts";
import { countingQueries as countingOf } from "../src/db/d1.ts";
import { retryErasures } from "../src/organization/erasure/person-erasure.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions/permissions.ts";
import { requireResourceRole } from "../src/permissions/resources.ts";
import { inJurisdiction, workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { publishCatalogContract } from "../src/workflows/catalog.ts";
import { countedWork } from "../src/workflows/clock-batch.ts";
import {
  listenersOf,
  pumpConnectorEvents,
  startQueries,
  startsPerMinute,
} from "../src/workflows/connector-events.ts";
import { maxHeldMs } from "../src/workflows/connector-triggers.ts";
import { deleteWorkflowResource } from "../src/workflows/deletion.ts";
import { matchHashOf } from "../src/workflows/event-matches.ts";
import { createEventSource } from "../src/workflows/event-sources.ts";
import {
  connectorEventIdOf,
  deliveryQueries,
  enterMatchWait,
  eventsPerMinute,
  handOffQueries,
  handSourceEvent,
  keepSourceEvent,
  keptPerSource,
  routedQueries,
  stampQueries,
  sweepEventWaits,
  waitsPerDelivery,
} from "../src/workflows/event-waits.ts";
import { keptPerStatement } from "../src/workflows/kept-events.ts";
import { stampedEventRun, stampedMail } from "../src/workflows/mail-stamps.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import { callingRunOf } from "../src/workflows/resource-authority.ts";
import { terminateResourceRun } from "../src/workflows/resource-run-stops.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { startDueScheduleTriggers } from "../src/workflows/schedule-triggers.ts";
import { startWorkflow } from "../src/workflows/starts.ts";
import { createTriggerResource } from "../src/workflows/trigger-resources.ts";
import { refusingCallsOf } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { shareTestConnection } from "./brain-audiences.ts";
import { consentCode, graphControlUrl } from "./connect-providers.ts";
import {
  atHourlyLimit,
  delivered,
  deliveredAgain,
  minute,
  outboxed,
  outboxOf,
  ownOutbox,
} from "./connector-outbox.ts";
import type { Settlement } from "./connector-outbox.ts";
import { countingQueries } from "./counting-queries.ts";
import { interleaving } from "./d1-faults.ts";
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
  whileEngineRefuses,
  woken,
} from "./runs.ts";
import { person } from "./sealed-apps.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { routed, signedInApi, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Waits on a connection's own events by a match (event-waits.ts,
// GRA-1660), from their threat model. A run waits for the mail of its
// own conversation, `m365.mail.received` whose payload's
// `/conversationId` is its own; connect reads the mail and core delivers
// the event through its outbox, as core's clock takes it (`delivered`). The ways it can fail,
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
  id = `connection-${unique()}`,
}: { owner?: string; status?: string; id?: string } = {}): Promise<string> => {
  const account = mailboxOf(id);
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', ?, ?, ?, 'native', 'microsoft-365', ?, ?, ?, ?)"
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
  if (owner === undefined) {
    await shareTestConnection(id);
  }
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
      bindings: { events: { mail: { contract } } },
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
  const approval = await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias: "mail",
      target: { kind: "event", permissionId: grant },
      reviewed: { version: 1 },
    }
  );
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
  step = "awaitMail",
  on: Env = env
): Promise<void> => {
  const run = await callingRunOf(env, workflow.id, runId);
  if (run === undefined) {
    throw new Error(`Run ${runId} isn't live`);
  }
  await enterMatchWait(
    on,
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

/** The subjects of the mails in run `runId`'s inbox, oldest first. */
const subjectsOf = async (runId: string): Promise<unknown[]> => {
  const journal = await runObject(runId).journal();
  return (journal?.events ?? []).map(
    (each) =>
      z
        .object({ data: z.object({ subject: z.string() }) })
        .parse(decode(each.payload)).data.subject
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

/**
 * How many disconnects of `connectionId` connect's outbox holds still: a
 * drain appends each to the log, and keeps it until what must be done
 * before it leaves is done (clock/audit-drains.ts).
 */
const disconnectsHeld = async (connectionId: string): Promise<number> => {
  const row = await connectDb()
    .prepare(
      "SELECT count(*) AS held FROM audit_outbox WHERE event ->> '$.action' = 'connection.disconnect' AND event ->> '$.target.id' = ?"
    )
    .bind(connectionId)
    .first<{ held: number }>();
  return row?.held ?? 0;
};

/** Where `userId`'s erasure's `connect` area stands. */
const connectAreaOf = async (userId: string): Promise<string | undefined> => {
  const row = await env.DB.prepare(
    "SELECT state FROM person_erasure_areas WHERE user_id = ? AND area = 'connect'"
  )
    .bind(userId)
    .first<{ state: string }>();
  return row?.state;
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
const outcomeOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return "fulfilled";
  } catch (error) {
    return (
      z.object({ code: z.string() }).safeParse(error).data?.code ?? "failed"
    );
  }
};

ownOutbox();

describe("waits on a connection's events", () => {
  const idp = mockIdp();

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
    const settled = await delivered(mail(mailing.connectionId, "conv-1"));
    await reachesWait(lingering, later, "conv-1");

    expect({
      settled,
      first: await inboxOf(first),
      other: await inboxOf(other),
      later: await inboxOf(later),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({
      settled: "done",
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
    await delivered(event);
    await delivered(event);

    await expect(inboxOf(runId)).resolves.toStrictEqual(["conv-1"]);
  });

  it("takes a kept event once when its run is cut off in the middle of entering its wait and tries the step again", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection(), {
      lingers: false,
    });
    await delivered(mail(mailing.connectionId, "conv-1"));
    // The run's activation dies once its inbox admitted the event, before
    // its take is recorded: the step isn't journaled, and the engine runs
    // it again, as after a kill there.
    const prepare = env.DB.prepare.bind(env.DB);
    let cut = 0;
    const cutting = vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
      if (cut === 0 && /^insert into "kept_event_takes"/iu.test(query)) {
        cut += 1;
        throw new Error("the run's activation went down");
      }
      return prepare(query);
    });
    try {
      const runId = await started(mailing, "conv-1");
      await vi.waitFor(async () => {
        const take = await env.DB.prepare(
          "SELECT event_id FROM kept_event_takes WHERE run_id = ?"
        )
          .bind(runId)
          .first();
        expect(take).not.toBeNull();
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
    const ids = await outboxed(
      ["inbox", "archive"].map((resource) =>
        mail(connectionId, "conv-1", { id, resource })
      )
    );
    const settled = await minute();

    expect({
      settled: ids.map((outboxId) => settled.get(outboxId)),
      inbox: await inboxOf(inInbox),
      archive: await inboxOf(inArchive),
    }).toStrictEqual({
      settled: ["done", "done"],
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
    await delivered(mail(await connection(), "conv-1"));
    await delivered(
      mail(mailing.connectionId, "conv-1", { resource: "invoices@acme.test" })
    );
    const forged = await handSourceEvent(
      env,
      await keepSourceEvent(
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
      )
    );
    const before = await inboxOf(runId);
    // The one that is its answer, last: the wait still takes it.
    await delivered(mail(mailing.connectionId, "conv-1"));

    expect({ forged, before, after: await inboxOf(runId) }).toStrictEqual({
      forged: "unkept",
      before: [],
      after: ["conv-1"],
    });
  });

  it("wakes only the owner's runs on a personal connection they approved themself, refusing anyone else's wait, another admin's too", async () => {
    // The owner, an admin, grants and approves; neither another admin nor a
    // colleague can share this account.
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
      await expect(
        shareWorkflowResource(env, owner, mailing.workflow.id, {
          type: "person",
          id: each.userId,
          role: "user",
        })
      ).rejects.toMatchObject({ code: "workflow.share_unreadable" });
    }
    await expect(
      auditedOf("workflow.member.refused", mailing.workflow.id, "reason")
    ).resolves.toStrictEqual([
      "workflow.share_unreadable",
      "workflow.share_unreadable",
    ]);
    const own = await runAtWait(mailing, "conv-1", owner);
    await expect(started(mailing, "conv-1", admin)).rejects.toMatchObject({
      code: "workflow.start_denied",
    });
    await delivered(
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    const listening = await listenedAt(mailing.connectionId);

    expect({
      own: await inboxOf(own),
      listened: listening.map(({ owner: listener }) => listener),
    }).toStrictEqual({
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
    await delivered(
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

  it("checks the current audience as a run takes a live or kept event", async () => {
    const admin = await person("admin");
    const connectionId = await connection();
    const live = await mailWorkflow(admin, connectionId, { lingers: false });
    const kept = await mailWorkflow(admin, connectionId);
    const listening = await runAtWait(live, "conv-1");
    const waiting = await waitingRun(kept, "conv-1");
    // Narrow the audience after finding the live wait. The same event
    // stays kept, and a run that reaches its wait later cannot take it.
    const racing = interleaving(
      { pattern: / AS held$/u, bound: live.workflow.id },
      async () => {
        await setConnectionAudience(
          env,
          admin,
          connectionId,
          { kind: "nobody" },
          { kind: "everyone" }
        );
      }
    );
    await delivered(mail(connectionId, "conv-1"), { on: racing });
    await reachesWait(kept, waiting, "conv-1");

    expect({
      live: await inboxOf(listening),
      refused: await auditedOf(
        "workflow.event.wait_refused",
        listening,
        "reason"
      ),
      kept: await keptCount(connectionId),
      later: await inboxOf(waiting),
    }).toStrictEqual({
      live: [],
      refused: ["event_denied"],
      kept: 1,
      later: [],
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
      { pattern: / AS held$/u, bound: mailing.workflow.id },
      async () => {
        await revokePermission(env, admin, mailing.grant);
      }
    );
    await delivered(event, { on: racing });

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
    // found the wait, before it is handed the event.
    const racing = interleaving(
      { pattern: / AS held$/u, bound: mailing.workflow.id },
      async () => {
        await env.CONNECT.disconnect({
          person: await personOf(env, admin),
          connectionId: mailing.connectionId,
        });
        await drainAuditOutboxes(env);
      }
    );
    await delivered(mail(mailing.connectionId, "conv-1"), { on: racing });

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
      { pattern: / AS held$/u, bound: mailing.workflow.id },
      async () => {
        await revokeBinding(
          env,
          admin,
          { type: "workflow", id: mailing.workflow.id },
          mailing.approval
        );
      }
    );
    await delivered(mail(mailing.connectionId, "conv-1"), { on: racing });

    expect({
      inbox: await inboxOf(runId),
      refused: await auditedOf("workflow.event.wait_refused", runId, "reason"),
    }).toStrictEqual({ inbox: [], refused: ["approval_revoked"] });
  });

  it("refuses a wait whose grant was revoked while its event was kept, taking nothing", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await delivered(mail(mailing.connectionId, "conv-1"));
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

  it("listens for nothing on a connection whose connector an admin turned off, until it is on again", async () => {
    const admin = await person("admin");
    const { api } = await signedInApi(idp, "admin");
    const mailing = await mailWorkflow(admin, await connection());
    const before = await listenedAt(mailing.connectionId);
    await api.connections.setOffered("native", "microsoft", false);
    const off = await listenedAt(mailing.connectionId);
    await api.connections.setOffered("native", "microsoft", true);

    expect({
      before: before.length,
      off,
      on: await listenedAt(mailing.connectionId),
    }).toStrictEqual({ before: 1, off: [], on: before });
  });

  it("leaves out no one's listener for those of a connector an admin turned off, reading them again only so many times", async () => {
    const admin = await person("admin");
    const { api } = await signedInApi(idp, "admin");
    const mailing = await mailWorkflow(admin, await connection());
    /**
     * More listeners than connect is told of, before every other
     * connection's: one approval of as many event types, on an account of
     * the connector turned off below.
     */
    const crowd = async () => {
      const made = await mailWorkflow(
        admin,
        await connection({ id: `a-${unique()}` })
      );
      await connectDb()
        .prepare("UPDATE connections SET provider = 'google' WHERE id = ?")
        .bind(made.connectionId)
        .run();
      await env.DB.prepare(
        `UPDATE binding_approvals SET event_listen = json_set(event_listen, '$.actions', json((
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i <= ?)
          SELECT json_group_object('crowd.mail-' || i, ?) FROM n))) WHERE id = ?`
      )
        .bind(eventListenersMax, readAction, made.approval)
        .run();
      return made;
    };
    /** Whom connect is told of, the queries that took, and whether connect was asked of a connection twice. */
    const told = async () => {
      const { db, queries } = countingQueries();
      const asked: string[] = [];
      const connect = new Proxy(env.CONNECT, {
        get: (target, key): unknown => {
          if (key === "connectionAccess") {
            return async (ids: readonly string[]) => {
              asked.push(...ids);
              return await target.connectionAccess(ids);
            };
          }
          const value: unknown = Reflect.get(target, key);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      });
      const listeners = await listenersOf({
        ...env,
        DB: db,
        CONNECT: connect,
      });
      return {
        mailing: listeners.filter(
          ({ connection: at }) => at === mailing.connectionId
        ).length,
        crowd: listeners.some(({ type }) => type.startsWith("crowd.")),
        queries: queries(),
        askedTwice: new Set(asked).size !== asked.length,
      };
    };
    const crowds = [await crowd()];
    const on = await told();
    await api.connections.setOffered("native", "google", false);
    const off = await told();
    // One more than the first read and the most read again can leave out.
    for (let at = 0; at < 6; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one approval after another
      crowds.push(await crowd());
    }
    const crowded = await told();
    await api.connections.setOffered("native", "google", true);
    for (const { workflow, approval } of crowds) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await revokeBinding(
        env,
        admin,
        { type: "workflow", id: workflow.id },
        approval
      );
    }

    expect({ on, off, crowded }).toStrictEqual({
      // The hidden entries, the triggers and the waits.
      on: { mailing: 0, crowd: true, queries: 3, askedTwice: false },
      // The waits once more, the triggers not.
      off: { mailing: 1, crowd: false, queries: 4, askedTwice: false },
      crowded: { mailing: 0, crowd: false, queries: 8, askedTwice: false },
    });
  });

  it("keeps nothing more once the last approval naming the connection is revoked, and hands what it kept to no run", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const listening = await listenedAt(mailing.connectionId);
    const runId = await waitingRun(mailing, "conv-1");
    await delivered(mail(mailing.connectionId, "conv-1"));
    await revokeBinding(
      env,
      admin,
      { type: "workflow", id: mailing.workflow.id },
      mailing.approval
    );
    await delivered(mail(mailing.connectionId, "conv-2"));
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
      await delivered({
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

  it("hands a wait whose hand-off was cut off past its run's answer only the cut-off event, never the next one it couldn't keep, and records it as it is delivered again: one wait, one event", async () => {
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
    // Mails of one conversation, told apart by their subjects.
    const titled = (subject: string) =>
      mail(mailing.connectionId, "conv-1", {
        payload: {
          conversationId: "conv-1",
          subject,
          from: { address: "customer@outside.test" },
        },
      });
    const first = titled("cut off");
    // Core dies once the run took it, before recording its take.
    const cut = interleaving(
      { pattern: /^insert into "kept_event_takes"/u, bound: runId },
      () => {
        throw new Error("core went down");
      }
    );
    const broken = await delivered(first, { on: cut });
    // Nothing recorded: the next mail is offered to the wait, and its run
    // answers that another event answered it.
    const next = await delivered(titled("next"));
    const handed = await subjectsOf(runId);
    // The cut-off one delivered again is the same event: taken, recorded.
    await deliveredAgain();
    const recorded = await env.DB.prepare(
      "SELECT count(*) AS takes FROM kept_event_takes WHERE run_id = ?"
    )
      .bind(runId)
      .first<{ takes: number }>();

    expect({
      broken,
      next,
      handed,
      again: await subjectsOf(runId),
      takes: recorded?.takes,
    }).toStrictEqual({
      broken: "triggered",
      next: "done",
      handed: ["cut off"],
      again: ["cut off"],
      takes: 1,
    });
  });

  it("hands a wait one event when it claims a kept one while a delivery of one it couldn't keep is handing it that one", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    // Kept before the connection filled: the wait's to claim.
    await delivered(mail(mailing.connectionId, "conv-1"));
    await keptRowsOf(mailing.connectionId, keptPerSource);
    const runId = await waitingRun(mailing, "conv-1");
    const found = Promise.withResolvers<null>();
    const claimed = Promise.withResolvers<null>();
    // A mail it can't keep comes as the wait is registered: its delivery
    // finds the wait, and the wait claims what was kept before that
    // delivery hands it its mail.
    const handing = interleaving(
      { pattern: / AS held$/u, bound: mailing.workflow.id },
      async () => {
        found.resolve(null);
        await claimed.promise;
      }
    );
    let delivering: Promise<Settlement> | undefined;
    const registering = interleaving(
      { pattern: /^insert into "event_waits"/u, bound: runId },
      async () => {},
      async () => {
        delivering = delivered(mail(mailing.connectionId, "conv-1"), {
          on: handing,
        });
        await found.promise;
      }
    );
    const entering = await outcomeOf(
      reachesWait(mailing, runId, "conv-1", "awaitMail", registering)
    );
    claimed.resolve(null);

    expect({
      entering,
      settled: await delivering,
      inbox: await inboxOf(runId),
    }).toStrictEqual({
      entering: "fulfilled",
      settled: "done",
      inbox: ["conv-1"],
    });
  });

  it("refuses a start once its connection reads its events by another action than when approved", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    await env.DB.prepare(
      "UPDATE binding_approvals SET event_listen = ? WHERE id = ?"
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

describe("what a connection's kept events are", () => {
  const idp = mockIdp();

  it("are only of a type an approval's contract takes, not another a trigger hears by the same read", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    // A type no contract of a wait takes, read by the same action (a
    // release connector's own type, say), as a trigger hears it.
    await delivered(
      mail(mailing.connectionId, "conv-1", { type: `${received}.flagged` })
    );
    const other = await keptCount(mailing.connectionId);
    await delivered(mail(mailing.connectionId, "conv-1"));

    expect({
      other,
      received: await keptCount(mailing.connectionId),
    }).toStrictEqual({ other: 0, received: 1 });
  });

  it("are deleted once their connection is disconnected, before connect's record of it leaves its outbox", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const elsewhere = await mailWorkflow(admin, await connection());
    await delivered(mail(mailing.connectionId, "conv-1"));
    await delivered(mail(elsewhere.connectionId, "conv-1"));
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

  it("hold their disconnect's record in connect's outbox while more are left than one drain deletes, and let it go once the next drain deleted the rest", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    await delivered(mail(mailing.connectionId, "conv-1"));
    // More than one drain's ten batches of a hundred.
    await keptRowsOf(mailing.connectionId, 1050);
    await env.CONNECT.disconnect({
      person: await personOf(env, admin),
      connectionId: mailing.connectionId,
    });
    await drainAuditOutboxes(env);
    const first = {
      kept: await keptCount(mailing.connectionId),
      held: await disconnectsHeld(mailing.connectionId),
    };
    await drainAuditOutboxes(env);

    expect({
      first,
      kept: await keptCount(mailing.connectionId),
      held: await disconnectsHeld(mailing.connectionId),
    }).toStrictEqual({ first: { kept: 51, held: 1 }, kept: 0, held: 0 });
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
    const settled = await delivered(event, { on: late });
    const kept = await keptCount(mailing.connectionId);
    await deliveredAgain();

    expect({
      settled,
      kept,
      again: await keptCount(mailing.connectionId),
      inbox: await inboxOf(runId),
    }).toStrictEqual({ settled: "done", kept: 0, again: 0, inbox: [] });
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
    await delivered(event);
    await delivered(mail(shared.connectionId, "conv-1"));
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

  it("keep their owner's erasure's connect area pending while more are left than one run of it deletes, complete once the next deleted the rest", async () => {
    const owner = await person("admin");
    const admin = await signedInApi(idp, "admin");
    const personal = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    // More than one run's ten batches of a hundred.
    await keptRowsOf(personal.connectionId, 1050, owner.userId);
    await admin.api.members.remove(owner.userId);
    await admin.api.members.erase(owner.userId, "Person");
    const first = {
      kept: await keptCount(personal.connectionId),
      area: await connectAreaOf(owner.userId),
    };
    await retryErasures(env);

    expect({
      first,
      kept: await keptCount(personal.connectionId),
      area: await connectAreaOf(owner.userId),
    }).toStrictEqual({
      first: { kept: 50, area: "pending" },
      kept: 0,
      area: "complete",
    });
  });
});

/** A workflow of `owner`'s waiting on their own personal connection. */
const personalMail = async (owner: Identity) =>
  await mailWorkflow(owner, await connection({ owner: owner.userId }));

describe("a personal connection's kept events", () => {
  const idp = mockIdp();

  it("hands what it kept to the owner's wait reached later, read from their own object", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await delivered(event);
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
    const broken = await delivered(event, { on: cut });
    const kept = await keptCount(mailing.connectionId);
    await reachesWait(mailing, runId, "conv-1");
    const reached = await inboxOf(runId);
    // Connect delivers it again, as it does an event core failed.
    const again = await deliveredAgain();

    expect({
      broken,
      kept,
      reached,
      again,
      inbox: await inboxOf(runId),
    }).toStrictEqual({
      broken: "triggered",
      kept: 1,
      reached: [],
      again: ["done"],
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
    const settled = await delivered(
      mail(mailing.connectionId, "conv-1", { owner: owner.userId }),
      { on: reachedMeanwhile }
    );

    expect({ settled, inbox: await inboxOf(runId) }).toStrictEqual({
      settled: "done",
      inbox: ["conv-1"],
    });
  });

  it("hands nothing once its day is past, its payload gone from the owner's object with it", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await delivered(event);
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
    await delivered(event, { on: erasedMeanwhile });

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
    await delivered(personal);
    await delivered(other);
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
    await delivered(event);
    await delivered({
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
    await delivered(event);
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
    await delivered(event);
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

  it("hold their disconnect's record while the owner's object can't delete their payloads, and are deleted, payloads first, by a later drain", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    await waitingRun(mailing, "conv-1");
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await delivered(event);
    await env.CONNECT.disconnect({
      person: await personOf(env, owner),
      connectionId: mailing.connectionId,
    });
    // The owner's object out of reach for the first drain.
    await drainAuditOutboxes({
      ...env,
      WORKSPACES: z
        .custom<Env["WORKSPACES"]>()
        .parse(refusingCallsOf(env.WORKSPACES, "deleteEventPayloads")),
    });
    const away = {
      kept: await keptCount(mailing.connectionId),
      payload:
        (await payloadIn(owner, mailing.connectionId, event.id)) !== undefined,
      held: await disconnectsHeld(mailing.connectionId),
    };
    await drainAuditOutboxes(env);

    expect({
      away,
      kept: await keptCount(mailing.connectionId),
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      held: await disconnectsHeld(mailing.connectionId),
    }).toStrictEqual({
      away: { kept: 1, payload: true, held: 1 },
      kept: 0,
      payload: undefined,
      held: 0,
    });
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
    await delivered(event, { on: disconnectedMeanwhile });

    expect({
      payload: await payloadIn(owner, mailing.connectionId, event.id),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ payload: undefined, kept: 0 });
  });

  it("hands the event its delivery again brought to the wait that passed it over, its payload gone, and the run's next wait the next mail", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const titled = (subject: string) =>
      mail(mailing.connectionId, "conv-1", {
        owner: owner.userId,
        payload: {
          conversationId: "conv-1",
          subject,
          from: { address: "customer@outside.test" },
        },
      });
    const event = titled("cut off");
    // Core dies once D1 kept it, before the owner's object did.
    const cut = interleaving(
      { pattern: /^insert into "kept_events"/u, bound: owner.userId },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    await delivered(event, { on: cut });
    // Its wait claims it and finds its payload gone: passed over, nothing
    // recorded, so its delivery again, which keeps the payload, hands it.
    const run = await callingRunOf(env, mailing.workflow.id, runId);
    if (run === undefined) {
      throw new Error(`Run ${runId} isn't live`);
    }
    await enterMatchWait(
      env,
      {
        run,
        step: "awaitMail",
        binding: "mail",
        types: [received],
        matchHash: await matchHashOf("/conversationId", "conv-1"),
      },
      Date.now() + 3_600_000
    );
    const passed = await subjectsOf(runId);
    await deliveredAgain();
    const handed = await subjectsOf(runId);
    await reachesWait(mailing, runId, "conv-1", "awaitMailAgain");
    await delivered(titled("next"));

    expect({ passed, handed, next: await subjectsOf(runId) }).toStrictEqual({
      passed: [],
      handed: ["cut off"],
      next: ["cut off", "next"],
    });
  });

  it("hands a wait entered again after its claim was cut off no kept event past its day", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    await delivered(mail(mailing.connectionId, "conv-1"));
    const runId = await waitingRun(mailing, "conv-1");
    // Core dies once the wait claimed the kept mail, before handing it.
    const cut = interleaving(
      { pattern: /^select "event_id" from "kept_event_takes"/u, bound: runId },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    const first = await outcomeOf(
      reachesWait(mailing, runId, "conv-1", "awaitMail", cut)
    );
    // Its day passes before the run enters the wait again, before the
    // sweep.
    await env.DB.prepare(
      "UPDATE kept_events SET expires_at = ? WHERE origin = ?"
    )
      .bind(
        Date.now() - 1,
        `connection:${JSON.stringify([mailing.connectionId, null])}`
      )
      .run();
    await reachesWait(mailing, runId, "conv-1");

    expect({ first, inbox: await inboxOf(runId) }).toStrictEqual({
      first: "failed",
      inbox: [],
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
    await delivered(event, { on: unusedMeanwhile });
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
    await delivered(event, { on: erasingMeanwhile });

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
      await delivered(event);
    }
    await workspace(env, personalWorkspaceId(owner.userId)).deleteEventPayloads(
      await Promise.all(
        gone.map(async ({ id }) => await keptIdOf(mailing.connectionId, id))
      )
    );
    await delivered(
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
      { pattern: / AS held$/u, bound: mailing.workflow.id },
      async () => {
        await revokePermission(env, owner, mailing.grant);
      }
    );
    await delivered(
      mail(mailing.connectionId, "conv-1", { owner: owner.userId }),
      { on: racing }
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
    await delivered(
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
        ...(bound ? { bindings: { events: { mail: { contract } } } } : {}),
        steps: [{ id: "linger", type: "wait", for: "1 hour" }],
      });
    await publishDefinition(env, admin, workflow.id, definition(false));
    const { runId } = await startWorkflow(
      env,
      { type: "person", person: owner },
      workflow.id,
      { expected: 1, args: { conversation: "conv-1" }, key: unique() }
    );
    if (runId === null) {
      throw new Error("The start admitted no run");
    }
    // Live, lingering at its first step, before the new version.
    await vi.waitFor(
      async () => {
        await expect(liveStatus(runId)).resolves.toBe("waiting");
      },
      { timeout: 30_000, interval: 100 }
    );
    await publishDefinition(env, admin, workflow.id, definition(true));
    const grant = await granted(admin, {
      subject: { type: "workflow", workflowId: workflow.id },
      object: { type: "connection", connectionId },
      actions: [readAction],
    });
    await approveBinding(
      env,
      admin,
      { type: "workflow", id: workflow.id },
      {
        alias: "mail",
        target: { kind: "event", permissionId: grant },
        reviewed: { version: 2 },
      }
    );
    await delivered(mail(connectionId, "conv-1", { owner: owner.userId }));

    expect({
      live: await liveStatus(runId),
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
      await delivered(mail(connectionId, "conv-1", { owner: owner.userId }));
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
    // The second admin can manage approvals without access to the mailbox.
    const event = mail(mailing.connectionId, "conv-1", { owner: owner.userId });
    await delivered(event);
    const before = {
      kept: await keptCount(mailing.connectionId),
      payload:
        (await payloadIn(owner, mailing.connectionId, event.id)) !== undefined,
    };
    const replacing = await approveBinding(
      env,
      admin,
      { type: "workflow", id: mailing.workflow.id },
      {
        alias: "mail",
        target: { kind: "event", permissionId: mailing.grant },
        reviewed: { version: 1 },
      }
    );
    // The owner's consent was theirs to give: the approval that replaces
    // theirs carries none of it.
    const consents = await env.DB.prepare(
      "SELECT id, status, owner_consented_by AS consentedBy FROM binding_approvals WHERE subject_type = 'workflow' AND subject_id = ? ORDER BY status DESC"
    )
      .bind(mailing.workflow.id)
      .all<{ id: string; status: string; consentedBy: string | null }>();
    expect({
      before,
      consents: consents.results,
      listened: await listenedAt(mailing.connectionId),
      kept: await keptCount(mailing.connectionId),
      payload: await payloadIn(owner, mailing.connectionId, event.id),
    }).toStrictEqual({
      before: { kept: 1, payload: true },
      consents: [
        {
          id: mailing.approval,
          status: "revoked",
          consentedBy: owner.userId,
        },
        { id: replacing.id, status: "active", consentedBy: null },
      ],
      listened: [],
      kept: 0,
      payload: undefined,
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
        await delivered(event);
        return event;
      })
    );
    await revokeBinding(
      env,
      owner,
      { type: "workflow", id: approved.workflow.id },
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
    // The act's audit event says what was revoked, and nothing of the
    // owner's mail: not how much of it was kept (A1).
    const audited = await allEvents();
    expect(
      audited
        .filter(
          ({ action, target }) =>
            action === "workflow.binding.revoked" &&
            target?.id === approved.workflow.id
        )
        .map(({ detail }) => detail)
    ).toStrictEqual([{ approval: approved.approval }]);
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
    await delivered(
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
    await delivered(
      mail(mailing.connectionId, "conv-2", { owner: owner.userId })
    );
    const listenedAfterRun = await listenedAt(mailing.connectionId);
    const afterRun = {
      kept: await keptCount(mailing.connectionId),
      listened: listenedAfterRun.length,
      inbox: await inboxOf(laterRun),
    };
    // The owner approves the version live now: its runs wait again.
    await approveBinding(
      env,
      owner,
      { type: "workflow", id: mailing.workflow.id },
      {
        alias: "mail",
        target: { kind: "event", permissionId: mailing.grant },
        reviewed: { version: 2 },
      }
    );
    const approvedRun = await waitingRun(mailing, "conv-3", owner, 2);
    await reachesWait(mailing, approvedRun, "conv-3");
    await delivered(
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
    await delivered(event);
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

/** What approving `target` for a fresh mail workflow of `admin`'s is refused with. */
const approving = async (
  admin: Identity,
  target: (workflowId: string) => unknown,
  contract?: string
): Promise<unknown> => {
  const taking = contract ?? (await mailContract(admin));
  const workflow = await createWorkflowResource(env, admin, `mail-${unique()}`);
  await publishDefinition(
    env,
    admin,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      bindings: { events: { mail: { contract: taking } } },
      steps: [idleStep],
    })
  );
  return await outcomeOf(
    (async () => {
      await approveBinding(
        env,
        admin,
        { type: "workflow", id: workflow.id },
        {
          alias: "mail",
          target: await target(workflow.id),
          reviewed: { version: 1 },
        }
      );
    })()
  );
};

/** The workflow's grant on `connectionId` (its part `resource`, if given), allowing `actions`. */
const grantOn = async (
  admin: Identity,
  workflowId: string,
  connectionId: string,
  actions = [readAction],
  resource?: string
) =>
  await granted(admin, {
    subject: { type: "workflow", workflowId },
    object: {
      type: "connection",
      connectionId,
      ...(resource === undefined ? {} : { resource }),
    },
    actions,
  });

describe("approving a wait on a connection's events", () => {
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
      notReading: "binding.invalid",
      othersGrant: "binding.invalid",
      disconnected: "binding.invalid",
      source: "binding.invalid",
      none: "binding.invalid",
      reading: "fulfilled",
    });
  });

  it("refuses a grant on a part of the connection its events never come from", async () => {
    const admin = await person("admin");
    const shared = await connection();
    const files = `files-${unique()}`;
    await publishCatalogContract(env, admin, {
      key: files,
      kind: "event",
      events: {
        "m365.file.created": {
          data: JSON.stringify(v.object({ name: v.string() }).descriptor),
          browser: false,
          ingress: "connector",
        },
      },
    });
    // On `part` of the connection, allowing the read new files carry.
    const onPart = (part: string) => async (id: string) => ({
      kind: "event",
      permissionId: await grantOn(
        admin,
        id,
        shared,
        ["drives.items.children.list"],
        part
      ),
    });

    expect({
      aMailbox: await approving(admin, onPart("inbox"), files),
      aDrive: await approving(admin, onPart("b!drive-1"), files),
    }).toStrictEqual({
      aMailbox: "binding.invalid",
      aDrive: "fulfilled",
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

/** The sources of `connectionId` due now. */
const dueNow = async (connectionId: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
    .bind(connectionId)
    .run();
};

/**
 * A message arriving in `mailbox`'s inbox at Graph, the sources of
 * `connectionId`, its connection, due: those of the file's other
 * connections, which connect can't read, wait their turn.
 */
const sent = async (
  connectionId: string,
  mailbox: string,
  message: unknown
): Promise<void> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  await providers.fetch(graphControlUrl, {
    method: "POST",
    body: JSON.stringify({ mailbox, message }),
  });
  await dueNow(connectionId);
};

/** `message` in `mailbox` (`sent`), and core's clock run once after. */
const arrives = async (
  connectionId: string,
  mailbox: string,
  message: unknown
): Promise<void> => {
  await sent(connectionId, mailbox, message);
  await runMinuteTasks();
};

/** That connect listens on `connectionId` for workflows and primed every such source: each reads from a position. */
const primed = async (connectionId: string): Promise<boolean> => {
  const row = await connectDb()
    .prepare(
      "SELECT COUNT(*) AS sources, COUNT(cursor) AS primed FROM event_sources WHERE connection_id = ? AND consumer = 'workflows'"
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
  await outboxed([mail(mailing.connectionId, "conv-1")]);
  // Each attempt is connect's delivery of it once its wait is over.
  const attempt = async () =>
    await fails(new Set(failing), async (on) => {
      const settled = await deliveredAgain({ on });
      return settled.join(",");
    });
  const first = await attempt();
  const before = await inboxOf(healthy ?? "");
  const again = await attempt();
  return {
    failing: failing.length,
    first,
    before,
    again,
    after: await inboxOf(healthy ?? ""),
  };
};

describe("what one delivery hands, past its bound and its refusals", () => {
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
    const first = await delivered(event);
    const handedFirst = await Promise.all(runs.map(inboxOf));
    const again = await deliveredAgain();
    const handedAgain = await Promise.all(runs.map(inboxOf));

    expect({
      first,
      handedFirst: handedFirst.filter((inbox) => inbox.length === 1).length,
      again,
      handedAgain: handedAgain.map((inbox) => inbox.length),
    }).toStrictEqual({
      first: "triggered",
      handedFirst: waitsPerDelivery,
      again: ["done"],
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
    const first = await delivered(event);
    const handedFirst = await Promise.all(runs.map(inboxOf));
    const again = await deliveredAgain();
    const handedAgain = await Promise.all(runs.map(inboxOf));

    expect({
      first,
      handedFirst: handedFirst.filter((inbox) => inbox.length === 1).length,
      again,
      handedAgain: handedAgain.map((inbox) => inbox.length),
    }).toStrictEqual({
      first: "triggered",
      handedFirst: waitsPerDelivery,
      again: ["done"],
      handedAgain: runs.map(() => 1),
    });
  });

  const behindFailingWas = {
    failing: waitsPerDelivery,
    first: "triggered",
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
    const first = await delivered(event);
    const afterFirst = {
      registered: await registered(refusing),
      inbox: await inboxOf(healthy),
    };
    const again = await deliveredAgain();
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
      next: await delivered(next),
    }).toStrictEqual({
      first: "triggered",
      afterFirst: { registered: 5, inbox: [] },
      again: ["done"],
      registered: 0,
      inbox: ["conv-1"],
      refusedOnce: true,
      next: "done",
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
    await delivered(event);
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
        await approveBinding(
          env,
          owner,
          { type: "workflow", id: staying.workflow.id },
          {
            alias: "mail",
            target: { kind: "event", permissionId: staying.grant },
            reviewed: { version: 1 },
          }
        );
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

/**
 * A published workflow of `admin`'s that takes a mail's subject, as text
 * or, refusing every mail's start for good, as a number, its runs doing
 * `step`.
 */
const triggeredWorkflow = async (
  admin: Identity,
  subject: "string" | "number" = "string",
  step: object = idleStep
): Promise<string> => {
  const workflow = await createWorkflowResource(env, admin, `file-${unique()}`);
  await publishDefinition(
    env,
    admin,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ subject: { kind: subject } }),
      steps: [step],
    })
  );
  return workflow.id;
};

/**
 * A connector trigger of `admin`'s starting `workflowId` with each mail
 * `connectionId` receives, its subject the input, granted to start it and
 * to hear the connection.
 */
const triggerOf = async (
  admin: Identity,
  workflowId: string,
  connectionId: string
): Promise<string> => {
  const trigger = await createTriggerResource(env, admin, {
    kind: "connector",
    workflowId,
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
      workflowId: workflowResourceIdSchema.parse(workflowId),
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

/**
 * A trigger of `admin`'s starting a workflow of theirs on each mail
 * received at `connectionId`, granted to hear it: its ID.
 */
const mailTrigger = async (
  admin: Identity,
  connectionId: string
): Promise<string> => {
  const workflow = await triggeredWorkflow(admin);
  return await triggerOf(admin, workflow, connectionId);
};

/** `count` triggers of one workflow on `connectionId`, in the order they take an event (by ID). */
const triggersOn = async (
  admin: Identity,
  connectionId: string,
  count: number
): Promise<string[]> => {
  const workflow = await triggeredWorkflow(admin);
  const ids: string[] = [];
  for (let at = 0; at < count; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one trigger after another
    ids.push(await triggerOf(admin, workflow, connectionId));
  }
  return ids.toSorted();
};

const hourMs = 60 * 60 * 1000;

/** A step whose run lives until it is stopped, as far as a test goes. */
const lingerStep = { id: "linger", type: "wait", for: "1 hour" };

/** The runs `trigger` started that haven't ended, oldest first. */
const liveOf = async (trigger: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    `SELECT run.id FROM workflow_start_receipts AS receipt
      JOIN workflow_resource_runs AS run ON run.id = receipt.id
      WHERE receipt.invoker_type = 'trigger'
        AND receipt.invoker_id = ?
        AND run.status IN ('starting', 'running', 'paused')
      ORDER BY run.created_at, run.id`
  )
    .bind(trigger)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

/** Stops `runs` of `workflow` for `admin`, one after another. */
const stop = async (
  admin: Identity,
  workflow: string,
  runs: readonly string[]
): Promise<void> => {
  for (const id of runs) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another
    await terminateResourceRun(env, admin, workflow, id);
  }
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
    await arrives(connectionId, mailbox, {
      ...invoiceMail(mailbox, 1, new Date().toISOString()),
      conversationId: "conv-reply",
    });
    await vi.waitFor(async () => {
      if ((await keptCount(connectionId)) === 0) {
        await dueNow(connectionId);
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

  it("puts off an event whose routing failed once its triggers started, so its sync page commits and the source reads on, and hands it from the second queue a minute later", async () => {
    const owner = await signedIn("admin");
    const connectionId = await connectOwn(owner);
    const mailbox = String(owner.person.oid);
    const mailing = await mailWorkflow(owner.acting, connectionId, {
      lingers: false,
      data: JSON.stringify(v.json().descriptor),
    });
    const trigger = await mailTrigger(owner.acting, connectionId);
    await vi.waitFor(async () => {
      await runMinuteTasks();
      await expect(primed(connectionId)).resolves.toBeTruthy();
    }, settles);
    const runId = await runAtWait(mailing, "conv-reply", owner.acting);
    /** Where the connection's sources read from. */
    const cursorOf = async (): Promise<string> => {
      const { results } = await connectDb()
        .prepare(
          "SELECT cursor FROM event_sources WHERE connection_id = ? ORDER BY id"
        )
        .bind(connectionId)
        .all();
      return JSON.stringify(results);
    };
    const before = await cursorOf();
    // Core dies handing the event to the run, once its trigger started.
    const cut = interleaving(
      { pattern: / AS held$/u, bound: mailing.workflow.id },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    await sent(connectionId, mailbox, {
      ...invoiceMail(mailbox, 1, new Date().toISOString()),
      conversationId: "conv-reply",
    });
    await pumpConnectorEvents(cut);
    const first = {
      started: await startedBy(trigger),
      outbox: await outboxOf(connectionId),
      committed: (await cursorOf()) !== before,
      inbox: await inboxOf(runId),
    };
    // The next mail, read by the next minute, once the event's wait to be
    // delivered again is over.
    await sent(connectionId, mailbox, {
      ...invoiceMail(mailbox, 2, new Date().toISOString()),
      conversationId: "conv-other",
    });
    await connectDb().prepare("UPDATE connector_events SET retry_at = 0").run();
    await pumpConnectorEvents(env);

    expect({
      first,
      started: await startedBy(trigger),
      outbox: await outboxOf(connectionId),
      inbox: await inboxOf(runId),
    }).toStrictEqual({
      first: {
        started: 1,
        // Put off: no attempt counted.
        outbox: { held: 1, putOff: 1, attempts: 0 },
        committed: true,
        inbox: [],
      },
      started: 2,
      outbox: { held: 0, putOff: 0, attempts: 0 },
      inbox: ["conv-reply"],
    });
  });
});

/**
 * The most calls to Durable Objects one routed event makes besides its
 * hand-offs (measured: "what a delivery costs"): a personal one's owner's
 * object asked for its keys and given its payload.
 */
const routedCalls = 2;

/**
 * The most calls one hand-off makes (measured: "what a delivery costs"):
 * to its run's object, and a personal one's to its owner's.
 */
const handOffCalls = 2;

/**
 * One minute's delivery (`pumpConnectorEvents`), measured: the D1 queries
 * it made (`countingQueries`, the audit drain apart), the drains its
 * audited writes started (`isOutboxWrite`), and its other subrequests,
 * connect's calls and its calls to Durable Objects.
 */
const pumpMeasured = async (): Promise<{
  queries: number;
  calls: number;
  drains: number;
}> => {
  const { db: counted, queries } = countingQueries();
  const { db, queries: drains } = countingOf(counted, isOutboxWrite);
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
  return { queries: queries(), calls, drains: drains() };
};

/** Count one queue's alarm, reserving even the audit drains still in waitUntil. */
const measuredAlarm = async (
  stub: DurableObjectStub<WorkflowClock>,
  on: Env = env
) => {
  const { db: counted, queries } = countingQueries();
  const { db, queries: drains } = countingOf(counted, isOutboxWrite);
  const actual = countingOf(db);
  await runInDurableObject(stub, async (_, state) => {
    const work = vi.spyOn(state, "waitUntil");
    try {
      await new WorkflowClock(state, { ...on, DB: actual.db }).alarm();
      await Promise.all(work.mock.calls.flat());
    } finally {
      work.mockRestore();
    }
  });
  const [task] = await stub.tasks();
  expect(task).toMatchObject({ outcome: "ok", runningSince: null });
  const next = await runInDurableObject(
    stub,
    async (_, state) => await state.storage.getAlarm()
  );
  if (task === undefined || next === null) {
    throw new Error("The clock left work unarmed");
  }
  return {
    dueAt: task.dueAt,
    next,
    calls: actual.queries(),
    reserved: queries() + drains() * drainQueries,
  };
};

const schedulesFor = async (
  admin: Identity,
  workflowId: string,
  count: number
) =>
  await Promise.all(
    Array.from({ length: count }, async () => {
      const trigger = await createTriggerResource(env, admin, {
        kind: "schedule",
        workflowId,
        config: {
          schedule: { cron: "0 0 * * *", timeZone: "UTC" },
          input: { subject: "Daily" },
          missedOccurrences: "coalesce",
        },
      });
      await granted(admin, {
        subject: {
          type: "trigger",
          triggerId: triggerIdSchema.parse(trigger.id),
        },
        object: {
          type: "workflow",
          workflowId: workflowResourceIdSchema.parse(workflowId),
        },
        actions: ["start"],
      });
      return trigger.id;
    })
  );

const dueSchedules = async () => {
  const admin = await person("admin");
  return await schedulesFor(admin, await triggeredWorkflow(admin), 10);
};

const dueAt = async (ids: string[], at: number) => {
  await env.DB.prepare(
    "UPDATE trigger_schedules SET next_at = ? WHERE trigger_id IN (SELECT value FROM json_each(?))"
  )
    .bind(at, JSON.stringify(ids))
    .run();
};

describe("the workflow clock", () => {
  it("reserves a full start after cheap schedules and finishes the deferred starts once", async () => {
    const admin = await person("admin");
    const contract = await mailContract(admin);
    const workflow = await createWorkflowResource(
      env,
      admin,
      `bound-${unique()}`
    );
    const aliases = Array.from(
      { length: formatLimits.bindings },
      (_, index) => `mail${index}`
    );
    await publishDefinition(
      env,
      admin,
      workflow.id,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: objectSchema({ subject: { kind: "string" } }),
        bindings: {
          events: Object.fromEntries(
            aliases.map((alias) => [alias, { contract }])
          ),
        },
        steps: [idleStep],
      })
    );
    const permissionId = await granted(admin, {
      subject: { type: "workflow", workflowId: workflow.id },
      object: { type: "connection", connectionId: await connection() },
      actions: [readAction],
    });
    for (const alias of aliases) {
      // oxlint-disable-next-line no-await-in-loop -- approve each alias on the same workflow
      await approveBinding(
        env,
        admin,
        { type: "workflow", id: workflow.id },
        {
          alias,
          target: { kind: "event", permissionId },
          reviewed: { version: 1 },
        }
      );
    }
    const groups = await Promise.all(Array.from({ length: 3 }, dueSchedules));
    const cheap = groups.flat();
    const expensive = await schedulesFor(admin, workflow.id, 4);
    const now = Date.now();
    await dueAt(cheap, now - 1000);
    await dueAt(expensive, now);
    const first = countedWork(env);
    const next = await startDueScheduleTriggers(first.counted, new Date(now));
    expect(next).toStrictEqual(new Date(now + 5000));
    const firstStarts = await Promise.all(
      [...cheap, ...expensive].map(startedBy)
    );
    expect(firstStarts.reduce((sum, runs) => sum + runs, 0)).toBeGreaterThan(
      cheap.length
    );
    const second = countedWork(env);
    await expect(
      startDueScheduleTriggers(second.counted, next)
    ).resolves.toBeUndefined();
    expect(Math.max(first.spent(), second.spent())).toBeLessThanOrEqual(1000);
    const all = [...cheap, ...expensive];
    await expect(Promise.all(all.map(startedBy))).resolves.toStrictEqual(
      all.map(() => 1)
    );
  });

  it("backs off a page of broken schedules and still reaches a healthy row behind another failure", async () => {
    const admin = await person("admin");
    const ids = await schedulesFor(admin, await triggeredWorkflow(admin), 52);
    const broken = ids.slice(0, 51);
    const healthy = ids.slice(51);
    await env.DB.prepare(
      "UPDATE trigger_resources SET schedule_input = NULL WHERE id IN (SELECT value FROM json_each(?))"
    )
      .bind(JSON.stringify(broken))
      .run();
    const now = Date.now();
    await dueAt(broken, now - 1000);
    await dueAt(healthy, now);
    await expect(
      startDueScheduleTriggers(env, new Date(now))
    ).resolves.toBeUndefined();
    await expect(Promise.all(healthy.map(startedBy))).resolves.toStrictEqual([
      0,
    ]);
    await startDueScheduleTriggers(env, new Date(now + 30_000));
    await dueAt(broken, now + 86_400_000);
    await expect(Promise.all(healthy.map(startedBy))).resolves.toStrictEqual([
      1,
    ]);
  });

  it("drains overlapping schedules, wakes, starts and connector events within each alarm's D1 allowance", async () => {
    const groups = await Promise.all(Array.from({ length: 5 }, dueSchedules));
    const schedules = groups.flat();
    const admin = await person("admin");
    const connectionId = await connection();
    const trigger = await mailTrigger(admin, connectionId);
    await outboxed([mail(connectionId, "conv-clock")]);
    const workflowId = await triggeredWorkflow(admin);
    const { runId } = await whileEngineRefuses(
      () => true,
      async () =>
        await startWorkflow(
          env,
          { type: "person", person: admin },
          workflowId,
          { expected: 1, args: { subject: "Repair" }, key: unique() }
        )
    );
    const minuteMs = 60_000;
    const at = (Math.floor(Date.now() / minuteMs) + 3) * minuteMs + 1000;
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE trigger_schedules SET next_at = ? WHERE trigger_id IN (SELECT value FROM json_each(?))"
      ).bind(at - minuteMs, JSON.stringify(schedules)),
      env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 50)
        INSERT INTO workflow_run_wakes (id, resource_run_id, type, created_at, retry_at)
        SELECT 'wake-' || i, ?, 'decision', ?, ? FROM n`).bind(
        runId,
        at - minuteMs,
        at
      ),
    ]);
    const parent = inJurisdiction(env, env.CLOCK).idFromName(unique());
    const queues = workflowClocks(env, parent);
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    const alarms = [];
    try {
      await Promise.all(
        queues.map(async ({ name, stub }) => {
          await stub.ensureQueue(name);
        })
      );
      const due = new Map(queues.map(({ stub }) => [stub, at]));
      for (let turn = 0; turn < 10; turn += 1) {
        const now = Math.min(...due.values());
        if (now >= at + minuteMs - 1000) {
          break;
        }
        vi.setSystemTime(now);
        const ready = queues.filter(({ stub }) => due.get(stub) === now);
        // oxlint-disable-next-line no-await-in-loop -- follow each queue's durable alarm
        const batch = await Promise.all(
          ready.map(async ({ name, stub }) => {
            const alarm = await measuredAlarm(stub);
            due.set(stub, alarm.next);
            return { name, ...alarm };
          })
        );
        alarms.push(...batch);
      }
    } finally {
      vi.useRealTimers();
      await Promise.all(
        queues.map(async ({ stub }) => {
          await runInDurableObject(stub, async (_, state) => {
            await state.storage.deleteAlarm();
          });
        })
      );
    }
    expect(
      alarms.filter(({ name }) => name === "workflows.schedule_triggers").length
    ).toBeGreaterThan(1);
    const triggers = [...schedules, trigger];
    const starts = await Promise.all(triggers.map(startedBy));
    expect(starts).toStrictEqual(triggers.map(() => 1));
    await expect(
      env.DB.prepare(
        "SELECT count(*) FROM workflow_run_wakes WHERE resource_run_id = ?"
      )
        .bind(runId)
        .first("count(*)")
    ).resolves.toBe(0);
    await expect(
      env.DB.prepare(
        "SELECT start_attempts FROM workflow_resource_runs WHERE id = ?"
      )
        .bind(runId)
        .first("start_attempts")
    ).resolves.toBe(1);
    expect(
      alarms.every(
        ({ calls, reserved }) => calls <= reserved && reserved <= 900
      )
    ).toBeTruthy();
  });
});

describe("a minute's delivery", () => {
  const idp = mockIdp();

  it("drops an event read before an admin turned its connector off, and never delivers it once it is on again", async () => {
    const admin = await person("admin");
    const { api } = await signedInApi(idp, "admin");
    const connectionId = await connection();
    const trigger = await mailTrigger(admin, connectionId);
    const [id = ""] = await outboxed([mail(connectionId, "conv-1")]);
    await api.connections.setOffered("native", "microsoft", false);
    const off = await minute();
    await api.connections.setOffered("native", "microsoft", true);
    const on = await minute();

    expect({
      off: off.get(id),
      on: on.get(id),
      started: await startedBy(trigger),
      next: await delivered(mail(connectionId, "conv-2")),
      startedNext: await startedBy(trigger),
    }).toStrictEqual({
      off: "done",
      on: undefined,
      started: 0,
      next: "done",
      startedNext: 1,
    });
  });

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
    const waiting: string[] = [];
    for (let at = 0; at < 3; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      const runId = await waitingRun(busy, "conv-0");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await reachesWait(busy, runId, "conv-0");
      waiting.push(runId);
    }
    const events = (length: number) =>
      Array.from({ length }, (_, at) =>
        mail(busy.connectionId, at % 10 === 0 ? "conv-0" : `conv-${at}`)
      );
    await outboxed(events(eventsPerMinute), { triggeredAt: Date.now() });
    await outboxed(events(eventsPerMinute), { retryAt: eventsPerMinute });
    const most = await pumpMeasured();
    // What the minute routed, and handed to a waiting run: what its other
    // calls pay for.
    const left = await outboxOf(busy.connectionId);
    const routedEvents = 2 * eventsPerMinute - left.held;
    const inboxes = await Promise.all(waiting.map(inboxOf));
    const handed = inboxes.filter((inbox) => inbox.length > 0).length;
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
      routedEvents,
      handed,
    });

    expect({
      queries: most.queries - triggersOnly.queries <= routingMost,
      // Its other subrequests, connect's three calls the same: the calls
      // of what it routed and handed, each at its most.
      calls:
        most.calls - triggersOnly.calls <=
        routedEvents * routedCalls + handed * handOffCalls,
      handed,
    }).toStrictEqual({ queries: true, calls: true, handed: 3 });
  });

  it("starts triggers only while the minute's share of D1 queries lasts, whatever the number of events and triggers, oldest first, and the rest in the minutes after, each once, counting no attempt", async () => {
    const admin = await person("admin");
    // What one start costs a minute, with the minute's own few queries.
    const alone = await connection();
    await mailTrigger(admin, alone);
    await outboxed([mail(alone, "conv-alone")]);
    const one = await pumpMeasured();
    // More starts than a minute's share holds: three triggers on each of
    // a backlog of events, numbered oldest first.
    const busy = await connection();
    const triggers: string[] = [];
    for (let at = 0; at < 3; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one trigger after another
      triggers.push(await mailTrigger(admin, busy));
    }
    const events = 20;
    await outboxed(
      Array.from({ length: events }, (_, at) =>
        mail(busy, `conv-${at}`, {
          payload: { conversationId: `conv-${at}`, subject: String(at) },
        })
      )
    );
    /** Each event's runs started, by its number. */
    const startedPerEvent = async (): Promise<number[]> => {
      const { results } = await env.DB.prepare(
        "SELECT input FROM workflow_start_receipts WHERE invoker_type = 'trigger' AND invoker_id IN (SELECT value FROM json_each(?))"
      )
        .bind(JSON.stringify(triggers))
        .all<{ input: string }>();
      const runs = Array.from({ length: events }, () => 0);
      for (const { input } of results) {
        const { subject } = z
          .object({ subject: z.string() })
          .parse(JSON.parse(input));
        runs[Number(subject)] = (runs[Number(subject)] ?? 0) + 1;
      }
      return runs;
    };
    const minutes: { queries: number; drains: number }[] = [];
    let first:
      | { runs: number[]; outbox: Awaited<ReturnType<typeof outboxOf>> }
      | undefined;
    let { held } = await outboxOf(busy);
    while (held > 0 && minutes.length < 10) {
      // oxlint-disable-next-line no-await-in-loop -- one minute after another
      const { queries, drains } = await pumpMeasured();
      minutes.push({ queries, drains });
      // oxlint-disable-next-line no-await-in-loop -- as above
      const runs = await startedPerEvent();
      // oxlint-disable-next-line no-await-in-loop -- as above
      const outbox = await outboxOf(busy);
      first ??= { runs, outbox };
      ({ held } = outbox);
    }
    // A minute's most: its share, then one more start (the minute's own
    // few queries with it), each drain started charged at its most.
    const minuteMost = startQueries + one.queries + one.drains * drainQueries;
    const firstRuns = first?.runs ?? [];
    // Oldest first: every event before the last one reached started all
    // its triggers, none after it any.
    const reached = firstRuns.findLastIndex((runs) => runs > 0);

    expect({
      // Fewer than all in the first minute, the rest later.
      split: firstRuns.reduce((sum, each) => sum + each, 0) < 3 * events,
      oldestFirst: firstRuns.every((runs, at) => {
        if (at === reached) {
          return runs > 0;
        }
        return runs === (at < reached ? 3 : 0);
      }),
      // What it didn't reach waits where it was, no attempt counted.
      firstAttempts: first?.outbox.attempts,
      withinShare: minutes.every(
        ({ queries, drains }) => queries + drains * drainQueries <= minuteMost
      ),
      left: await outboxOf(busy),
      // Each trigger started each event's run once.
      runs: await startedPerEvent(),
      perTrigger: await Promise.all(triggers.map(startedBy)),
    }).toStrictEqual({
      split: true,
      oldestFirst: true,
      firstAttempts: 0,
      withinShare: true,
      left: { held: 0, putOff: 0, attempts: 0 },
      runs: Array.from({ length: events }, () => 3),
      perTrigger: [events, events, events],
    });
  });

  it("takes a burst up again within seconds, connect told who listens once a minute only, until no event is left that the share for starts didn't reach", async () => {
    const admin = await person("admin");
    const busy = await connection();
    const workflows = [
      await triggeredWorkflow(admin),
      await triggeredWorkflow(admin),
    ] as const;
    const triggers = [
      await triggerOf(admin, workflows[0], busy),
      await triggerOf(admin, workflows[1], busy),
    ] as const;
    const events = 15;
    await outboxed(
      Array.from({ length: events }, (_, at) =>
        mail(busy, `conv-${at}`, {
          payload: { conversationId: `conv-${at}`, subject: String(at) },
        })
      )
    );
    let syncs = 0;
    const counted = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, name): unknown => {
          syncs += name === "syncEventSources" ? 1 : 0;
          const value: unknown = Reflect.get(target, name);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      }),
    };
    const parent = inJurisdiction(env, env.CLOCK).idFromName(unique());
    const queue = workflowClocks(env, parent).find(
      ({ name }) => name === "workflows.connector_events"
    );
    if (queue === undefined) {
      throw new Error("Missing connector events clock");
    }
    const minuteMs = 60_000;
    const slot = (Math.floor(Date.now() / minuteMs) + 3) * minuteMs;
    const nextMinute = slot + minuteMs;
    const runs: {
      left: boolean;
      againMs: number | undefined;
      syncs: number;
    }[] = [];
    vi.useFakeTimers({ toFake: ["Date"], now: slot + 1000 });
    try {
      await queue.stub.ensureQueue(queue.name);
      let now = slot + 1000;
      let { held } = await outboxOf(busy);
      while (held > 0 && runs.length < 10) {
        vi.setSystemTime(now);
        syncs = 0;
        // oxlint-disable-next-line no-await-in-loop -- follow the clock's durable alarm
        const alarm = await measuredAlarm(queue.stub, counted);
        // oxlint-disable-next-line no-await-in-loop -- as above
        ({ held } = await outboxOf(busy));
        // Its runs end before the next, so there is room for more.
        // oxlint-disable-next-line no-await-in-loop -- as above
        await stop(admin, workflows[0], await liveOf(triggers[0]));
        // oxlint-disable-next-line no-await-in-loop -- as above
        await stop(admin, workflows[1], await liveOf(triggers[1]));
        runs.push({
          left: held > 0,
          // `dueAt` is the task's exact requested time; `alarm.next` adds the clock's 1 s slot offset.
          againMs: alarm.dueAt === nextMinute ? undefined : alarm.dueAt - now,
          syncs,
        });
        now = alarm.next;
      }
    } finally {
      vi.useRealTimers();
      await runInDurableObject(queue.stub, async (_, state) => {
        await state.storage.deleteAlarm();
      });
    }
    const { results } = await env.DB.prepare(
      "SELECT input FROM workflow_start_receipts WHERE invoker_type = 'trigger' AND invoker_id IN (SELECT value FROM json_each(?))"
    )
      .bind(JSON.stringify(triggers))
      .all<{ input: string }>();
    const perEvent = Array.from({ length: events }, () => 0);
    for (const { input } of results) {
      const { subject } = z
        .object({ subject: z.string() })
        .parse(JSON.parse(input));
      perEvent[Number(subject)] = (perEvent[Number(subject)] ?? 0) + 1;
    }

    expect({
      several: runs.length > 1,
      runs,
      left: await outboxOf(busy),
      perEvent,
      started: await Promise.all(triggers.map(startedBy)),
    }).toStrictEqual({
      several: true,
      runs: runs.map(({ left }, place) => ({
        left,
        againMs: left ? 5000 : undefined,
        syncs: place === 0 ? 1 : 0,
      })),
      left: { held: 0, putOff: 0, attempts: 0 },
      perEvent: Array.from({ length: events }, () => triggers.length),
      started: [events, events],
    });
  });

  it("starts in a run asked for sooner only what leaves the minute's own run room for its starts, waiting for more", async () => {
    const admin = await person("admin");
    const busy = await connection();
    const workflow = await triggeredWorkflow(admin, "string", lingerStep);
    const trigger = await triggerOf(admin, workflow, busy);
    await outboxed(
      Array.from({ length: 30 }, (_, at) => mail(busy, `conv-${at}`))
    );
    const minuteMs = 60_000;
    const slot = (Math.floor(Date.now() / minuteMs) + 3) * minuteMs;
    const at = new Date(slot + 1000);
    const soon = new Date(at.getTime() + 5000);
    const mostLive = maxLiveRunsPerPrincipal - startsPerMinute;
    vi.useFakeTimers({ toFake: ["Date"], now: slot + 1000 });
    try {
      await pumpConnectorEvents(env, at);
      const first = await liveOf(trigger);
      const full = await pumpConnectorEvents(env, at, true);
      const whileFull = await liveOf(trigger);
      // One that would begin in the minute's last seconds isn't asked for.
      vi.setSystemTime(slot + 40_000);
      const late = await pumpConnectorEvents(
        env,
        new Date(slot + 40_000),
        true
      );
      // Nor after a slow run finishing at second 45, a late start in the
      // last five seconds, or a run finishing across the minute boundary.
      vi.setSystemTime(slot + 45_000);
      const slow = await pumpConnectorEvents(env, at, true);
      vi.setSystemTime(slot + 56_000);
      const lastFive = await pumpConnectorEvents(
        env,
        new Date(slot + 56_000),
        true
      );
      vi.setSystemTime(slot + minuteMs + 1000);
      const crossed = await pumpConnectorEvents(env, at, true);
      // One fewer than a sooner run may fill up to goes on.
      vi.setSystemTime(slot + 1000);
      await stop(admin, workflow, first.slice(mostLive - 1));
      const again = await pumpConnectorEvents(env, at, true);
      const sooner = await liveOf(trigger);
      await pumpConnectorEvents(env, at);
      const next = await liveOf(trigger);
      const { attempts } = await outboxOf(busy);

      expect({
        first: first.length > mostLive && first.length <= startsPerMinute,
        full,
        whileFull: whileFull.length - first.length,
        late,
        slow,
        lastFive,
        crossed,
        again,
        sooner: sooner.length,
        next: next.length - sooner.length,
        // No event was held back, by either.
        attempts,
      }).toStrictEqual({
        first: true,
        full: soon,
        whileFull: 0,
        late: undefined,
        slow: undefined,
        lastFive: undefined,
        crossed: undefined,
        again: soon,
        sooner: mostLive,
        next: first.length,
        attempts: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves an event a run asked for sooner couldn't start to the minute's own run, which alone holds it back", async () => {
    const admin = await person("admin");
    const limited = await connection();
    await atHourlyLimit(await mailTrigger(admin, limited));
    await outboxed([mail(limited, "conv-1")]);
    const again = await pumpConnectorEvents(env, new Date(), true);
    const sooner = await outboxOf(limited);
    await pumpConnectorEvents(env);

    expect({
      again,
      sooner,
      minute: await outboxOf(limited),
    }).toStrictEqual({
      again: undefined,
      sooner: { held: 1, putOff: 0, attempts: 0 },
      minute: { held: 1, putOff: 0, attempts: 1 },
    });
  });

  it("waits for the minute with the rest of a burst once it put an event off, so a day holds no more of those than a take each minute", async () => {
    const admin = await person("admin");
    const busy = await mailWorkflow(admin, await connection());
    await mailTrigger(admin, busy.connectionId);
    await mailTrigger(admin, busy.connectionId);
    // On a connection of their own, with no trigger: only routed, more of
    // them than the share for routing holds.
    const waited = await mailWorkflow(admin, await connection());
    await outboxed(
      Array.from({ length: 40 }, (_, at) =>
        mail(waited.connectionId, `conv-${at}`)
      )
    );
    await outboxed(
      Array.from({ length: 15 }, (_, at) =>
        mail(busy.connectionId, `conv-${at}`)
      ),
      { retryAt: 1 }
    );
    const again = await pumpConnectorEvents(env);
    const { putOff } = await outboxOf(waited.connectionId);
    const rest = await outboxOf(busy.connectionId);

    expect({
      putOff: putOff > 0,
      left: rest.held - rest.putOff > 0,
      again,
    }).toStrictEqual({ putOff: true, left: true, again: undefined });
  });

  it("charges a minute's starts the drains their audited writes start, however many each start makes", async () => {
    const admin = await person("admin");
    // What one start refused for good costs a minute, its audited writes
    // and their drains with it.
    const alone = await connection();
    await triggerOf(admin, await triggeredWorkflow(admin, "number"), alone);
    await outboxed([mail(alone, "conv-alone")]);
    const one = await pumpMeasured();
    // More such starts than a minute's share holds.
    const busy = await connection();
    await triggerOf(admin, await triggeredWorkflow(admin, "number"), busy);
    await outboxed(
      Array.from({ length: 40 }, (_, at) => mail(busy, `conv-${at}`))
    );
    const most = await pumpMeasured();
    const { held } = await outboxOf(busy);
    console.info("a minute of refused starts", { one, most });

    expect({
      cutOff: held > 0,
      withinShare:
        most.queries + most.drains * drainQueries <=
        startQueries + one.queries + one.drains * drainQueries,
    }).toStrictEqual({ cutOff: true, withinShare: true });
  });

  it("leaves an event the share ran out in as connect handed it, though a trigger of it was held back, and routes it to its waiting run only once every trigger had its turn", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
    // More triggers than a minute's share starts, the first to take its
    // turn at its hourly limit.
    const [limited = "", ...others] = await triggersOn(
      admin,
      mailing.connectionId,
      20
    );
    await atHourlyLimit(limited);
    await outboxed([mail(mailing.connectionId, "conv-1")]);
    await pumpConnectorEvents(env);
    const firstRuns = await Promise.all(others.map(startedBy));
    const first = {
      outbox: await outboxOf(mailing.connectionId),
      inbox: await inboxOf(runId),
    };
    await pumpConnectorEvents(env);

    expect({
      cutOff: firstRuns.includes(1) && firstRuns.includes(0),
      // Neither routed nor settled, no attempt counted.
      first,
      runs: await Promise.all(others.map(startedBy)),
      limited: await startedBy(limited),
      // Every trigger had its turn: routed, and delivered again for the
      // one held back, its attempt counted now.
      outbox: await outboxOf(mailing.connectionId),
      inbox: await inboxOf(runId),
    }).toStrictEqual({
      cutOff: true,
      first: { outbox: { held: 1, putOff: 0, attempts: 0 }, inbox: [] },
      runs: others.map(() => 1),
      limited: 0,
      outbox: { held: 1, putOff: 0, attempts: 1 },
      inbox: ["conv-1"],
    });
  });

  it("counts an attempt for an event whose triggers, every one held back at its hourly limit, spent the minute's share alone, and starts the next event's the minute after", async () => {
    const admin = await person("admin");
    // More triggers than a minute's share tries, each held back for two
    // queries, all at their hourly limit: of two people, each keeping
    // fewer live triggers than a person may.
    const limited = await connection();
    const half = startQueries / 4 + 1;
    const held = [
      ...(await triggersOn(admin, limited, half)),
      ...(await triggersOn(await person("admin"), limited, half)),
    ];
    await Promise.all(held.map(atHourlyLimit));
    const quiet = await connection();
    const next = await mailTrigger(admin, quiet);
    await outboxed([mail(limited, "conv-held")]);
    await outboxed([mail(quiet, "conv-next")], { retryAt: 1 });
    const again = await pumpConnectorEvents(env);
    const first = {
      limited: await outboxOf(limited),
      quiet: await outboxOf(quiet),
      next: await startedBy(next),
      again,
    };
    await pumpConnectorEvents(env);

    expect({ ...first, later: await startedBy(next) }).toStrictEqual({
      // Delivered again, so connect gives up on it in time rather than
      // hold every minute's share.
      limited: { held: 1, putOff: 0, attempts: 1 },
      quiet: { held: 1, putOff: 0, attempts: 0 },
      next: 0,
      // No start got anywhere, so nothing is taken up before the minute.
      again: undefined,
      later: 1,
    });
  });

  it("starts an event's other triggers when one's start throws before its turn, and delivers it again", async () => {
    const admin = await person("admin");
    const mailbox = await connection();
    const [broken = "", sound = ""] = await triggersOn(admin, mailbox, 2);
    await env.DB.prepare(
      "UPDATE trigger_resources SET input_mapping = '{' WHERE id = ?"
    )
      .bind(broken)
      .run();
    await outboxed([mail(mailbox, "conv-1")]);
    await pumpConnectorEvents(env);

    expect({
      broken: await startedBy(broken),
      sound: await startedBy(sound),
      outbox: await outboxOf(mailbox),
    }).toStrictEqual({
      broken: 0,
      sound: 1,
      outbox: { held: 1, putOff: 0, attempts: 1 },
    });
  });

  it("takes no place in a new hour for an event delivered again that its triggers started, refused for good, or held back past its day", async () => {
    const admin = await person("admin");
    const mailbox = await connection();
    const startedOne = await mailTrigger(admin, mailbox);
    const refused = await triggerOf(
      admin,
      await triggeredWorkflow(admin, "number"),
      mailbox
    );
    const held = await mailTrigger(admin, mailbox);
    await atHourlyLimit(held);
    const event = mail(mailbox, "conv-1");
    await outboxed([event]);
    await pumpConnectorEvents(env);
    // A day and an hour on: every place taken has left the hour, the
    // hold is past its day.
    const ids = JSON.stringify([startedOne, refused, held]);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE trigger_hour_slots SET taken_at = taken_at - ? WHERE trigger_id IN (SELECT value FROM json_each(?))"
      ).bind(maxHeldMs + hourMs, ids),
      env.DB.prepare(
        "UPDATE connector_trigger_holds SET held_since = held_since - ? WHERE trigger_id = ?"
      ).bind(maxHeldMs, held),
    ]);
    await outboxed([event]);
    await pumpConnectorEvents(env);
    const places = await env.DB.prepare(
      "SELECT COUNT(*) AS taken FROM trigger_hour_slots WHERE trigger_id IN (SELECT value FROM json_each(?)) AND taken_at > ?"
    )
      .bind(ids, Date.now() - hourMs)
      .first<{ taken: number }>();
    const settled = await env.DB.prepare(
      "SELECT trigger_id AS id, settled FROM connector_trigger_holds WHERE trigger_id IN (SELECT value FROM json_each(?))"
    )
      .bind(ids)
      .all<{ id: string; settled: string | null }>();

    expect({
      places: places?.taken,
      runs: await Promise.all([startedOne, refused, held].map(startedBy)),
      settled: Object.fromEntries(
        settled.results.map(({ id, settled: as }) => [id, as])
      ),
    }).toStrictEqual({
      places: 0,
      runs: [1, 0, 0],
      settled: { [refused]: "refused", [held]: "dropped" },
    });
  });

  it("drops an event put off past its day, never routing it, and audits it once with how many", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
    const now = Date.now();
    const old = now - connectorEventDayMs - 60_000;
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

/** The minute that delivers `event`, measured. */
const routing = async (event: ConnectorEvent) => {
  await outboxed([event]);
  return await pumpMeasured();
};

describe("what a delivery costs", () => {
  // Each part of a routing, as event-waits.ts bounds it to fit the
  // minute's share (`waitsPerDelivery`), measured through the real path,
  // a minute of core's clock over connect's outbox, with a counting D1
  // and counting calls (`pumpMeasured`), each beside the minute that
  // routes the same shape with less: at its most, an event no wait may
  // take, one routed (kept, its origin full, a personal one's), each
  // hand-off (handed, refused at admission, an event not kept handed),
  // and a run's own mail's stamp. The audit drains a write starts are
  // counted apart (`drainQueries`).
  it("charges each part of a delivery what it makes of D1 and calls at its most", async () => {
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
    const threes: string[] = [];
    for (let each = 0; each < 3; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      threes.push(await at(shared, "conv-3"));
    }
    const handedTo = [
      await at(shared, "conv-1"),
      ...threes,
      await at(full, "conv-1"),
      await at(personal, "conv-1", owner),
    ];
    const refusing = await at(shared, "conv-r");
    const ownersMail = (conversation: string) =>
      mail(personal.connectionId, conversation, { owner: owner.userId });

    // An event no wait may take: the minute's use filter leaves it out.
    // Beside it, an event routed and handed to none: what routing adds.
    const unrouted = await routing(mail(unused, "conv-1"));
    const bases = {
      shared: await routing(mail(shared.connectionId, "nobody")),
      full: await routing(mail(full.connectionId, "nobody")),
      personal: await routing(ownersMail("nobody")),
    };
    // Each hand-off's shape, beside the routing of the same shape with
    // none, whose queries and calls it adds to, and how many it hands.
    const handing = [
      {
        base: bases.shared,
        handOffs: 1,
        delivery: await routing(mail(shared.connectionId, "conv-1")),
      },
      {
        base: bases.shared,
        handOffs: 3,
        delivery: await routing(mail(shared.connectionId, "conv-3")),
      },
      {
        base: bases.shared,
        handOffs: 1,
        // Its contract refuses the data: refused as the run's inbox admits it.
        delivery: await routing(
          mail(shared.connectionId, "conv-r", {
            payload: { conversationId: "conv-r", subject: 7, from: null },
          })
        ),
      },
      {
        base: bases.full,
        handOffs: 1,
        delivery: await routing(mail(full.connectionId, "conv-1")),
      },
      {
        base: bases.personal,
        handOffs: 1,
        delivery: await routing(ownersMail("conv-1")),
      },
    ];
    const perHandOff = (part: "queries" | "calls") =>
      Math.max(
        ...handing.map(
          ({ base, handOffs, delivery }) =>
            (delivery[part] - base[part]) / handOffs
        )
      );
    const routedOf = (part: "queries" | "calls") =>
      Math.max(
        ...Object.values(bases).map((base) => base[part] - unrouted[part])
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
    const outboxes = await Promise.all(
      [
        unused,
        shared.connectionId,
        full.connectionId,
        personal.connectionId,
      ].map(outboxOf)
    );
    expect({
      routed: routedOf("queries"),
      handOff: perHandOff("queries"),
      routedCalls: routedOf("calls"),
      handOffCalls: perHandOff("calls"),
      stamp: stamping.queries(),
      handed: await Promise.all(handedTo.map(inboxOf)),
      refused: await inboxOf(refusing),
      outbox: outboxes.map(({ held }) => held),
      // So the most one routing makes fits the minute's share.
      fits:
        stampQueries +
          routedQueries +
          drainQueries +
          waitsPerDelivery * (handOffQueries + drainQueries) <=
        deliveryQueries,
    }).toStrictEqual({
      routed: routedQueries,
      handOff: handOffQueries,
      routedCalls,
      handOffCalls,
      stamp: stampQueries,
      handed: [
        ["conv-1"],
        ["conv-3"],
        ["conv-3"],
        ["conv-3"],
        ["conv-1"],
        ["conv-1"],
      ],
      refused: [],
      outbox: [0, 0, 0, 0],
      fits: true,
    });
  });
});

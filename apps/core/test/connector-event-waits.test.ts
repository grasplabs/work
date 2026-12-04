import { v } from "@grasp-os/runtime/app";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { connectionIdSchema } from "@grasp-os/shared/ids";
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
import {
  approveWorkflowBinding,
  revokeWorkflowBinding,
} from "../src/workflow-bindings.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import {
  deliverConnectorEvent,
  listenersOf,
} from "../src/workflows/connector-events.ts";
import { runEngine } from "../src/workflows/engine.ts";
import { matchHashOf } from "../src/workflows/event-matches.ts";
import {
  enterMatchWait,
  keptPerSource,
  routeSourceEvent,
  sweepEventWaits,
} from "../src/workflows/event-waits.ts";
import { stampedMail } from "../src/workflows/mail-stamps.ts";
import { callingRunOf } from "../src/workflows/resource-authority.ts";
import { allEvents } from "./audit-events.ts";
import { interleaving } from "./d1-interleaving.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { liveStatus, runObject } from "./runs.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";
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
//   owner's runs wait on them, never the admin's who approved it;
// - an admin polling a person's mailbox: a personal connection is
//   listened at and kept only while its owner's run is live, and what
//   was kept goes once the last such run ends;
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
// - a delivery again: the same event once in the run's inbox;
// - a run's own mail: never its answer;
// - an approval that would hear what its grant doesn't allow: refused.
//
// Each run is a real start of a real published workflow, waiting out its
// hour; its wait is entered as the run host enters it when the run
// reaches it (`enterMatchWait`), and what reaches it is read off its
// real inbox.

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

/** An event contract taking `m365.mail.received` from a connection. */
const mailContract = async (admin: Identity): Promise<string> => {
  const contract = `mail-${unique()}`;
  await publishCatalogContract(env, admin, {
    key: contract,
    kind: "event",
    events: {
      [received]: { data: mailData, browser: false, ingress: "connector" },
    },
  });
  return contract;
};

/**
 * A workflow of `admin`'s on input `{ conversation }` whose run waits out
 * its hour, then waits for the mail of its conversation through `mail`,
 * approved on the workflow's own grant to read `connectionId` (its part
 * `resource`, if given; allowing `actions`).
 */
const mailWorkflow = async (
  admin: Identity,
  connectionId: string,
  {
    resource,
    actions = [readAction],
  }: { resource?: string; actions?: string[] } = {}
) => {
  const contract = await mailContract(admin);
  const workflow = await createWorkflowResource(env, admin, `mail-${unique()}`);
  await publishDefinition(
    env,
    admin,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ conversation: { kind: "string" } }),
      permissions: { events: { mail: { contract } } },
      steps: [
        { id: "linger", type: "wait", for: "1 hour" },
        {
          id: "awaitMail",
          type: "waitForEvent",
          events: "mail",
          eventType: received,
          match: {
            field: "/conversationId",
            equals: { $expr: "args.conversation" },
          },
          timeout: "5 minutes",
        },
      ],
    })
  );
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
  return { admin, workflow, connectionId, grant, approval: approval.id };
};

type MailWorkflow = Awaited<ReturnType<typeof mailWorkflow>>;

/** A run of the workflow for `conversation`, by `by`, once it waits out its hour. */
const waitingRun = async (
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
  await vi.waitFor(
    async () => {
      await expect(liveStatus(runId)).resolves.toBe("waiting");
    },
    { timeout: 30_000, interval: 100 }
  );
  return runId;
};

/**
 * Run `runId` reaching its wait for the mail of `conversation` (at
 * `step`), as the run host enters it (`enterMatchWait`).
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
    const mailing = await mailWorkflow(admin, await connection());
    const first = await waitingRun(mailing, "conv-1");
    const other = await waitingRun(mailing, "conv-2");
    const later = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, first, "conv-1");
    await reachesWait(mailing, other, "conv-2");
    const delivered = await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1")
    );
    await reachesWait(mailing, later, "conv-1");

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

  it("wakes only the owner's runs on a personal connection, refusing anyone else's wait, the admin's who approved it too", async () => {
    // The admin grants and approves; the owner and a colleague run it.
    const admin = await person("admin");
    const owner = await person("user");
    const colleague = await person("user");
    const mailing = await mailWorkflow(
      admin,
      await connection({ owner: owner.userId })
    );
    for (const each of [owner, colleague]) {
      // oxlint-disable-next-line no-await-in-loop -- two shares
      await shareWorkflowResource(env, admin, mailing.workflow.id, {
        type: "person",
        id: each.userId,
        role: "user",
      });
    }
    const own = await waitingRun(mailing, "conv-1", owner);
    const admins = await waitingRun(mailing, "conv-1");
    const theirs = await waitingRun(mailing, "conv-1", colleague);
    await reachesWait(mailing, own, "conv-1");
    const refused = await outcomeOf(reachesWait(mailing, theirs, "conv-1"));
    const adminRefused = await outcomeOf(
      reachesWait(mailing, admins, "conv-1")
    );
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    const listening = await listenedAt(mailing.connectionId);

    expect({
      refused,
      adminRefused,
      own: await inboxOf(own),
      theirs: await inboxOf(theirs),
      admins: await inboxOf(admins),
      listened: listening.map(({ owner: listener }) => listener),
    }).toStrictEqual({
      refused: "workflow.event_denied",
      adminRefused: "workflow.event_denied",
      own: ["conv-1"],
      theirs: [],
      admins: [],
      listened: [owner.userId],
    });
  });

  it("hands nothing to a run whose grant is revoked between finding its wait and taking the event, audited, and keeps it", async () => {
    const admin = await person("admin");
    const mailing = await mailWorkflow(admin, await connection());
    const runId = await waitingRun(mailing, "conv-1");
    await reachesWait(mailing, runId, "conv-1");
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
      refused: ["event_denied"],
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

  it("hands the next event it couldn't keep to a wait whose hand-off was cut off past its take, and the cut-off one once delivered again", async () => {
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
      again: ["conv-1", "conv-1"],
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

/** What `owner`'s own object holds of event `eventId` at `connectionId`. */
const payloadIn = async (
  owner: Identity,
  connectionId: string,
  eventId: string
): Promise<string | undefined> =>
  await workspace(env, personalWorkspaceId(owner.userId)).keptEventPayload(
    await sha256Hex(JSON.stringify([connectionId, eventId]))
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

/** Ends run `runId`, as the engine tells core it ended. */
const ended = async (runId: string): Promise<void> => {
  await runEngine(env).terminate(runId);
  await vi.waitFor(
    async () => {
      const row = await env.DB.prepare(
        "SELECT ended_at FROM workflow_resource_runs WHERE id = ?"
      )
        .bind(runId)
        .first<{ ended_at: number | null }>();
      expect(row?.ended_at ?? null).not.toBeNull();
    },
    { timeout: 30_000, interval: 100 }
  );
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
        bound: await sha256Hex(
          JSON.stringify([mailing.connectionId, event.id])
        ),
      },
      async () => {
        await env.CONNECT.disconnect({
          person: await personOf(env, admin),
          connectionId: mailing.connectionId,
        });
        await drainAuditOutboxes(env);
      }
    );
    const routed = await deliverConnectorEvent(late, event);
    const kept = await keptCount(mailing.connectionId);
    await deliverConnectorEvent(env, event);

    expect({
      routed,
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

  it("hands nothing, nor from D1, when core died between keeping it in D1 and in the owner's object, and the next one still", async () => {
    const owner = await person("admin");
    const mailing = await personalMail(owner);
    const runId = await waitingRun(mailing, "conv-1");
    const cut = interleaving(
      { pattern: /^insert into "kept_events"/u, bound: owner.userId },
      async () => {},
      () => {
        throw new Error("core went down");
      }
    );
    const broken = await outcomeOf(
      deliverConnectorEvent(
        cut,
        mail(mailing.connectionId, "conv-1", { owner: owner.userId })
      )
    );
    const kept = await keptCount(mailing.connectionId);
    await reachesWait(mailing, runId, "conv-1");
    const reached = await inboxOf(runId);
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    expect({
      broken,
      kept,
      reached,
      next: await inboxOf(runId),
    }).toStrictEqual({
      broken: "failed",
      kept: 1,
      reached: [],
      next: ["conv-1"],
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
        pattern: /from "kept_events" where "kept_events"\."id" = \?/u,
        bound: await sha256Hex(
          JSON.stringify([mailing.connectionId, event.id])
        ),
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
        .bind(
          guessed,
          await sha256Hex(JSON.stringify([connectionId, event.id]))
        )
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
        pattern: /from "kept_events" where "kept_events"\."id" = \?/u,
        bound: await sha256Hex(
          JSON.stringify([mailing.connectionId, event.id])
        ),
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
});

describe("a personal connection's poll window", () => {
  // A personal connection is listened at, and its events kept, only
  // while a run acting for its owner is live of a workflow whose active
  // approval names it: the run's life, so a reply between its send and
  // its wait is kept for it. Once the last such run ends, listening stops
  // and the quarter-hourly sweep deletes what was kept, which no run may
  // take any more.

  it("is shut while only an admin who isn't its owner has granted and approved it, their own run too", async () => {
    const admin = await person("admin");
    const owner = await person("user");
    const mailing = await mailWorkflow(
      admin,
      await connection({ owner: owner.userId })
    );
    const listening = await listenedAt(mailing.connectionId);
    await waitingRun(mailing, "conv-1");
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );

    expect({
      listening,
      listened: await listenedAt(mailing.connectionId),
      kept: await keptCount(mailing.connectionId),
    }).toStrictEqual({ listening: [], listened: [], kept: 0 });
  });

  it("opens with the owner's run, keeping a reply that comes between its send and its wait and handing it there", async () => {
    const admin = await person("admin");
    const owner = await person("user");
    const mailing = await mailWorkflow(
      admin,
      await connection({ owner: owner.userId })
    );
    await shareWorkflowResource(env, admin, mailing.workflow.id, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    // The run has sent its mail and lingers before its wait.
    const runId = await waitingRun(mailing, "conv-1", owner);
    const listened = await listenedAt(mailing.connectionId);
    await deliverConnectorEvent(
      env,
      mail(mailing.connectionId, "conv-1", { owner: owner.userId })
    );
    const kept = await keptCount(mailing.connectionId);
    await reachesWait(mailing, runId, "conv-1");

    expect({
      listened: listened.map(({ owner: listener }) => listener),
      kept,
      inbox: await inboxOf(runId),
    }).toStrictEqual({
      listened: [owner.userId],
      kept: 1,
      inbox: ["conv-1"],
    });
  });

  it("closes with the owner's last live run: listening stops and the sweep deletes what was kept, from their object too", async () => {
    const owner = await person("admin");
    const mailing = await mailWorkflow(
      owner,
      await connection({ owner: owner.userId })
    );
    const first = await waitingRun(mailing, "conv-1");
    const last = await waitingRun(mailing, "conv-2");
    const event = mail(mailing.connectionId, "conv-3", { owner: owner.userId });
    await deliverConnectorEvent(env, event);
    // One run ends: the other may still take it.
    await ended(first);
    await sweepEventWaits(env);
    const listenedWhileLive = await listenedAt(mailing.connectionId);
    const whileLive = {
      listened: listenedWhileLive.length,
      kept: await keptCount(mailing.connectionId),
    };
    await ended(last);
    const listened = await listenedAt(mailing.connectionId);
    await sweepEventWaits(env);

    expect({
      whileLive,
      listened,
      kept: await keptCount(mailing.connectionId),
      payload: await payloadIn(owner, mailing.connectionId, event.id),
    }).toStrictEqual({
      whileLive: { listened: 1, kept: 1 },
      listened: [],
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

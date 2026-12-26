import { createAuditEvent } from "@grasp-os/shared/audit";
/* oxlint-disable no-template-curly-in-string -- text that looks like an expression is written as ${ … } strings */
import {
  chatIdSchema,
  connectionIdSchema,
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { SourceEventDetail } from "@grasp-os/shared/notifications";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { maxLiveRunsPerPrincipal } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { noticeSources } from "../src/connector-source-notices.ts";
import { teammateObject } from "../src/durable-objects.ts";
import { encodeBrainPin, readableSources } from "../src/history-access.ts";
import {
  listNotifications,
  markNotificationsRead,
} from "../src/notifications.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { createProfile } from "../src/teammate-access.ts";
import { draftsShown, waitingDrafts } from "../src/teammate-lists.ts";
import {
  createTriggerResource,
  deleteTriggerResource,
  listConnectionEvents,
  listWorkflowTriggers,
  setTriggerEnabled,
} from "../src/trigger-resources.ts";
import { deleteWorkflowResource } from "../src/workflow-deletion.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { pauseWorkflow, resumeWorkflow } from "../src/workflow-pause.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { listenersOf } from "../src/workflows/connector-events.ts";
import {
  holdsKeptMs,
  maxHeldMs,
  sweepConnectorTriggerHolds,
  sweptPerStatement,
  triggerListeners,
} from "../src/workflows/connector-triggers.ts";
import { stampedMail } from "../src/workflows/mail-stamps.ts";
import {
  resourceRunFor,
  terminateResourceRun,
} from "../src/workflows/resource-runs.ts";
import { triggeredRunsPerHour } from "../src/workflows/runs.ts";
import { allEvents } from "./audit-events.ts";
import { shareTestConnection } from "./brain-audiences.ts";
import {
  delivered,
  deliveredAgain,
  minute,
  outboxed,
  ownOutbox,
} from "./connector-outbox.ts";
import { interleaving } from "./d1-interleaving.ts";
import { brainAway, keptFromTheBrain } from "./kept-state.ts";
import { answeringProvider } from "./model-provider.ts";
import { configuredLimits } from "./quota-limits.ts";
import { outcome, unique } from "./sign-in.ts";
import { answerFor, setup } from "./teammate-review.ts";
import { connectDb } from "./test-env.ts";
import { mailContract } from "./workflow-calls.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Connector triggers (workflows/connector-triggers.ts), from their threat
// model: an event starts each trigger that takes it once, however often
// it is delivered, and a run cancelled since stays cancelled; only a
// trigger of the event's connection, type and part, granted to hear it,
// takes it; its input is a mapping of JSON Pointers and literals, never
// code; a revoked grant to hear starts nothing, and a refusal for good is
// audited; a connection its creator may not use, and a grant on any
// connection but its own, are refused; connect listens where it does;
// and when connect stops hearing a source, the owners of the triggers
// listening there are told, once, and nobody else.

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

const filingSchema = {
  kind: "object",
  fields: { subject: { kind: "string" }, folder: { kind: "string" } },
};

const filingDefinition = {
  $schema: workflowSchemaUrl,
  args: filingSchema,
  returns: filingSchema,
  result: {
    subject: { $expr: "args.subject" },
    folder: { $expr: "args.folder" },
  },
  steps: [idleStep],
};

/** A workflow of `admin`'s taking `{ subject, folder }` and handing it back. */
const filing = async (admin: Identity) => {
  const workflow = await createWorkflowResource(env, admin, `file-${unique()}`);
  await publishDefinition(
    env,
    admin,
    workflow.id,
    JSON.stringify(filingDefinition)
  );
  return workflow;
};

/**
 * A mail connection in connect's registry (or one to the native connector
 * `provider` names): shared, or `owner`'s own.
 */
const connection = async ({
  owner,
  status = "active",
  account = `watched-${unique()}@acme.test`,
  provider = "microsoft",
}: {
  owner?: string;
  status?: string;
  account?: string;
  provider?: string;
} = {}): Promise<string> => {
  const id = `connection-${unique()}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'native', ?, ?, ?, ?, ?)"
    )
    .bind(
      id,
      provider,
      owner === undefined ? "shared" : "personal",
      owner ?? null,
      status,
      provider === "microsoft" ? "microsoft-365" : provider,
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

/** The account a connection `connection()` made is of. */
const accountOf = async (connectionId: string): Promise<string> => {
  const row = await connectDb()
    .prepare("SELECT account_email AS email FROM connections WHERE id = ?")
    .bind(connectionId)
    .first<{ email: string }>();
  return row?.email ?? "";
};

/**
 * The stamp of mail run `run`
 * sends from `mailbox` to it, through `connectionId`, as its step's call
 * records it (mail-stamps.ts).
 */
const mailFrom = async (
  run: string,
  connectionId: string,
  mailbox: string
): Promise<string> => {
  const { stamp } = await stampedMail(
    env,
    { run, stepKey: `step-${unique()}` },
    {
      connectionId,
      action: "users.sendMail",
      input: {
        mailbox,
        message: {
          toRecipients: [{ emailAddress: { address: mailbox } }],
          subject: "Again",
          body: { content: "Again." },
        },
      },
    }
  );
  if (stamp === undefined) {
    throw new Error("Expected the mail stamped");
  }
  return stamp;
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

const mapping = {
  fields: { subject: "/payload/subject", folder: "/payload/folder" },
  defaults: { folder: "inbox" },
};

/**
 * A connector trigger of `owner`'s on workflow `id`, on mail received at
 * `connectionId` (in `resource`, when given), granted by `admin` to start
 * the workflow and to hear the connection unless told otherwise.
 */
const connectorTrigger = async (
  admin: Identity,
  id: string,
  connectionId: string,
  {
    owner = admin,
    resource,
    hears = true,
  }: { owner?: Identity; resource?: string; hears?: boolean } = {}
) => {
  const trigger = await createTriggerResource(env, owner, {
    kind: "connector",
    workflowId: id,
    config: {
      connection: {
        connectionId,
        ...(resource === undefined ? {} : { resource }),
      },
      event: "m365.mail.received",
      input: mapping,
    },
  });
  const subject = {
    type: "trigger",
    triggerId: triggerIdSchema.parse(trigger.id),
  } as const;
  const start = await granted(admin, {
    subject,
    object: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(id),
    },
    actions: ["start"],
  });
  const hear = hears
    ? await granted(admin, {
        subject,
        object: {
          type: "connection",
          connectionId: connectionIdSchema.parse(connectionId),
          ...(resource === undefined ? {} : { resource }),
        },
        actions: ["users.messages.list"],
      })
    : undefined;
  return { ...trigger, start, hear };
};

/** A mail event at `connectionId`, as connect reports it. */
const mailEvent = (
  connectionId: string,
  changes: {
    id?: string;
    type?: string;
    resource?: string;
    owner?: string;
    payload?: unknown;
    stamp?: string;
  } = {}
) => ({
  id: changes.id ?? crypto.randomUUID(),
  connection: connectionId,
  owner: changes.owner ?? null,
  ...(changes.resource === undefined ? {} : { resource: changes.resource }),
  ...(changes.stamp === undefined ? {} : { stamp: changes.stamp }),
  action: "users.messages.list",
  type: changes.type ?? "m365.mail.received",
  payload: changes.payload ?? { subject: "Invoice INV-7", folder: "archive" },
});

/** The runs trigger `trigger` started, with each one's key. */
const runsOf = async (trigger: string) => {
  const rows = await env.DB.prepare(
    "SELECT run.id, receipt.idempotency_key AS key, receipt.input FROM workflow_resource_runs AS run JOIN workflow_start_receipts AS receipt ON receipt.id = run.id WHERE receipt.invoker_type = 'trigger' AND receipt.invoker_id = ? ORDER BY receipt.created_at"
  )
    .bind(trigger)
    .all<{ id: string; key: string; input: string | null }>();
  return rows.results;
};

/**
 * Fills trigger `id`'s hourly room, but for `left` places: places taken by
 * events of their own this hour (trigger_hour_slots).
 */
const fillHour = async (id: string, left = 0): Promise<void> => {
  await env.DB.batch(
    Array.from({ length: triggeredRunsPerHour - left }, () =>
      env.DB.prepare(
        "INSERT INTO trigger_hour_slots (trigger_id, event_key, taken_at) VALUES (?, ?, ?)"
      ).bind(id, `filler-${unique()}`, Date.now())
    )
  );
};

/** The sources connect stopped hearing that `who` is told of for their triggers, as listed. */
const stopsToldTo = async (who: Identity) => {
  const { notifications } = await listNotifications(env, who);
  return notifications.flatMap((notification) =>
    notification.type === "events_stopped" &&
    notification.readFor === "triggers"
      ? [{ ...notification, id: "", at: "" }]
      : []
  );
};

/** The sources whose records connect began leaving out that `who` is told of, as listed. */
const dropsToldTo = async (who: Identity) => {
  const { notifications } = await listNotifications(env, who);
  return notifications.flatMap((notification) =>
    notification.type === "events_dropped"
      ? [{ ...notification, id: "", at: "" }]
      : []
  );
};

/** In connect's outbox, as the clock drains it into the log. */
const inConnectOutbox = async (
  event: ReturnType<typeof createAuditEvent>
): Promise<void> => {
  await connectDb()
    .prepare(
      "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)"
    )
    .bind(event.id, JSON.stringify(event), Date.now())
    .run();
};

ownOutbox();

describe("connector triggers", { timeout: 120_000 }, () => {
  it("start one run per event with the mapped input, however often it is delivered, and never again once cancelled", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    const event = mailEvent(shared);

    const first = await delivered(event);
    const again = await delivered(event);
    const [started] = await runsOf(trigger.id);
    const run = await vi.waitFor(
      async () => {
        const found = await resourceRunFor(
          env,
          admin,
          workflow.id,
          started?.id
        );
        expect(found.endedAt).not.toBeNull();
        return found;
      },
      { timeout: 30_000, interval: 100 }
    );
    // A second event without a folder: the default fills it. Its run is
    // cancelled, then the event delivered again.
    const second = mailEvent(shared, { payload: { subject: "Order 12" } });
    await delivered(second);
    const [, secondRun] = await runsOf(trigger.id);
    await terminateResourceRun(env, admin, workflow.id, secondRun?.id);
    await delivered(second);
    const runs = await runsOf(trigger.id);
    const cancelled = await resourceRunFor(
      env,
      admin,
      workflow.id,
      secondRun?.id
    );

    expect({
      first,
      again,
      output: run.result,
      keys: runs.map(({ key }) =>
        /^grasp:connector:[\w-]+:[0-9a-f]{64}$/u.test(key)
      ),
      inputs: runs.map(({ input }): unknown => JSON.parse(input ?? "null")),
      cancelled: cancelled.status,
    }).toStrictEqual({
      first: "done",
      again: "done",
      output: { subject: "Invoice INV-7", folder: "archive" },
      keys: [true, true],
      inputs: [
        { subject: "Invoice INV-7", folder: "archive" },
        { subject: "Order 12", folder: "inbox" },
      ],
      cancelled: "cancelled",
    });
  });

  it("reach only triggers of the event's connection, type and part, granted to hear it", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const other = await connection();
    const ofOther = await connectorTrigger(admin, workflow.id, other);
    const mailbox = await connectorTrigger(admin, workflow.id, shared, {
      resource: "mailbox-ben",
    });
    const deaf = await connectorTrigger(admin, workflow.id, shared, {
      hears: false,
    });
    const whole = await connectorTrigger(admin, workflow.id, shared);

    await delivered(mailEvent(shared));
    await delivered(mailEvent(shared, { type: "m365.file.created" }));
    await delivered(mailEvent(shared, { resource: "mailbox-ann" }));
    const counts = await Promise.all(
      [ofOther, mailbox, deaf, whole].map(async ({ id }) => {
        const runs = await runsOf(id);
        return runs.length;
      })
    );

    expect(counts).toStrictEqual([0, 0, 0, 1]);
  });

  it("tell their owners, once, when connect stops hearing where they listen, and why, and nobody else", async () => {
    const admin = await person("admin");
    const other = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    await connectorTrigger(admin, workflow.id, shared, {
      resource: "mailbox-ben",
    });
    const othersWorkflow = await filing(other);
    await connectorTrigger(other, othersWorkflow.id, shared, {
      resource: "mailbox-ann",
    });
    // As connect records it, at its tenth failure in a row (event-polling.ts).
    const stopped = createAuditEvent(
      {
        actor: { type: "system" },
        action: "connection.events.refused",
        target: { type: "connection", id: shared },
        detail: {
          type: "m365.mail.received",
          resource: "mailbox-ben",
          consumer: "workflows",
          status: 403,
          failures: 10,
        },
      },
      "connect"
    );
    // Its reads kept failing, as connect's own tests show it records each
    // cause (google-events.test.ts, declared-events.test.ts,
    // sync-reads.test.ts): the service isn't switched on for Grasp; the
    // company's own settings block it; the source itself fails; the
    // vendor has had a sync wait on every read for over a day; or a cause
    // that says nothing more.
    const failed = (
      cause: Pick<
        SourceEventDetail,
        "serviceOff" | "orgBlocked" | "failsSource" | "rateLimited"
      >,
      status?: number
    ) => {
      const source: SourceEventDetail = {
        type: "m365.mail.received",
        resource: "mailbox-ben",
        consumer: "workflows",
        ...cause,
      };
      return createAuditEvent(
        {
          actor: { type: "system" },
          action: "connection.events.failed",
          target: { type: "connection", id: shared },
          detail: {
            ...source,
            ...(status === undefined ? {} : { status }),
            failures: 10,
          },
        },
        "connect"
      );
    };
    const failures = [
      failed({ serviceOff: true }, 403),
      failed({ orgBlocked: true }, 403),
      failed({ failsSource: true }),
      failed({ rateLimited: true }, 429),
      failed({}, 500),
    ];
    await Promise.all([stopped, ...failures].map(inConnectOutbox));
    await drainAuditOutboxes(env);
    // A drain cut short hands the same events over again.
    await noticeSources(env, [stopped, ...failures]);
    // The same action recorded by anyone but connect tells nobody.
    await noticeSources(env, [
      createAuditEvent(
        {
          actor: { type: "system" },
          action: "connection.events.failed",
          target: { type: "connection", id: shared },
          detail: {
            type: "m365.mail.received",
            resource: "mailbox-ben",
            consumer: "workflows",
          },
        },
        "core"
      ),
    ]);
    // Nor does connect's record that names no consumer.
    await noticeSources(env, [
      createAuditEvent(
        {
          actor: { type: "system" },
          action: "connection.events.refused",
          target: { type: "connection", id: shared },
          detail: {
            type: "m365.mail.received",
            resource: "mailbox-ben",
            status: 403,
            failures: 10,
          },
        },
        "connect"
      ),
    ]);
    // Nor does connect's record of a source the Brain reads at the same
    // place (connect's event-sources.ts `sourceEntry`), a trigger
    // listening there or not: that tells the connection's admins, as the
    // Brain's (brain-sync-health.test.ts).
    await noticeSources(env, [
      createAuditEvent(
        {
          actor: { type: "system" },
          action: "connection.events.refused",
          target: { type: "connection", id: shared },
          detail: {
            type: "m365.mail.received",
            resource: "mailbox-ben",
            consumer: "brain",
            status: 403,
            failures: 10,
          },
        },
        "connect"
      ),
    ]);

    const logged = await allEvents();
    const told = await stopsToldTo(admin);
    const notice = {
      id: "",
      type: "events_stopped",
      readFor: "triggers",
      connection: shared,
      event: "m365.mail.received",
      resource: "mailbox-ben",
      at: "",
      read: false,
    };
    expect({
      inLog: [stopped, ...failures].map(({ id }) =>
        logged.some((event) => event.id === id)
      ),
      owner: told.toSorted((a, b) => a.reason.localeCompare(b.reason)),
      other: await stopsToldTo(other),
    }).toStrictEqual({
      inLog: [true, true, true, true, true, true],
      owner: [
        { ...notice, reason: "failed" },
        { ...notice, reason: "org_blocked" },
        { ...notice, reason: "rate_limited" },
        { ...notice, reason: "refused" },
        { ...notice, reason: "service_off" },
        { ...notice, reason: "source_failed" },
      ],
      other: [],
    });
  });

  it("tell their owners once each time connect begins leaving out records where they listen, however many polls go on leaving them out, even once they read it until a read notice is dropped a month on, and not again while that notice is unread", async () => {
    const admin = await person("admin");
    const other = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    await connectorTrigger(admin, workflow.id, shared, {
      resource: "mailbox-ben",
    });
    const othersWorkflow = await filing(other);
    await connectorTrigger(other, othersWorkflow.id, shared, {
      resource: "mailbox-ann",
    });
    // A poll's one audit event, as connect records it (event-polling.ts
    // `keepRead`): since when the source has been leaving records out.
    const poll = (droppingSince: number, kept = 0, source = "connect") =>
      createAuditEvent(
        {
          actor: { type: "system" },
          action:
            kept > 0 ? "connection.events.read" : "connection.events.dropped",
          target: { type: "connection", id: shared },
          detail: {
            type: "m365.mail.received",
            resource: "mailbox-ben",
            consumer: "workflows",
            ...(kept > 0
              ? { count: kept, dropped: 2 }
              : { reason: "not_declared", count: 2 }),
            droppingSince,
          },
        },
        source === "connect" ? "connect" : "core"
      );
    const [first, second, third] = [
      Date.parse("2026-12-02T09:00:00Z"),
      Date.parse("2026-12-02T10:00:00Z"),
      Date.parse("2026-12-02T11:00:00Z"),
    ];
    const began = poll(first, 1);
    await inConnectOutbox(began);
    await inConnectOutbox(poll(first));
    await drainAuditOutboxes(env);
    // A source whose records fit and don't by turns begins again while it
    // is unread.
    await noticeSources(env, [poll(second)]);
    const unread = await dropsToldTo(admin);
    /** The admin reads what their list shows. */
    const readAll = async () => {
      const { notifications: shown } = await listNotifications(env, admin);
      await markNotificationsRead(
        env,
        admin,
        shown.map(({ id }) => id),
        new Date().toISOString()
      );
    };
    await readAll();
    // Once they read it, a drain cut short hands the same event over
    // again, another poll goes on leaving records out since then, and a
    // beginning is recorded by anyone but connect, none telling them
    // again; the next beginning does.
    await noticeSources(env, [began, poll(first), poll(third, 0, "core")]);
    const afterRepeat = await dropsToldTo(admin);
    await noticeSources(env, [poll(third)]);
    const afterRead = await dropsToldTo(admin);
    // They dismiss the third notice. A replay while it is still kept
    // must not undo their choice.
    const listed = await listNotifications(env, admin);
    const latest = listed.notifications.find(
      (notice) => notice.type === "events_dropped" && !notice.read
    );
    if (latest === undefined) {
      throw new Error("Missing third notice");
    }
    const itemId = `droppedEvents:${latest.id}`;
    const dismissal = env.DB.prepare(
      "INSERT INTO home_item_state (user_id, item_id, status, updated_at) VALUES (?, ?, 'dismissed', ?)"
    ).bind(admin.userId, itemId, Date.now());
    const dismissed = async () =>
      await env.DB.prepare(
        "SELECT status FROM home_item_state WHERE user_id = ? AND item_id = ?"
      )
        .bind(admin.userId, itemId)
        .first<string>("status");
    await dismissal.run();
    await readAll();
    await noticeSources(env, [poll(third)]);
    await expect(dismissed()).resolves.toBe("dismissed");

    // Retention drops both. Even a leftover dismissal cannot hide the
    // fresh announcement, though its source gives it the exact same ID.
    await env.DB.prepare(
      "UPDATE notifications SET read_at = read_at - ? WHERE person_id = ?"
    )
      .bind(31 * 24 * 60 * 60 * 1000, admin.userId)
      .run();
    await readAll();
    await expect(dismissed()).resolves.toBeNull();
    await dismissal.run();
    // Another episode wins the first poll in this batch. The third is
    // suppressed until that notice is read, so its dismissal must stay.
    await noticeSources(env, [poll(second), poll(third)]);
    await expect(dismissed()).resolves.toBe("dismissed");
    await readAll();
    await noticeSources(env, [poll(third)]);
    await noticeSources(env, [poll(third)]);
    const again = await listNotifications(env, admin);
    expect({
      notice: again.notifications.find((notice) => !notice.read)?.id,
      dismissal: await dismissed(),
    }).toStrictEqual({ notice: latest.id, dismissal: null });
    const told = {
      id: "",
      type: "events_dropped",
      connection: shared,
      event: "m365.mail.received",
      description: "New mail arrives in a mailbox",
      resource: "mailbox-ben",
      at: "",
    };

    const reminded = await dropsToldTo(admin);
    expect({
      unread,
      afterRepeat,
      afterRead,
      reminded: reminded.toSorted((a, b) => Number(a.read) - Number(b.read)),
      other: await dropsToldTo(other),
    }).toStrictEqual({
      unread: [{ ...told, read: false }],
      afterRepeat: [{ ...told, read: true }],
      afterRead: [
        { ...told, read: false },
        { ...told, read: true },
      ],
      reminded: [
        { ...told, read: false },
        { ...told, read: true },
      ],
      other: [],
    });
  });

  it("hear a personal connection only for its owner, who alone may make one on it", async () => {
    const admin = await person("admin");
    const ann = await person("builder");
    const workflow = await filing(admin);
    const annsMail = await connection({ owner: ann.userId });
    const annsDeals = await connection({
      owner: ann.userId,
      provider: "sample-deals",
    });
    const gone = await connection({ status: "disconnected" });

    const create = async (connectionId: string, event = "m365.mail.received") =>
      await outcome(
        createTriggerResource(env, admin, {
          kind: "connector",
          workflowId: workflow.id,
          config: {
            connection: { connectionId },
            event,
            input: mapping,
          },
        })
      );

    expect({
      notTheirs: await create(annsMail),
      notTheirDeals: await create(annsDeals, "sample-deals/deal.won"),
      disconnected: await create(gone),
      unknown: await create(`connection-${unique()}`),
    }).toStrictEqual({
      notTheirs: "workflow.resource_invalid",
      notTheirDeals: "workflow.resource_invalid",
      disconnected: "workflow.resource_invalid",
      unknown: "workflow.resource_invalid",
    });
  });

  it("hand a personal mailbox's mail to a Soul only where all who check its drafts may read that mailbox, whoever wrote the workflow", async () => {
    await answeringProvider(() => answerFor("It leaves today."));
    const ann = await person("admin");
    const mallory = await person("builder");
    const mailbox = await connection({ owner: ann.userId });
    const workflow = await createWorkflowResource(
      env,
      mallory,
      `reply-${unique()}`
    );
    await shareWorkflowResource(env, mallory, workflow.id, {
      type: "person",
      id: ann.userId,
      role: "user",
    });
    /** A Soul of `owner`'s, checked by `backupId` too, that the workflow asks from now on. */
    const asksSoulOf = async (owner: Identity, backupId?: string) => {
      const { teammateId } = await createProfile(env, owner, {
        ...setup,
        key: crypto.randomUUID(),
        ...(backupId === undefined ? {} : { backupId }),
      });
      await publishDefinition(
        env,
        mallory,
        workflow.id,
        JSON.stringify({
          ...filingDefinition,
          bindings: { teammates: { ada: { teammate: teammateId } } },
          steps: [
            {
              id: "reply",
              type: "call",
              teammate: "ada",
              action: "draft",
              args: {
                to: "ben@acme.test",
                subject: "Your order",
                task: { $expr: "args.subject" },
              },
            },
          ],
        })
      );
      return teammateId;
    };
    const editors = await asksSoulOf(mallory);
    const trigger = await connectorTrigger(ann, workflow.id, mailbox);
    /** What a mail to Ann's mailbox comes to, and how many drafts Soul `soul` has then. */
    const mailed = async (soul: string) => {
      await delivered(mailEvent(mailbox, { owner: ann.userId }));
      const runs = await runsOf(trigger.id);
      const run = await vi.waitFor(
        async () => {
          const found = await resourceRunFor(
            env,
            ann,
            workflow.id,
            runs.at(-1)?.id
          );
          expect(found.endedAt).not.toBeNull();
          return found;
        },
        { timeout: 30_000, interval: 100 }
      );
      const drafts = await env.DB.prepare(
        "SELECT count(*) AS count FROM teammate_drafts WHERE teammate_id = ?"
      )
        .bind(soul)
        .first("count");
      return [run.error?.code ?? run.status, drafts];
    };

    const editorsRun = await mailed(editors);
    const soul = await asksSoulOf(ann);
    const ownersRun = await mailed(soul);

    expect({
      editors: editorsRun,
      owners: ownersRun,
      withTheEditorAsBackup: await mailed(
        await asksSoulOf(ann, mallory.userId)
      ),
    }).toStrictEqual({
      editors: ["workflow.teammate_may_not_read", 0],
      owners: ["completed", 1],
      withTheEditorAsBackup: ["workflow.teammate_may_not_read", 0],
    });

    // Whoever checks it later is asked the same: that mailbox stays Ann's.
    const desk = teammateObject(env, soul);
    const now = async () => {
      const row = await env.DB.prepare(
        "SELECT generation, draft_id FROM teammates JOIN teammate_drafts ON teammate_id = id WHERE id = ?"
      )
        .bind(soul)
        .first<{ generation: number; draft_id: string }>();
      if (row === null) {
        throw new Error("The Soul has no draft");
      }
      const { generation, draft_id: draftId } = row;
      return { teammateId: soul, generation, draftId };
    };
    const { revision } = await vi.waitFor(async () => {
      const card = await desk.draft(ann.userId, await now());
      expect(card.state).toBe("review");
      return card;
    });
    const { about } = await desk.draftForChat(ann.userId, await now());
    /** What `who` finds of the draft: on the Soul's page, on Home, as they open it, and in a chat that read it before. */
    const found = async (who: Identity) => {
      const { draftId, ...key } = await now();
      const { items } = await desk.threads(who.userId, key);
      const { drafts } = await waitingDrafts(
        env,
        who.userId,
        await draftsShown(env, who.userId)
      );
      const chat = {
        personId: who.userId,
        agentId: chatAgentId,
        workspaceId: personalWorkspaceId(who.userId),
        chatId: chatIdSchema.parse(crypto.randomUUID()),
      };
      const { readable } = await readableSources(env, chat, [
        encodeBrainPin({ kind: "draft", teammateId: soul, draftId, ...about }),
      ]);
      return {
        listed: [items.length, drafts.length],
        opened: await outcome(desk.draft(who.userId, { ...key, draftId })),
        recalled: readable.size,
      };
    };
    /** Gives the Soul to `to`, who puts it back to work. */
    const givenTo = async (to: Identity) => {
      const { draftId: _asked, ...key } = await now();
      const given = await desk.update(ann, { ...key, ownerId: to.userId });
      const { generation } = given;
      await desk.update(to, { ...key, generation, state: "active" });
    };
    const mine = await found(ann);
    await givenTo(mallory);
    const takenOver = {
      ...(await found(mallory)),
      dismissed: await outcome(
        desk.decide(mallory, { ...(await now()), revision }, "dismiss")
      ),
      // Nor is it said that this is no revision of it.
      dismissedAsItNeverWas: await outcome(
        desk.decide(
          mallory,
          { ...(await now()), revision: revision + 1 },
          "dismiss"
        )
      ),
    };
    await givenTo(ann);
    await deleteTriggerResource(env, ann, trigger.id);
    await deleteWorkflowResource(env, mallory, workflow.id);

    expect({
      mine,
      takenOver,
      onceTheWorkflowIsGone: await found(ann),
    }).toStrictEqual({
      mine: { listed: [1, 1], opened: "ok", recalled: 1 },
      takenOver: {
        listed: [0, 0],
        opened: "teammate.not_found",
        recalled: 0,
        dismissed: "teammate.not_found",
        dismissedAsItNeverWas: "teammate.not_found",
      },
      onceTheWorkflowIsGone: { listed: [1, 1], opened: "ok", recalled: 1 },
    });
  });

  it("list a connection's events only to whoever may make a trigger on them, refusing every other as creating one is", async () => {
    const admin = await person("admin");
    const ann = await person("builder");
    const member = await person("user");
    const workflow = await filing(admin);
    const unpublished = await createWorkflowResource(
      env,
      admin,
      `draft-${unique()}`
    );
    const shared = await connection();
    const issues = await connection({ provider: "linear" });
    const annsMail = await connection({ owner: ann.userId });
    const gone = await connection({ status: "disconnected" });
    const unknown = `connection-${unique()}`;

    // What listing `connectionId`'s events and making a trigger on its
    // mail come to, for `by`: the one never offers what the other refuses.
    const both = async (
      by: Identity,
      connectionId: string,
      workflowId = workflow.id
    ) => ({
      list: await outcome(
        listConnectionEvents(env, by, workflowId, connectionId)
      ),
      create: await outcome(
        createTriggerResource(env, by, {
          kind: "connector",
          workflowId,
          config: {
            connection: { connectionId },
            event: "m365.mail.received",
            input: mapping,
          },
        })
      ),
    });
    const refused = {
      notTheirs: await both(admin, annsMail),
      disconnected: await both(admin, gone),
      unknown: await both(admin, unknown),
      notTheWorkflowsBuilder: await both(ann, shared),
      aMember: await both(member, shared),
    };
    // A trigger is made ready before its workflow is published.
    const neverPublished = await both(admin, shared, unpublished.id);
    const listed = await listConnectionEvents(env, admin, workflow.id, shared);
    const made = await Promise.all(
      listed.map(
        async ({ type }) =>
          await outcome(
            createTriggerResource(env, admin, {
              kind: "connector",
              workflowId: workflow.id,
              config: {
                connection: { connectionId: shared },
                event: type,
                input: mapping,
              },
            })
          )
      )
    );

    expect({
      refused,
      neverPublished,
      listed,
      made,
      none: await listConnectionEvents(env, admin, workflow.id, issues),
    }).toStrictEqual({
      refused: {
        notTheirs: {
          list: "workflow.resource_invalid",
          create: "workflow.resource_invalid",
        },
        disconnected: {
          list: "workflow.resource_invalid",
          create: "workflow.resource_invalid",
        },
        unknown: {
          list: "workflow.resource_invalid",
          create: "workflow.resource_invalid",
        },
        notTheWorkflowsBuilder: {
          list: "workflow.resource_unavailable",
          create: "workflow.resource_unavailable",
        },
        aMember: { list: "role.forbidden", create: "role.forbidden" },
      },
      neverPublished: { list: "ok", create: "ok" },
      listed: [
        {
          type: "m365.mail.received",
          description: "New mail arrives in a mailbox",
          action: "users.messages.list",
          resource: "optional",
        },
        {
          type: "m365.file.created",
          description: "A new file is created in a drive",
          action: "drives.items.children.list",
          resource: "optional",
        },
      ],
      made: ["ok", "ok"],
      none: [],
    });
  });

  it("refuse a part of a connection its event never comes from", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    // A trigger on new files in `part` of the connection.
    const onFilesIn = async (part: string, input: object = mapping) =>
      await outcome(
        createTriggerResource(env, admin, {
          kind: "connector",
          workflowId: workflow.id,
          config: {
            connection: { connectionId: shared, resource: part },
            event: "m365.file.created",
            input,
          },
        })
      );

    expect({
      // An input of nothing, which the live version doesn't take.
      unfit: await onFilesIn("b!drive-ben", { fields: {}, defaults: {} }),
      aMailbox: await onFilesIn("mailbox-ben"),
      aDrive: await onFilesIn("b!drive-ben"),
    }).toStrictEqual({
      unfit: "workflow.resource_invalid",
      aMailbox: "workflow.resource_invalid",
      aDrive: "ok",
    });
  });

  it("say a trigger no longer hears once its connection reports its event otherwise, never when connect can't say", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const hearing = await connectorTrigger(admin, workflow.id, shared);
    const renamed = await connectorTrigger(admin, workflow.id, shared);
    const dropped = await connectorTrigger(admin, workflow.id, shared);
    // Each made under an earlier release of its connector: its event read
    // through another action then, or one it no longer reports.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE trigger_resources SET event_action = 'users.messages.delta' WHERE id = ?"
      ).bind(renamed.id),
      env.DB.prepare(
        "UPDATE trigger_resources SET event_type = 'm365.mail.flagged' WHERE id = ?"
      ).bind(dropped.id),
    ]);
    const changedIn = (listed: { id: string; eventChanged: boolean }[]) => {
      const changed = (id: string) =>
        listed.find((each) => each.id === id)?.eventChanged;
      return {
        hearing: changed(hearing.id),
        renamed: changed(renamed.id),
        dropped: changed(dropped.id),
      };
    };
    const connect = env.CONNECT;
    const silent = new Proxy(connect, {
      get: (target, property) => {
        if (property === "connectionEvents") {
          return async () =>
            await Promise.reject(new Error("Connect isn't answering"));
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });

    expect({
      answered: changedIn(await listWorkflowTriggers(env, admin, workflow.id)),
      unanswered: changedIn(
        await listWorkflowTriggers(
          { ...env, CONNECT: silent },
          admin,
          workflow.id
        )
      ),
    }).toStrictEqual({
      answered: { hearing: false, renamed: true, dropped: true },
      unanswered: { hearing: false, renamed: false, dropped: false },
    });
  });

  it("build their input from pointers and literals, never code", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    const create = async (input: unknown) =>
      await outcome(
        createTriggerResource(env, admin, {
          kind: "connector",
          workflowId: workflow.id,
          config: {
            connection: { connectionId: shared },
            event: "m365.mail.received",
            input,
          },
        })
      );
    const expression = "${ $secrets }";

    await delivered(
      mailEvent(shared, {
        payload: { subject: expression, folder: "{{ env.KEY }}" },
      })
    );
    const [run] = await runsOf(trigger.id);

    expect({
      expressionField: await create({
        ...mapping,
        fields: { ...mapping.fields, subject: expression },
      }),
      jqField: await create({
        ...mapping,
        fields: { ...mapping.fields, subject: ".payload.subject" },
      }),
      otherKey: await create({ ...mapping, eval: "1" }),
      eventKind: await outcome(
        createTriggerResource(env, admin, {
          kind: "connector",
          workflowId: workflow.id,
          config: {
            connection: { connectionId: shared },
            event: "m365.anything",
            input: mapping,
          },
        })
      ),
      // What the event says is data: taken as it is.
      input: z.json().parse(JSON.parse(run?.input ?? "null")),
    }).toStrictEqual({
      expressionField: "workflow.resource_invalid",
      jqField: "workflow.resource_invalid",
      otherKey: "workflow.resource_invalid",
      eventKind: "workflow.resource_invalid",
      input: { subject: expression, folder: "{{ env.KEY }}" },
    });
  });

  it("start nothing once a grant to hear is revoked, and audit a start refused for good", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const deafened = await connectorTrigger(admin, workflow.id, shared);
    const unstartable = await connectorTrigger(admin, workflow.id, shared);
    await revokePermission(env, admin, deafened.hear);
    await revokePermission(env, admin, unstartable.start);

    const settled = await delivered(mailEvent(shared));
    const deafenedRuns = await runsOf(deafened.id);
    const unstartableRuns = await runsOf(unstartable.id);
    const logged = await allEvents();
    const refusals = logged.filter(
      ({ action, target }) =>
        action === "workflow.event.refused" &&
        (target?.id === deafened.id || target?.id === unstartable.id)
    );

    expect({
      settled,
      runs: [deafenedRuns.length, unstartableRuns.length],
      refusals: refusals.map(({ target, detail }) => ({
        trigger: target?.id,
        detail,
      })),
    }).toStrictEqual({
      settled: "done",
      runs: [0, 0],
      refusals: [
        {
          trigger: unstartable.id,
          detail: {
            event: "m365.mail.received",
            code: "workflow.start_denied",
          },
        },
      ],
    });
  });

  it("settle deliveries first seen while paused even with no hourly room", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    const event = mailEvent(shared);
    await fillHour(trigger.id);
    await pauseWorkflow(env, admin, workflow.id);
    await expect(delivered(event)).resolves.toBe("done");
    const later = mailEvent(shared);
    await resumeWorkflow(env, admin, workflow.id);
    await env.DB.prepare("DELETE FROM trigger_hour_slots WHERE trigger_id = ?")
      .bind(trigger.id)
      .run();
    await expect(delivered(event)).resolves.toBe("done");
    await expect(runsOf(trigger.id)).resolves.toHaveLength(0);
    const events = await allEvents();
    expect(
      events.filter(
        ({ action, target }) =>
          action === "workflow.event.refused" && target?.id === trigger.id
      )
    ).toHaveLength(0);
    await delivered(later);
    await expect(runsOf(trigger.id)).resolves.toHaveLength(1);
  });

  it("start at most the hourly limit of runs, the rest delivered again later", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    await delivered(mailEvent(shared));
    await fillHour(trigger.id);
    const logged = vi.spyOn(console, "warn").mockReturnValue();

    const over = await delivered(mailEvent(shared));
    logged.mockRestore();
    const runs = await runsOf(trigger.id);

    expect({ over, runs: runs.length }).toStrictEqual({
      over: "failed",
      runs: 1,
    });
  });

  it("end a workflow mailing its own watched mailbox at its lineage's limit, each run under the last", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const mailbox = await accountOf(shared);
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    env.TEST_QUOTA_LIMITS = { workflowNestingLevels: 3 };
    try {
      // Mail from outside: a root.
      await delivered(mailEvent(shared));
      // Each new run mails the mailbox again; its copy arrives stamped.
      let mailed = 0;
      for (let hop = 0; hop < 5; hop += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one hop after another
        const runs = await runsOf(trigger.id);
        const last = runs.at(-1);
        if (last === undefined || runs.length === mailed) {
          break;
        }
        mailed = runs.length;
        // oxlint-disable-next-line no-await-in-loop -- one hop after another
        const stamp = await mailFrom(last.id, shared, mailbox);
        // oxlint-disable-next-line no-await-in-loop -- one hop after another
        await delivered(
          mailEvent(shared, {
            stamp,
            payload: {
              subject: "Again",
              folder: "inbox",
              from: { address: mailbox },
            },
          })
        );
      }
    } finally {
      env.TEST_QUOTA_LIMITS = configuredLimits;
    }
    const lineage = await env.DB.prepare(
      "SELECT run.depth, run.root_run_id AS root FROM workflow_resource_runs AS run JOIN workflow_start_receipts AS receipt ON receipt.id = run.id WHERE receipt.invoker_id = ? ORDER BY run.depth"
    )
      .bind(trigger.id)
      .all<{ depth: number; root: string | null }>();
    const [first] = lineage.results;
    const logged = await allEvents();
    const refused = logged.filter(
      ({ action, target }) =>
        action === "workflow.event.refused" && target?.id === trigger.id
    );

    expect({
      depths: lineage.results.map(({ depth }) => depth),
      oneLineage: lineage.results
        .slice(1)
        .every(
          ({ root }) => root !== null && root === lineage.results[1]?.root
        ),
      rootFirst: first?.depth,
      refused: refused.map(({ detail }) => detail.code),
    }).toStrictEqual({
      // The root, then two levels under it: the third is past the limit.
      depths: [0, 1, 2],
      oneLineage: true,
      rootFirst: 0,
      refused: ["workflow.lineage_limit"],
    });
  });

  it("stamp a run's mail only by the recipients its connection's own provider declares", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const microsoft = await connection();
    const mailbox = await accountOf(microsoft);
    const trigger = await connectorTrigger(admin, workflow.id, microsoft);
    await delivered(mailEvent(microsoft));
    const [run] = await runsOf(trigger.id);
    if (run === undefined) {
      throw new Error("Expected a run");
    }
    const crm = `connection-${unique()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'crm', 'shared', NULL, 'active', 'native', 'crm', ?, ?, ?, ?)"
      )
      .bind(crm, mailbox, mailbox, now, now)
      .run();
    const stampOf = async (
      connectionId: string,
      input: Record<string, { emailAddress: { address: string } }[]>
    ) => {
      const { stamp } = await stampedMail(
        env,
        { run: run.id, stepKey: `step-${unique()}` },
        {
          connectionId,
          action: "users.messages.create",
          input: {
            mailbox,
            subject: "Again",
            body: { content: "Again." },
            ...input,
          },
        }
      );
      return stamp === undefined ? "unstamped" : "stamped";
    };
    const to = [{ emailAddress: { address: mailbox } }];

    expect({
      declared: await stampOf(microsoft, { toRecipients: to }),
      undeclared: await stampOf(microsoft, { replyTo: to }),
      otherProvider: await stampOf(crm, { toRecipients: to }),
    }).toStrictEqual({
      declared: "stamped",
      undeclared: "unstamped",
      otherProvider: "unstamped",
    });
  });

  it("refuse an event that isn't one", async () => {
    const shared = await connection();

    expect({
      unshaped: await delivered({ id: "e", type: "x" }, { connection: shared }),
      tooLarge: await delivered(
        mailEvent(shared, { payload: { body: "x".repeat(64 * 1024) } })
      ),
    }).toStrictEqual({
      unshaped: "rejected",
      tooLarge: "rejected",
    });
  });

  it("keep a held event until its audited drop while a new version awaits connector review", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    await delivered(mailEvent(shared));
    await fillHour(trigger.id);
    const held = mailEvent(shared);
    const logged = vi.spyOn(console, "warn").mockReturnValue();

    const firstTry = await delivered(held);
    const contract = await mailContract(admin);
    await publishDefinition(
      env,
      admin,
      workflow.id,
      JSON.stringify({
        ...filingDefinition,
        bindings: { connectors: { mail: { contract } } },
        steps: [
          {
            id: "send",
            type: "call",
            connection: "mail",
            action: "mail.send",
            args: { to: "Ada", subject: { $expr: "args.subject" } },
          },
        ],
      })
    );
    const listeners = await listenersOf(env);
    const listening = listeners.some(
      (listener) => listener.connection === shared
    );
    const fresh = await delivered(mailEvent(shared));
    // The hour has room again, but the new version is still unapproved.
    await env.DB.prepare("DELETE FROM trigger_hour_slots WHERE trigger_id = ?")
      .bind(trigger.id)
      .run();
    const pending = await deliveredAgain();
    // A day and more on.
    await env.DB.prepare(
      "UPDATE connector_trigger_holds SET held_since = ? WHERE trigger_id = ?"
    )
      .bind(Date.now() - maxHeldMs - 1000, trigger.id)
      .run();
    // Another delivery drops the event after the daily sweep found
    // the same hold but before its batch can settle it.
    let dayOn: string[] = [];
    const racing = interleaving(
      { pattern: /^update "connector_trigger_holds"/iu, bound: trigger.id },
      async () => {
        dayOn = await deliveredAgain();
      }
    );
    await sweepConnectorTriggerHolds(racing, new Date());
    logged.mockRestore();
    const runsAfter = await runsOf(trigger.id);
    const events = await allEvents();
    const dropped = events.filter(
      ({ action, target }) =>
        action === "workflow.event.dropped" && target?.id === trigger.id
    );

    expect({
      firstTry,
      listening,
      fresh,
      pending,
      dayOn,
      runs: runsAfter.length,
      dropped: dropped.map(({ detail }) => detail.reason),
    }).toStrictEqual({
      firstTry: "failed",
      listening: false,
      fresh: "done",
      pending: ["failed"],
      dayOn: ["done"],
      runs: 1,
      dropped: ["workflow.binding_unapproved"],
    });
  });

  it("hold an event whose start is refused for what may pass, audited once, until it starts or its drop names why", async () => {
    const admin = await person("admin");
    const workflow = await createWorkflowResource(
      env,
      admin,
      `waits-${unique()}`
    );
    await publishDefinition(
      env,
      admin,
      workflow.id,
      JSON.stringify({
        ...filingDefinition,
        steps: [{ id: "pause", type: "wait", for: "1 hour" }],
      })
    );
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared);
    // As many unfinished runs as its person may have.
    await outboxed(
      Array.from({ length: maxLiveRunsPerPrincipal }, () => mailEvent(shared))
    );
    // One minute doesn't take them all.
    await minute();
    await minute();
    const [first] = await runsOf(trigger.id);
    const warned = vi.spyOn(console, "warn").mockReturnValue();

    // What the workflow keeps can't be checked while the Brain is away: a
    // failure of core's own, which holds nothing.
    await keptFromTheBrain(env, workflow.id);
    const away = await delivered(mailEvent(shared), { on: brainAway(env) });
    const heldAway = await env.DB.prepare(
      "SELECT held_for FROM connector_trigger_holds WHERE trigger_id = ?"
    )
      .bind(trigger.id)
      .all();
    const starts = await deliveredAgain();
    const refusedAgain = await deliveredAgain();
    await terminateResourceRun(env, admin, workflow.id, first?.id);
    const started = await deliveredAgain();
    const drops = await delivered(mailEvent(shared));
    // An hour on without room, still held for the refusal.
    await env.DB.prepare("DELETE FROM trigger_hour_slots WHERE trigger_id = ?")
      .bind(trigger.id)
      .run();
    await fillHour(trigger.id);
    const full = await deliveredAgain();
    await env.DB.prepare(
      "UPDATE connector_trigger_holds SET held_since = ? WHERE trigger_id = ?"
    )
      .bind(Date.now() - maxHeldMs - 1000, trigger.id)
      .run();
    await sweepConnectorTriggerHolds(env, new Date());
    const dayOn = await deliveredAgain();
    warned.mockRestore();
    const runs = await runsOf(trigger.id);
    const events = await allEvents();
    const said = (action: string, id: string) =>
      events.flatMap((event) =>
        event.action === action && event.target?.id === id
          ? [event.detail.reason]
          : []
      );

    expect({
      away,
      heldAway: heldAway.results,
      starts,
      refusedAgain,
      started,
      drops,
      full,
      dayOn,
      runs: runs.length,
      // One for each of the two events, however often each was tried.
      refused: said("workflow.start.refused", workflow.id),
      dropped: said("workflow.event.dropped", trigger.id),
    }).toStrictEqual({
      away: "failed",
      heldAway: [],
      starts: ["failed"],
      refusedAgain: ["failed"],
      started: ["done"],
      drops: "failed",
      full: ["failed"],
      dayOn: ["done"],
      runs: maxLiveRunsPerPrincipal + 1,
      refused: ["workflow.run_limit", "workflow.run_limit"],
      dropped: ["workflow.run_limit"],
    });
  });

  // Each trigger's turn at an event is a small state machine: started
  // already, settled already (a tombstone), held past its day, or tried.
  // Each case: what `subject` came to for one event, delivered again as
  // connect does while another trigger on the connection (`other`) fails
  // the shared delivery.
  const scenes = [
    {
      scene: "delivered again after it was dropped",
      atLimit: ["subject"],
      before: "aged",
      expected: { runs: 1, dropped: 1, refused: 0, holds: ["dropped"] },
    },
    {
      scene: "held past its day though its hour has room again",
      atLimit: ["subject"],
      before: "aged and freed",
      expected: { runs: 1, dropped: 1, refused: 0, holds: ["dropped"] },
    },
    {
      scene: "held, then its trigger disabled",
      atLimit: ["subject"],
      before: "disabled",
      expected: { runs: 1, dropped: 0, refused: 0, holds: ["held"] },
    },
    {
      scene: "refused for good, its start revoked",
      atLimit: ["other"],
      before: "revoked",
      expected: { runs: 1, dropped: 0, refused: 1, holds: ["refused"] },
    },
    {
      scene:
        "started, then the shared delivery failed and its grant was revoked",
      atLimit: ["other"],
      before: "started then revoked",
      expected: { runs: 2, dropped: 0, refused: 0, holds: [] },
    },
  ] as const;

  it.each(scenes)(
    "settle an event once for a trigger when $scene, however often it is delivered, and sweep what's left past retention",
    async ({ atLimit, before, expected }) => {
      const admin = await person("admin");
      const workflow = await filing(admin);
      const shared = await connection();
      const subject = await connectorTrigger(admin, workflow.id, shared);
      const other = await connectorTrigger(admin, workflow.id, shared);
      const triggers = { subject, other };
      // One run each, then the hours asked for filled.
      await delivered(mailEvent(shared));
      for (const name of atLimit) {
        // oxlint-disable-next-line no-await-in-loop -- one trigger at a time
        await fillHour(triggers[name].id);
      }
      const warned = vi.spyOn(console, "warn").mockReturnValue();
      await outboxed([mailEvent(shared)]);
      if (before === "revoked") {
        await revokePermission(env, admin, subject.start);
      }
      // The first delivery: the subject held back, refused, or started.
      await deliveredAgain();
      if (before === "aged" || before === "aged and freed") {
        await env.DB.prepare(
          "UPDATE connector_trigger_holds SET held_since = ? WHERE trigger_id = ?"
        )
          .bind(Date.now() - maxHeldMs - 1000, subject.id)
          .run();
      }
      if (before === "aged and freed") {
        // An hour on: its hour has room again.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 61 * 60 * 1000);
      }
      if (before === "disabled") {
        await setTriggerEnabled(env, admin, subject.id, false);
      }
      if (before === "started then revoked") {
        await revokePermission(env, admin, subject.start);
      }
      // Delivered again, twice: the other trigger still fails it.
      await deliveredAgain();
      await deliveredAgain();
      warned.mockRestore();
      vi.useRealTimers();
      const all = await allEvents();
      const logged = all.filter(({ target }) => target?.id === subject.id);
      // What its rows say: held, or the tombstone of how it was settled.
      const holdsOf = async () => {
        const { results } = await env.DB.prepare(
          "SELECT settled FROM connector_trigger_holds WHERE trigger_id = ?"
        )
          .bind(subject.id)
          .all<{ settled: string | null }>();
        return results.map(({ settled }) => settled ?? "held");
      };
      const subjectRuns = await runsOf(subject.id);
      const observed = {
        runs: subjectRuns.filter(({ key }) => !key.startsWith("filler-"))
          .length,
        dropped: logged.filter(
          ({ action }) => action === "workflow.event.dropped"
        ).length,
        refused: logged.filter(
          ({ action }) => action === "workflow.event.refused"
        ).length,
        holds: await holdsOf(),
      };
      await sweepConnectorTriggerHolds(
        env,
        // Past retention, however far a scene's clock moved on.
        new Date(Date.now() + holdsKeptMs + 2 * 60 * 60 * 1000)
      );

      expect({ ...observed, swept: await holdsOf() }).toStrictEqual({
        ...expected,
        swept: [],
      });
    }
  );

  it("are granted only their own connection, for their event's read, and connect listens where they do", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const other = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared, {
      hears: false,
    });
    const subject = {
      type: "trigger",
      triggerId: triggerIdSchema.parse(trigger.id),
    } as const;
    const ask = async (connectionId: string, actions: string[]) =>
      await outcome(
        granted(admin, {
          subject,
          object: {
            type: "connection",
            connectionId: connectionIdSchema.parse(connectionId),
          },
          actions,
        })
      );
    const before = await listenersOf(env);
    const refused = {
      otherConnection: await ask(other, ["users.messages.list"]),
      otherAction: await ask(shared, ["users.sendMail"]),
      more: await ask(shared, ["users.messages.list", "users.sendMail"]),
    };
    const own = await ask(shared, ["users.messages.list"]);
    const after = await listenersOf(env);
    // Three triggers listening at one place are one listener, and a cap at
    // as many listeners as there are leaves none of them out.
    for (const _ of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one trigger after another
      await connectorTrigger(admin, workflow.id, other);
    }
    const all = await triggerListeners(env, 100_000);
    const capped = await triggerListeners(env, all.length);
    // A grant it can no longer use (another action than its event reads):
    // connect listens there no more.
    await env.DB.prepare(
      "UPDATE permissions SET actions = '[\"users.sendMail\"]' WHERE subject_type = 'trigger' AND subject_id = ?"
    )
      .bind(trigger.id)
      .run();
    const unusable = await listenersOf(env);
    const listening = (listeners: typeof after) =>
      listeners.some(
        (listener) =>
          listener.connection === shared &&
          listener.owner === admin.userId &&
          listener.type === "m365.mail.received" &&
          listener.action === "users.messages.list" &&
          listener.resource === null
      );

    expect({
      refused,
      own,
      before: listening(before),
      after: listening(after),
      atOther: all.filter((listener) => listener.connection === other).length,
      once: new Set(all.map((listener) => JSON.stringify(listener))).size,
      capped,
      unusable: listening(unusable),
    }).toStrictEqual({
      refused: {
        otherConnection: "permission.invalid",
        otherAction: "permission.invalid",
        more: "permission.invalid",
      },
      own: "ok",
      before: false,
      after: true,
      atOther: 1,
      once: all.length,
      capped: all,
      unusable: false,
    });
  });

  it("are listened for no more while their person is suspended, and again once it lifts", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared, {
      hears: false,
    });
    await granted(admin, {
      subject: {
        type: "trigger",
        triggerId: triggerIdSchema.parse(trigger.id),
      },
      object: {
        type: "connection",
        connectionId: connectionIdSchema.parse(shared),
      },
      actions: ["users.messages.list"],
    });
    const listening = async () => {
      const listeners = await listenersOf(env);
      return listeners.some(
        (listener) =>
          listener.connection === shared && listener.owner === admin.userId
      );
    };
    const suspended = async (at: number | null) => {
      await env.DB.prepare(
        "UPDATE users SET banned = ?1 IS NOT NULL, ban_reason = ?2, banned_at = ?1 WHERE id = ?3"
      )
        .bind(at, at === null ? null : "directory", admin.userId)
        .run();
    };
    const before = await listening();
    // Suspended as the directory's read suspends someone (GRA-2056).
    await suspended(Date.now());
    const whileSuspended = await listening();
    await suspended(null);

    expect({ before, whileSuspended, lifted: await listening() }).toStrictEqual(
      { before: true, whileSuspended: false, lifted: true }
    );
  });

  it("are listened for no more once their person is no member of the organization", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const shared = await connection();
    const trigger = await connectorTrigger(admin, workflow.id, shared, {
      hears: false,
    });
    await granted(admin, {
      subject: {
        type: "trigger",
        triggerId: triggerIdSchema.parse(trigger.id),
      },
      object: {
        type: "connection",
        connectionId: connectionIdSchema.parse(shared),
      },
      actions: ["users.messages.list"],
    });
    const listening = async () => {
      const listeners = await listenersOf(env);
      return listeners.some(
        (listener) =>
          listener.connection === shared && listener.owner === admin.userId
      );
    };
    const before = await listening();
    // No membership, and no removal either: whoever it is, nobody here.
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(admin.userId)
      .run();

    expect({ before, after: await listening() }).toStrictEqual({
      before: true,
      after: false,
    });
  });

  it("sweep a backlog of places past their hour larger than one statement deletes, in one clock run", async () => {
    const admin = await person("admin");
    const workflow = await filing(admin);
    const trigger = await connectorTrigger(
      admin,
      workflow.id,
      await connection()
    );
    const backlog = 2 * sweptPerStatement + 7;
    const past = Date.now() - 2 * 60 * 60 * 1000;
    const inserts = Array.from({ length: backlog }, () =>
      env.DB.prepare(
        "INSERT INTO trigger_hour_slots (trigger_id, event_key, taken_at) VALUES (?, ?, ?)"
      ).bind(trigger.id, `old-${unique()}`, past)
    );
    // In batches D1 takes.
    for (let at = 0; at < inserts.length; at += 100) {
      // oxlint-disable-next-line no-await-in-loop -- one batch after another
      await env.DB.batch(inserts.slice(at, at + 100));
    }
    await fillHour(trigger.id, triggeredRunsPerHour - 1);
    const left = async (when: "past" | "current") => {
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM trigger_hour_slots WHERE trigger_id = ? AND taken_at ${when === "past" ? "<=" : ">"} ?`
      )
        .bind(trigger.id, Date.now() - 60 * 60 * 1000)
        .first<{ n: number }>();
      return row?.n;
    };

    await sweepConnectorTriggerHolds(env, new Date());

    expect({
      past: await left("past"),
      current: await left("current"),
    }).toStrictEqual({ past: 0, current: 1 });
  });
});

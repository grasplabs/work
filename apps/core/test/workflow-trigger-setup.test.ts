import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { maxFailedStarts } from "@grasp-os/shared/workflows";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { createEventSource } from "../src/event-sources.ts";
import { grantPermission, listPermissions } from "../src/permissions.ts";
import {
  createTriggerResource,
  listConnectionEvents,
  listWorkflowTriggers,
  setTriggerEnabled,
  updateTriggerResource,
  workflowTrigger,
} from "../src/trigger-resources.ts";
import { editWorkflowDraft, workflowDraft } from "../src/workflow-editor.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { listenersOf } from "../src/workflows/connector-events.ts";
import { startDueScheduleTriggers } from "../src/workflows/schedule-triggers.ts";
import { sendTestEvent } from "../src/workflows/source-events.ts";
import { shareTestConnection } from "./brain-audiences.ts";
import { addressFor, deliver, invoiceMail, runsOf } from "./email-triggers.ts";
import { auditedDuring, outcome, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Setting up a workflow's triggers before it is published, and changing
// one (trigger-resources.ts), from its threat model: a trigger of a
// workflow never published starting something, granted or not, or an
// occurrence from before the first publish starting after it; a change
// carrying a grant over to another connection, event or source, or giving
// the trigger another address; anyone but its owner, still a builder,
// changing it; an unpublished draft deciding what a live trigger fills in;
// and a publish or another change landing in the middle of one.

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

/** A workflow taking a string for each of `fields`. */
const taking = (...fields: string[]): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: {
      kind: "object",
      fields: Object.fromEntries(
        fields.map((field) => [field, { kind: "string" }])
      ),
    },
    steps: [idleStep],
  });

/** Saves `source` as workflow `id`'s draft, publishing nothing. */
const drafted = async (by: Identity, id: string, source: string) => {
  const { revision } = await workflowDraft(env, by, id);
  await editWorkflowDraft(env, by, id, { revision, source });
};

/** A workflow of `by`'s, never published, its draft taking a `subject`. */
const unpublished = async (by: Identity): Promise<string> => {
  const { id } = await createWorkflowResource(env, by, `intake-${unique()}`);
  await drafted(by, id, taking("subject"));
  return id;
};

/** A workflow of `by`'s whose live version takes a `subject`. */
const published = async (by: Identity): Promise<string> => {
  const { id } = await createWorkflowResource(env, by, `intake-${unique()}`);
  await publishDefinition(env, by, id, taking("subject"));
  return id;
};

/** A shared mail connection in connect's registry. */
const connection = async (): Promise<string> => {
  const id = `connection-${unique()}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', 'shared', NULL, 'active', 'native', 'microsoft-365', ?, ?, ?, ?)"
    )
    .bind(id, "Mail", `${id}@acme.test`, now, now)
    .run();
  await shareTestConnection(id);
  return id;
};

const mail = { fields: { subject: "/subject" }, defaults: {} };
const event = { fields: { subject: "/payload/subject" }, defaults: {} };

const scheduleOn = (cron: string, subject = "Daily") => ({
  schedule: { cron, timeZone: "UTC" },
  input: { subject },
  missedOccurrences: "coalesce",
});

/** Everything trigger `id` asked for, granted by `admin`. */
const grantAll = async (admin: Identity, id: string): Promise<void> => {
  const asked = await listPermissions(
    env,
    admin,
    { type: "trigger", triggerId: id },
    undefined,
    "requested"
  );
  for (const permission of asked) {
    // oxlint-disable-next-line no-await-in-loop -- one decision after another
    await grantPermission(env, admin, permission.id, { version: null });
  }
};

/** Trigger `id`'s schedule, as core keeps it. */
const scheduleOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT next_at AS nextAt, failed_starts AS failedStarts, attempts FROM trigger_schedules WHERE trigger_id = ?"
  )
    .bind(id)
    .first<{ nextAt: number | null; failedStarts: number; attempts: number }>();

/** Sets trigger `id`'s next occurrence and counts, as the clock left them. */
const scheduleAt = async (
  id: string,
  nextAt: number | null,
  failedStarts = 0,
  attempts = 0
) => {
  await env.DB.prepare(
    "UPDATE trigger_schedules SET next_at = ?, failed_starts = ?, attempts = ?, last_attempt_at = ? WHERE trigger_id = ?"
  )
    .bind(nextAt, failedStarts, attempts, attempts > 0 ? nextAt : null, id)
    .run();
};

/** `env` whose database runs `meanwhile` once, just before its first batch. */
const changedBeforeBatch = (meanwhile: () => Promise<unknown>): Env => {
  let ran = false;
  const db = new Proxy(env.DB, {
    get: (target, property): unknown => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (!ran) {
            ran = true;
            await meanwhile();
          }
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { ...env, DB: db };
};

const hourMs = 60 * 60 * 1000;

describe("a trigger of a workflow not published yet", () => {
  it("is made ready and granted, and starts nothing until the first publish, then only what comes after it", async () => {
    const admin = await person("admin");
    const workflow = await unpublished(admin);
    const connectionId = await connection();
    const { source } = await createEventSource(env, admin, {
      name: `Shop ${unique()}`,
    });
    const make = async (kind: string, config: unknown) => {
      const { id } = await createTriggerResource(env, admin, {
        kind,
        workflowId: workflow,
        config,
      });
      await grantAll(admin, id);
      return id;
    };
    const events = await listConnectionEvents(
      env,
      admin,
      workflow,
      connectionId
    );
    const schedule = await make("schedule", scheduleOn("* * * * *"));
    const email = await make("email", { input: mail });
    await make("connector", {
      connection: { connectionId },
      event: "m365.mail.received",
      input: event,
    });
    await make("webhook", { source: source.id, type: "order.paid" });
    // An occurrence the clock would find due, from before the publish.
    const missed = Date.now() - hourMs;
    await scheduleAt(schedule, missed);
    const { address } = await workflowTrigger(env, admin, email);
    const reached = async () => {
      const listeners = await listenersOf(env);
      const { matched } = await sendTestEvent(env, admin, source.id, {
        type: "order.paid",
        data: { subject: "Paid" },
      });
      const delivery = await deliver(
        addressFor(address ?? ""),
        invoiceMail({ messageId: `${unique()}@acme.test` })
      );
      await startDueScheduleTriggers(env);
      const { nextAt } = await workflowTrigger(env, admin, schedule);
      const [mailed, scheduled] = [await runsOf(email), await runsOf(schedule)];
      return {
        listening: listeners.some((each) => each.connection === connectionId),
        matched: matched.length,
        bounced: delivery.rejected !== undefined,
        mailed: mailed.length,
        scheduled: scheduled.length,
        next: nextAt !== null,
      };
    };

    const before = await reached();
    await publishDefinition(env, admin, workflow, taking("subject"));
    // At the moment of the publish: nothing missed before it is due.
    const next = await scheduleOf(schedule);
    await startDueScheduleTriggers(env, new Date((next?.nextAt ?? 0) - 1));
    const missedRuns = await runsOf(schedule);
    await startDueScheduleTriggers(env, new Date(next?.nextAt ?? 0));
    const firstRuns = await runsOf(schedule);
    const after = await reached();

    expect({
      events: events.map(({ type }) => type),
      before,
      movedOn: (next?.nextAt ?? 0) > missed + hourMs - 1,
      missedRuns: missedRuns.length,
      firstRuns: firstRuns.map(({ key }) => key),
      after: { ...after, scheduled: after.scheduled >= 1 },
    }).toStrictEqual({
      events: ["m365.mail.received", "m365.file.created"],
      before: {
        listening: false,
        matched: 0,
        bounced: true,
        mailed: 0,
        scheduled: 0,
        next: false,
      },
      movedOn: true,
      missedRuns: 0,
      firstRuns: [
        `grasp:schedule:${schedule}:${new Date(next?.nextAt ?? 0).toISOString()}`,
      ],
      after: {
        listening: true,
        matched: 1,
        bounced: false,
        mailed: 1,
        scheduled: true,
        next: true,
      },
    });
  });

  it("takes a schedule's input as its draft takes it, whatever the draft's steps are, and none while that can't be read", async () => {
    const admin = await person("admin");
    const workflow = await unpublished(admin);
    const made = async (input: unknown) =>
      await outcome(
        createTriggerResource(env, admin, {
          kind: "schedule",
          workflowId: workflow,
          config: { ...scheduleOn("0 9 * * *"), input },
        })
      );
    await drafted(
      admin,
      workflow,
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: { kind: "object", fields: { subject: { kind: "string" } } },
        steps: [{ id: "half", type: "not-a-step-yet" }],
      })
    );
    const fits = await made({ subject: "Daily" });
    const wrong = await made({ report: "Daily" });
    await drafted(admin, workflow, "{ not JSON");
    const unreadable = await made({ subject: "Daily" });

    expect({ fits, wrong, unreadable }).toStrictEqual({
      fits: "ok",
      wrong: "workflow.resource_invalid",
      unreadable: "workflow.resource_invalid",
    });
  });
});

describe("changing a trigger", () => {
  it("replaces an email trigger's mapping and name, keeping its address, grant and whether it is on, audited without its input", async () => {
    const admin = await person("admin");
    const workflow = await published(admin);
    const { id } = await createTriggerResource(env, admin, {
      kind: "email",
      workflowId: workflow,
      config: { input: mail, name: "Invoices" },
    });
    await grantAll(admin, id);
    const before = await workflowTrigger(env, admin, id);
    const input = { fields: { subject: "/text" }, defaults: {} };
    const change = async (config: unknown) => {
      await updateTriggerResource(env, admin, id, config);
    };

    const audited = await auditedDuring(async () => {
      await change({ input, name: "Orders" });
    });
    const changed = await workflowTrigger(env, admin, id);
    const again = await auditedDuring(async () => {
      await change({ input, name: "Orders" });
    });
    await deliver(
      addressFor(before.address ?? ""),
      invoiceMail({
        text: "Pay by Friday.",
        messageId: `${unique()}@acme.test`,
      })
    );
    const runs = await runsOf(id);
    await change({ input });
    const unnamed = await workflowTrigger(env, admin, id);

    expect({
      changed,
      audited: audited.map(({ action, target, detail }) => ({
        action,
        target,
        detail: {
          ...detail,
          hashesDiffer: detail.configHash !== detail.previousConfigHash,
          configHash: "",
          previousConfigHash: "",
        },
      })),
      again: again.length,
      ran: runs.map((run) => run.input?.includes("Pay by Friday.")),
      unnamed: unnamed.config,
    }).toStrictEqual({
      changed: { ...before, config: { input, name: "Orders" } },
      audited: [
        {
          action: "trigger.updated",
          target: { type: "trigger", id },
          detail: {
            kind: "email",
            workflowId: workflow,
            inputChanged: true,
            name: "Orders",
            previousName: "Invoices",
            hashesDiffer: true,
            configHash: "",
            previousConfigHash: "",
          },
        },
      ],
      again: 0,
      ran: [true],
      unnamed: { input },
    });
  });

  it("refuses another connection, part, event, source or event type, which its approval doesn't cover, and takes a connector trigger's new mapping", async () => {
    const admin = await person("admin");
    const workflow = await published(admin);
    const [connectionId, other] = [await connection(), await connection()];
    const [{ source }, { source: another }] = [
      await createEventSource(env, admin, { name: `Shop ${unique()}` }),
      await createEventSource(env, admin, { name: `Bank ${unique()}` }),
    ];
    const heard = {
      connection: { connectionId },
      event: "m365.mail.received",
      input: event,
    };
    const hook = { source: source.id, type: "order.paid" };
    const connector = await createTriggerResource(env, admin, {
      kind: "connector",
      workflowId: workflow,
      config: heard,
    });
    const webhook = await createTriggerResource(env, admin, {
      kind: "webhook",
      workflowId: workflow,
      config: hook,
    });
    await grantAll(admin, connector.id);
    await grantAll(admin, webhook.id);
    const change = async (id: string, config: unknown) =>
      await outcome(updateTriggerResource(env, admin, id, config));

    const refused = [
      await change(connector.id, {
        ...heard,
        connection: { connectionId: other },
      }),
      await change(connector.id, {
        ...heard,
        connection: { connectionId, resource: "sales@acme.test" },
      }),
      await change(connector.id, { ...heard, event: "m365.file.created" }),
      await change(connector.id, { input: mail }),
      await change(webhook.id, { ...hook, source: another.id }),
      await change(webhook.id, { ...hook, type: "order.refunded" }),
    ];
    const input = { fields: { subject: "/id" }, defaults: {} };
    const remapped = await change(connector.id, { ...heard, input });
    const listed = await listWorkflowTriggers(env, admin, workflow);

    expect({
      refused: [...new Set(refused)],
      remapped,
      listed: listed.map(({ config, start, events, eventAction }) => ({
        config,
        start,
        events,
        eventAction,
      })),
    }).toStrictEqual({
      refused: ["workflow.resource_invalid"],
      remapped: "ok",
      listed: [
        {
          config: { ...heard, input },
          start: "active",
          events: "active",
          eventAction: "users.messages.list",
        },
        { config: hook, start: "active", events: null, eventAction: null },
      ],
    });
  });

  it("is its owner's alone, while they still build the workflow", async () => {
    const [admin, owner, coBuilder] = [
      await person("admin"),
      await person("builder"),
      await person("builder"),
    ];
    const workflow = await published(owner);
    await shareWorkflowResource(env, owner, workflow, {
      type: "person",
      id: coBuilder.userId,
      role: "builder",
    });
    const { id } = await createTriggerResource(env, owner, {
      kind: "email",
      workflowId: workflow,
      config: { input: mail },
    });
    const rename = async (by: Identity) =>
      await outcome(
        updateTriggerResource(env, by, id, { input: mail, name: "Mine" })
      );

    expect({
      admin: await rename(admin),
      coBuilder: await rename(coBuilder),
      demoted: await rename({ ...owner, role: "user" }),
      unknown: await outcome(
        updateTriggerResource(env, owner, crypto.randomUUID(), { input: mail })
      ),
      owner: await rename(owner),
    }).toStrictEqual({
      admin: "workflow.trigger_unavailable",
      coBuilder: "workflow.trigger_unavailable",
      demoted: "role.forbidden",
      unknown: "workflow.trigger_unavailable",
      owner: "ok",
    });
  });

  it("fits the live version's input once published, never the draft's, and what the draft will take before", async () => {
    const admin = await person("admin");
    const [live, early] = [await published(admin), await unpublished(admin)];
    const triggerOn = async (workflowId: string) => {
      const { id } = await createTriggerResource(env, admin, {
        kind: "email",
        workflowId,
        config: { input: mail },
      });
      return id;
    };
    const [onLive, onEarly] = [await triggerOn(live), await triggerOn(early)];
    await drafted(admin, live, taking("subject", "sender"));
    const change = async (id: string, input: unknown) =>
      await outcome(updateTriggerResource(env, admin, id, { input }));
    const withSender = {
      fields: { subject: "/subject", sender: "/from/address" },
      defaults: {},
    };

    const kept = {
      draftsField: await change(onLive, withSender),
      leftOut: await change(onLive, { fields: {}, defaults: {} }),
      wrongDefault: await change(onLive, {
        fields: { subject: "/subject" },
        defaults: { subject: 7 },
      }),
      beforePublish: await change(onEarly, withSender),
    };
    // One made now is held to the same.
    const madeUnfit = await outcome(
      createTriggerResource(env, admin, {
        kind: "email",
        workflowId: live,
        config: { input: withSender },
      })
    );
    const { config } = await workflowTrigger(env, admin, onLive);
    await publishDefinition(env, admin, live, taking("subject", "sender"));

    expect({
      kept,
      madeUnfit,
      config,
      oncePublished: await change(onLive, withSender),
    }).toStrictEqual({
      kept: {
        draftsField: "workflow.resource_invalid",
        leftOut: "workflow.resource_invalid",
        wrongDefault: "workflow.resource_invalid",
        beforePublish: "ok",
      },
      madeUnfit: "workflow.resource_invalid",
      config: { input: mail },
      oncePublished: "ok",
    });
  });

  it("changes nothing when a publish or another change of it lands meanwhile", async () => {
    const admin = await person("admin");
    const workflow = await published(admin);
    const { id } = await createTriggerResource(env, admin, {
      kind: "schedule",
      workflowId: workflow,
      config: scheduleOn("0 9 * * *"),
    });
    const change = async (on: Env, cron: string) =>
      await outcome(updateTriggerResource(on, admin, id, scheduleOn(cron)));

    const overPublish = await change(
      changedBeforeBatch(async () => {
        await publishDefinition(env, admin, workflow, taking("report"));
      }),
      "0 10 * * *"
    );
    await publishDefinition(env, admin, workflow, taking("subject"));
    const before = await scheduleOf(id);
    const overChange = await change(
      changedBeforeBatch(async () => {
        await updateTriggerResource(env, admin, id, scheduleOn("0 11 * * *"));
      }),
      "0 12 * * *"
    );
    const { config } = await workflowTrigger(env, admin, id);
    const after = await scheduleOf(id);

    expect({
      overPublish,
      hourBefore: new Date(before?.nextAt ?? 0).getUTCHours(),
      overChange,
      config,
      hourAfter: new Date(after?.nextAt ?? 0).getUTCHours(),
    }).toStrictEqual({
      overPublish: "draft.conflict",
      hourBefore: 9,
      overChange: "draft.conflict",
      config: scheduleOn("0 11 * * *"),
      hourAfter: 11,
    });
  });

  it("moves a schedule on only when its times change, and leaves a disabled or stopped one as it is", async () => {
    const admin = await person("admin");
    const workflow = await published(admin);
    const { id } = await createTriggerResource(env, admin, {
      kind: "schedule",
      workflowId: workflow,
      config: scheduleOn("0 9 * * *"),
    });
    // Due, its last try failed: waiting for the next.
    const due = Date.now() - 1000;
    await scheduleAt(id, due, 2, 3);

    await updateTriggerResource(
      env,
      admin,
      id,
      scheduleOn("0 9 * * *", "Fixed")
    );
    const sameTimes = await scheduleOf(id);
    const audited = await auditedDuring(async () => {
      await updateTriggerResource(env, admin, id, scheduleOn("30 10 * * *"));
    });
    const otherTimes = await scheduleOf(id);
    await setTriggerEnabled(env, admin, id, false);
    await updateTriggerResource(env, admin, id, scheduleOn("0 11 * * *"));
    const disabled = await workflowTrigger(env, admin, id);
    await setTriggerEnabled(env, admin, id, true);
    await scheduleAt(id, null, maxFailedStarts);
    await updateTriggerResource(env, admin, id, scheduleOn("0 12 * * *"));
    const stopped = await workflowTrigger(env, admin, id);

    expect({
      sameTimes,
      audited: audited.map(({ detail }) => [
        detail.previousSchedule,
        detail.schedule,
      ]),
      otherTimes: {
        ahead: (otherTimes?.nextAt ?? 0) > Date.now(),
        minute: new Date(otherTimes?.nextAt ?? 0).getUTCMinutes(),
      },
      disabled: disabled.enabled,
      stopped: { stopped: stopped.stopped, nextAt: stopped.nextAt },
    }).toStrictEqual({
      sameTimes: { nextAt: due, failedStarts: 0, attempts: 0 },
      audited: [["0 9 * * * UTC", "30 10 * * * UTC"]],
      otherTimes: { ahead: true, minute: 30 },
      disabled: false,
      stopped: { stopped: true, nextAt: null },
    });
  });
});

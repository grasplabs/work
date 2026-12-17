import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import type { ConnectionEvent } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { EventSourceTrigger } from "@grasp-os/shared/event-sources";
import { connectionIdSchema, triggerIdSchema } from "@grasp-os/shared/ids";
import type { TriggerId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionStatusSchema } from "@grasp-os/shared/permissions";
import { isAdmin, requireBuilder } from "@grasp-os/shared/roles";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import {
  inputMappingSchema,
  workflowTriggerCreateSchema,
} from "@grasp-os/shared/workflow-triggers";
import type {
  CheckedTriggerCreate,
  ConnectorTriggerConfig,
  InputMapping,
  ListedTrigger,
  TriggerConfig,
  TriggerKind,
  TriggerSource,
  TriggerSummary,
  WebhookTriggerConfig,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { maxFailedStarts, nextScheduledRun } from "@grasp-os/shared/workflows";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  outboxed,
  outboxedEventWhere,
  outboxedIfChanged,
  outboxedWhere,
  storedEvent,
} from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { servesRecordedBinding } from "./binding-approvals.ts";
import {
  bindingApprovals,
  sdkResourceBindings,
  eventSources,
  permissions,
  triggerResources,
  triggerSchedules,
  workflowResources,
} from "./db/core/schema.ts";
import { inList, notNullFailed } from "./db/d1.ts";
import { triggerWorkflowNoticed } from "./notifications.ts";
import { triggerRequests } from "./permissions.ts";
import { triggersDeleted } from "./triggers-deleted.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";
import { acceptedInput, liveVersionOf } from "./workflow-starts.ts";
import { randomEmailAddress } from "./workflows/email-addresses.ts";
import { quotaLimits } from "./workflows/quotas.ts";

// Independent triggers (platform specification 15, 24): each a resource of
// its own that starts one workflow on its own, at the version live as it
// starts, configured once as it is created: a trigger has no versions of
// its own. This is their registry: listing, creating one, disabling and
// deleting it, each served to a signed-in person
// over `/rpc` (workflow-triggers-rpc.ts). What it may start is decided as
// for any other subject, by a permission of its own (`start` on the workflow), granted
// by an admin, and checked at every start (workflow-starts.ts).
//
// Threat model, and how each is closed:
//
// - A trigger acting as the workflow's owner. Its starts act for the
//   person bound when it was created (`principal_binding`): whoever created
//   it, never the workflow's owner, and only while they are still in the
//   organization; one of Grasp's staff's, only while the organization
//   lets staff in.
// - A trigger starting a version nobody made live. A trigger names its
//   workflow, never a version: each start is of the version live as it
//   is admitted (workflow-starts.ts), so what is published is what every
//   trigger runs, and a run keeps the version it started on. A publish
//   by someone else changes what runs as the trigger's person:
//   allowed, audited for each trigger it affects (`trigger.updated`, by
//   whoever made it live), and its owner told (`triggersFollowing`).
// - Creating a trigger grants it something. Nothing: its creator must
//   build the workflow, and its starts still need a permission an admin
//   grants, naming the workflow it starts. Creating it only asks for that.
// - A trigger nobody may stop: the workflow's builders, and admins, may
//   disable or delete any trigger that starts it; only its owner
//   re-enables it. Only an enabled trigger holding an active `start`
//   grant keeps the workflow from being deleted.
// - A trigger acting for someone who lost access: each start requires its
//   person to still have a role in the workflow (workflow-starts.ts).
// - Learning of a trigger one may not stop: listing shows a workflow's
//   triggers to whoever may disable them (its builders, admins) and
//   anyone else only their own.
// - Triggers piling up: a person has at most the quota limits'
//   `triggerResourcesPerPerson` live triggers.
// - Disabling or deleting it under a start. Every start reads the trigger
//   live and enabled in the statement that admits it, so one admitted
//   after either never lands. Runs already started go on (spec 15.3).
// - A schedule trigger starting what its workflow doesn't take: its input
//   is literal JSON, checked against the live version's input schema when
//   the trigger is created, and by every start against the version it
//   starts (a refusal audited, and after `maxFailedStarts` in a row the
//   schedule stops and its owner is told, workflows/schedule-triggers.ts);
//   its expression and time zone are checked to name a time to come.
//   Nothing in it is evaluated. Its runs start as workflows/schedule-
//   triggers.ts says.
// - A connector trigger hearing a connection its creator may not use: the
//   connection must exist and not be disconnected as it is created, and a
//   personal one must be its creator's own, whom its runs act for. Listing
//   a connection's events for a new trigger checks the same, in the same
//   order (`listConnectionEvents`), and refuses a connection one may not
//   use as one that doesn't exist, so it reveals none.
// - A trigger that no longer hears its event, still shown as granted: a
//   release of its connector changed the event's read action or whether
//   it takes a part of the connection, or dropped the event. Listing
//   triggers compares what each keeps with what its connection reports
//   now (`eventChanged`), never stored; a connection connect didn't
//   answer for is never said to have changed.
// - A connector trigger hearing more than its event, or an event its
//   connection doesn't report. Its event must be one the connection
//   reports as connect says (`ConnectApi.connectionEvents`), naming a
//   part of the connection exactly where the event takes one; the trigger
//   keeps the event's read action as connect reported it, never as its
//   builder said. It hears nothing until an admin grants it that action
//   alone on exactly that connection (and part of it), a grant of its own
//   beside `start` (permissions.ts), which it asks for as it is created,
//   as it does `start`. Its input is a fixed mapping (JSON Pointers into
//   the event, RFC 6901) with literal defaults, never an expression.
//   Its events start runs as workflows/connector-triggers.ts says.
// - An email trigger taking mail meant for another, or mailed by anyone
//   who learned its ID or guessed its name: its address is always `t-`
//   and 128 random bits of its own (`randomEmailAddress`), never derived
//   from its ID (which builders, admins, staff and the audit log see) or
//   from the name its builder gave it, which is only its label; shown
//   only to whoever may see the trigger, never audited or logged. It is
//   one trigger's (its unique index), and never changed while the trigger
//   lives, so forwarding rules to it keep working: deleting the trigger
//   gives it up, and making another is how it changes. Its input is a
//   fixed mapping as a connector trigger's is.
//   Its mail starts runs as workflows/inbound-email.ts says.
// - A webhook trigger started by an outside system nobody approved: it
//   starts on the events of one event source (event-sources.ts), which
//   only an admin creates, and of one type; the source must be live as
//   the trigger is created, and its request for `start` names both, so
//   the admin granting it knows what starts the workflow. Anyone who may
//   build may start a workflow on a source's events; nothing starts until
//   that grant. Its events start runs as workflows/source-events.ts says.

/** What a trigger keeps of its configuration, by kind. */
interface KindFields {
  eventType: string | null;
  eventAction: string | null;
  eventDescription: string | null;
  scheduleCron: string | null;
  scheduleTimeZone: string | null;
  scheduleInput: string | null;
  connectionId: string | null;
  connectionResource: string | null;
  inputMapping: string | null;
  eventSourceId: string | null;
  /** An email trigger's name, its label. */
  label: string | null;
}

const noKindFields: KindFields = {
  eventType: null,
  eventAction: null,
  eventDescription: null,
  scheduleCron: null,
  scheduleTimeZone: null,
  scheduleInput: null,
  connectionId: null,
  connectionResource: null,
  inputMapping: null,
  eventSourceId: null,
  label: null,
};

const invalid = (issue: string) =>
  workflowResourceErrors.create("workflow.resource_invalid", {
    issues: [issue],
  });

/**
 * When the schedule `cron` in `timeZone` next starts a run after `after`:
 * a time that the spring change skips is skipped (spec 15.2).
 */
export const nextOccurrence = (
  cron: string,
  timeZone: string,
  after: Date
): Date | undefined => nextScheduledRun({ cron, timeZone }, after, "skip");

/**
 * `input` as version `version` of workflow `workflowId` (its live one)
 * takes it, as canonical JSON; `workflow.resource_invalid` with the
 * issues otherwise. Every start checks it again, against the version it
 * starts.
 */
const scheduleInputFor = async (
  env: Env,
  workflowId: string,
  version: number,
  input: unknown
): Promise<string> => {
  const { inputDescriptor } = await liveVersionOf(env, workflowId, version);
  try {
    return acceptedInput(inputDescriptor, input, "config.input");
  } catch (error) {
    if (isExpectedError(error)) {
      // What the version's contract said of each field (its path and the
      // contract's words, never a value); an input that isn't JSON at all
      // has none.
      throw workflowResourceErrors.create("workflow.resource_invalid", {
        issues: error.details?.issues ?? [
          "config.input: Not an input the workflow takes.",
        ],
      });
    }
    throw error;
  }
};

/**
 * Checks that `principal` may have a connector trigger hear connection
 * `connectionId`: it exists in connect, isn't disconnected, and, if
 * personal, is their own, whom the trigger's runs act for. One that
 * doesn't exist is refused as one they may not use, so the refusal says
 * nothing of connections they can't see. Creating a connector trigger
 * and listing a connection's events for one (`listConnectionEvents`)
 * both check it here, so the list never offers what creation refuses.
 */
const requireUsableConnection = async (
  env: Env,
  connectionId: string,
  principal: string
): Promise<void> => {
  const [owner] = await env.CONNECT.connectionOwners([connectionId]);
  if (
    owner === undefined ||
    owner.status === "disconnected" ||
    (owner.ownerUserId !== null && owner.ownerUserId !== principal)
  ) {
    throw invalid(
      "config.connection: Not a connection you may use: it must be connected, and a personal one your own."
    );
  }
};

/**
 * Whether a trigger naming `part` of its connection (null: the whole of
 * it) fits an event taking one as `resource` says, as connect listens
 * (`mayListen` in connect's events.ts): a part exactly where the event
 * takes one.
 */
const fitsPart = (
  resource: ConnectionEvent["resource"],
  part: string | null
): boolean => (part === null ? resource !== "required" : resource !== "none");

/**
 * A connector trigger's fields, from its `config`, checked: its connection
 * must be one `principal` may use (`requireUsableConnection`); its event
 * must be one the connection reports, naming a part of the connection
 * exactly where the event takes one, and one connect listens on for it
 * (`ConnectApi.listensOn`). It keeps the event's read action and
 * description as the connection reports them.
 */
const connectorFieldsOf = async (
  env: Env,
  { connection, event, input }: ConnectorTriggerConfig,
  principal: string
): Promise<KindFields> => {
  await requireUsableConnection(env, connection.connectionId, principal);
  const reported = await env.CONNECT.connectionEvents(connection.connectionId);
  const heard = reported.find(({ type }) => type === event);
  if (heard === undefined) {
    throw invalid("config.event: Not an event this connection reports.");
  }
  if (!fitsPart(heard.resource, connection.resource ?? null)) {
    throw invalid(
      heard.resource === "none"
        ? "config.connection.resource: This event is of the whole connection: name no part of it."
        : "config.connection.resource: This event needs a part of the connection, such as a mailbox or a drive."
    );
  }
  // What part an event comes from is connect's to say (a mailbox, a
  // drive): a trigger on one it would never listen on never starts.
  if (
    !(await env.CONNECT.listensOn(
      connection.connectionId,
      event,
      connection.resource ?? null
    ))
  ) {
    throw invalid(
      "config.connection.resource: This event doesn't come from this part of the connection."
    );
  }
  return {
    ...noKindFields,
    eventType: event,
    eventAction: heard.action,
    eventDescription: heard.description,
    connectionId: connection.connectionId,
    connectionResource: connection.resource ?? null,
    inputMapping: canonicalJson(input),
  };
};

/**
 * A webhook trigger's fields, from its `config`, checked: its source must
 * be live.
 */
const webhookFieldsOf = async (
  env: Env,
  { source, type }: WebhookTriggerConfig
): Promise<KindFields> => {
  const live = await drizzle(env.DB)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(and(eq(eventSources.id, source), isNull(eventSources.deletedAt)))
    .get();
  if (live === undefined) {
    throw invalid("config.source: Not a source of this workspace.");
  }
  return { ...noKindFields, eventType: type, eventSourceId: live.id };
};

/**
 * What trigger `created` keeps of its configuration, checked
 * (`workflow.resource_invalid`): a schedule trigger's schedule and input,
 * accepted by version `version` of workflow `workflowId`, its live one,
 * with its first occurrence after `now` (`firstAt`); a connector trigger's
 * connection, event and mapping, for `principal`; a webhook trigger's
 * source and type; an email trigger's mapping and name.
 */
const kindFieldsOf = async (
  env: Env,
  created: CheckedTriggerCreate,
  workflowId: string,
  version: number,
  principal: string,
  now: Date
): Promise<{ fields: KindFields; firstAt?: Date }> => {
  switch (created.kind) {
    case "connector": {
      return {
        fields: await connectorFieldsOf(env, created.config, principal),
      };
    }
    case "webhook": {
      return { fields: await webhookFieldsOf(env, created.config) };
    }
    case "email": {
      const { input, name } = created.config;
      return {
        fields: {
          ...noKindFields,
          inputMapping: canonicalJson(input),
          label: name ?? null,
        },
      };
    }
    case "schedule": {
      const { schedule, input } = created.config;
      const firstAt = nextOccurrence(schedule.cron, schedule.timeZone, now);
      if (firstAt === undefined) {
        throw invalid(
          "config.schedule: Not five cron fields in a known time zone that name a time to come."
        );
      }
      return {
        fields: {
          ...noKindFields,
          scheduleCron: schedule.cron,
          scheduleTimeZone: schedule.timeZone,
          scheduleInput: await scheduleInputFor(
            env,
            workflowId,
            version,
            input
          ),
        },
        firstAt,
      };
    }
    default: {
      return created satisfies never;
    }
  }
};

const jsonSchema = z.json();

/** The canonical JSON a trigger keeps, read back. */
const keptJson = (text: string) => jsonSchema.parse(JSON.parse(text));

/** The input mapping a trigger keeps (canonical JSON), read back. */
const keptMapping = (text: string): InputMapping =>
  inputMappingSchema.parse(JSON.parse(text));

/**
 * A trigger's configuration as it was created, in its kind's schema, from
 * the fields it keeps (`TriggerConfig`). An email trigger's address is
 * served as its `address`, not in here.
 */
const configOf = (row: KindFields & { kind: TriggerKind }): TriggerConfig => {
  switch (row.kind) {
    case "connector": {
      return {
        kind: row.kind,
        config:
          row.connectionId === null ||
          row.eventType === null ||
          row.inputMapping === null
            ? null
            : {
                connection: {
                  connectionId: connectionIdSchema.parse(row.connectionId),
                  ...(row.connectionResource === null
                    ? {}
                    : { resource: row.connectionResource }),
                },
                event: row.eventType,
                input: keptMapping(row.inputMapping),
              },
      };
    }
    case "webhook": {
      return {
        kind: row.kind,
        config:
          row.eventSourceId === null || row.eventType === null
            ? null
            : { source: row.eventSourceId, type: row.eventType },
      };
    }
    case "schedule": {
      return {
        kind: row.kind,
        config:
          row.scheduleCron === null ||
          row.scheduleTimeZone === null ||
          row.scheduleInput === null
            ? null
            : {
                schedule: {
                  cron: row.scheduleCron,
                  timeZone: row.scheduleTimeZone,
                },
                input: keptJson(row.scheduleInput),
                missedOccurrences: "coalesce",
              },
      };
    }
    case "email": {
      return {
        kind: row.kind,
        config:
          row.inputMapping === null
            ? null
            : {
                input: keptMapping(row.inputMapping),
                ...(row.label === null ? {} : { name: row.label }),
              },
      };
    }
    default: {
      return row.kind satisfies never;
    }
  }
};

/** A trigger, as its registry answers it. */
export interface TriggerResource {
  id: TriggerId;
  kind: TriggerKind;
  owner: string;
  workflowId: string;
  principal: string;
  enabled: boolean;
}

const unavailable = () =>
  workflowResourceErrors.create("workflow.trigger_unavailable");

const entry = (
  by: Acting,
  action: string,
  id: string,
  detail: AuditEntry["detail"] = {}
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: "trigger", id },
  detail,
});

/**
 * Why creating a trigger failed with `error`, as its creator is told: over
 * the cap, its workflow gone, or `error` itself.
 */
const creationRefusal = (error: unknown): unknown => {
  if (notNullFailed(error, "trigger_resources.id")) {
    return workflowResourceErrors.create("workflow.trigger_limit");
  }
  if (notNullFailed(error, "trigger_resources.workflow_resource_id")) {
    return workflowResourceErrors.create("workflow.resource_unavailable");
  }
  return error;
};

/**
 * Workflow `workflowId`, with the version a trigger would start, if `by`
 * builds it: creating a trigger and listing a connection's events for one
 * both check it here, after `requireBuilder`, so neither offers what
 * the other refuses. One never published has no
 * version to start (`workflow.version_not_found`).
 */
const requireTriggerWorkflow = async (
  env: Env,
  by: Acting,
  workflowId: unknown
) => {
  const workflow = await requireWorkflowRole(env, by, workflowId, "builder");
  const version = workflow.currentVersion;
  if (version === null) {
    throw workflowResourceErrors.create("workflow.version_not_found");
  }
  return { workflow, version };
};

/**
 * Creates a trigger of `input.kind` that starts workflow
 * `input.workflowId`, at the version live as each run starts, acting for
 * `by`, who must build the workflow; one never published has no version to
 * start (`workflow.version_not_found`). It may start nothing until an admin grants it
 * `start` on the workflow, which it asks for as it is created, in the same
 * batch (`triggerRequests`); a connector trigger hears nothing until an
 * admin grants it its event's read on its connection, which it asks for
 * beside it. A person has at most the quota limits'
 * `triggerResourcesPerPerson` live triggers (`workflow.trigger_limit`),
 * counted in the insert; the workflow must be live as it lands. One a
 * Grasp staff member adds runs as them while the organization lets staff
 * in (each start checks it), its runs on record as staff.
 */
export const createTriggerResource = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<TriggerResource> => {
  requireBuilder(by);
  const created = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowTriggerCreateSchema,
    input
  );
  const { kind } = created;
  const { workflow, version } = await requireTriggerWorkflow(
    env,
    by,
    created.workflowId
  );
  const now = new Date();
  const { fields, firstAt } = await kindFieldsOf(
    env,
    created,
    workflow.id,
    version,
    by.userId,
    now
  );
  const id = triggerIdSchema.parse(crypto.randomUUID());
  // Of the configuration as it is kept, so equal ones hash alike, however
  // each was sent (a mapping's defaults left out, a name before its trim).
  const configHash = await sha256Hex(
    canonicalJson(configOf({ kind, ...fields }).config)
  );
  const cap = quotaLimits(env).triggerResourcesPerPerson;
  const db = drizzle(env.DB);
  const asked = triggerRequests(
    by,
    id,
    workflow.id,
    fields.connectionId === null || fields.eventAction === null
      ? undefined
      : {
          connection: {
            connectionId: fields.connectionId,
            ...(fields.connectionResource === null
              ? {}
              : { resource: fields.connectionResource }),
          },
          action: fields.eventAction,
        }
  );
  const batch = auditedBatch(env, db, [
    db.insert(triggerResources).values({
      // Only while `by` is under the cap, counted in this statement:
      // otherwise NULL, which fails the batch.
      id: sql`(SELECT ${id} WHERE (SELECT COUNT(*) FROM trigger_resources
        WHERE owner_id = ${by.userId} AND deleted_at IS NULL) < ${cap})`,
      ownerId: by.userId,
      kind,
      enabled: true,
      createdAt: now,
      // Always one of its own, never its name (email-addresses.ts).
      emailAddress: kind === "email" ? randomEmailAddress() : null,
      // Only while the workflow is live: otherwise NULL, which fails the
      // batch, so a deletion and a new trigger never both land.
      workflowResourceId: sql`(SELECT id FROM workflow_resources
        WHERE id = ${workflow.id} AND deleted_at IS NULL)`,
      configHash,
      principalBinding: by.userId,
      ...fields,
    }),
    // A schedule trigger's first occurrence: the next after now.
    ...(firstAt === undefined
      ? []
      : [
          db.insert(triggerSchedules).values({
            triggerId: id,
            nextAt: firstAt,
            failedStarts: 0,
          }),
        ]),
    outboxed(
      db,
      entry(by, "trigger.created", id, {
        kind,
        workflowId: workflow.id,
        configHash,
        // Its name is no secret; its address is never audited.
        ...(fields.label === null ? {} : { name: fields.label }),
      })
    ),
    // Asked for as it lands, so the trigger never waits on a request
    // nobody made: an admin sees them with the others.
    ...asked.rows.map((row) => db.insert(permissions).values(row)),
    ...asked.entries.map((each) => outboxed(db, each)),
  ]);
  try {
    await batch;
  } catch (error) {
    throw creationRefusal(error);
  }
  return {
    id,
    kind,
    owner: by.userId,
    workflowId: workflow.id,
    principal: by.userId,
    enabled: true,
  };
};

/**
 * The events connection `connectionId` reports, for `by` to create a
 * connector trigger of workflow `workflowId` on: checked as creating one
 * is, in the same order and by the same code (`requireTriggerWorkflow`,
 * `requireUsableConnection`),
 * so it lists exactly what `by` could create a trigger for, and refuses
 * a connection they may not use as one that doesn't exist.
 */
export const listConnectionEvents = async (
  env: Env,
  by: Acting,
  workflowId: unknown,
  connectionId: unknown
): Promise<ConnectionEvent[]> => {
  requireBuilder(by);
  await requireTriggerWorkflow(env, by, workflowId);
  const connection = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    connectionIdSchema,
    connectionId
  );
  await requireUsableConnection(env, connection, by.userId);
  return await env.CONNECT.connectionEvents(connection);
};

/**
 * The live trigger `id`, if `by` may act on it as `as` says: to `manage`
 * it (see it, disable or delete it), its owner, an admin, or a builder of
 * the workflow it starts, so no trigger keeps a workflow's builders from
 * stopping it; to `own` it (enable it again), its owner alone, whose
 * person it acts for, and only while they still build the workflow, read
 * now, as creating one needs: an owner demoted or unshared can't undo a
 * builder's disable. Anyone else gets `workflow.trigger_unavailable`, as
 * for one that doesn't exist.
 */
export const requireTriggerManager = async (
  env: Env,
  by: Acting,
  id: unknown,
  as: "manage" | "own" = "manage"
): Promise<TriggerResource> => {
  const parsed = triggerIdSchema.safeParse(id);
  if (!parsed.success) {
    throw unavailable();
  }
  const row = await drizzle(env.DB)
    .select({
      kind: triggerResources.kind,
      owner: triggerResources.ownerId,
      enabled: triggerResources.enabled,
      workflowId: triggerResources.workflowResourceId,
      principal: triggerResources.principalBinding,
    })
    .from(triggerResources)
    .where(
      and(
        eq(triggerResources.id, parsed.data),
        isNull(triggerResources.deletedAt)
      )
    )
    .get();
  if (row === undefined) {
    throw unavailable();
  }
  if (as === "own") {
    if (row.owner !== by.userId) {
      throw unavailable();
    }
    requireBuilder(by);
    await requireWorkflowRole(env, by, row.workflowId, "builder");
    return { id: parsed.data, ...row };
  }
  if (row.owner === by.userId) {
    return { id: parsed.data, ...row };
  }
  if (isAdmin(by.role)) {
    return { id: parsed.data, ...row };
  }
  try {
    await requireWorkflowRole(env, by, row.workflowId, "builder");
  } catch (error) {
    if (isExpectedError(error)) {
      throw unavailable();
    }
    throw error;
  }
  return { id: parsed.data, ...row };
};

/** Trigger `id`'s schedule, if it has one. */
const scheduleOf = async (
  env: Env,
  id: string
): Promise<{ cron: string; timeZone: string; input: string } | undefined> => {
  const row = await drizzle(env.DB)
    .select({
      cron: triggerResources.scheduleCron,
      timeZone: triggerResources.scheduleTimeZone,
      input: triggerResources.scheduleInput,
    })
    .from(triggerResources)
    .where(eq(triggerResources.id, id))
    .get();
  if (
    row === undefined ||
    row.cron === null ||
    row.timeZone === null ||
    row.input === null
  ) {
    return undefined;
  }
  return { cron: row.cron, timeZone: row.timeZone, input: row.input };
};

/**
 * What tells of workflow `workflowId`'s version `version` going live
 * over `previous`, made live by `by` (workflow-publish.ts): its live
 * triggers, enabled or not, start it from then on, so each is audited
 * (`trigger.updated`, by `by`, with the version and the one before), and
 * each owner other than `by`, whose person those triggers act for, is told
 * (`triggerWorkflowNoticed`). Written by the statements answered, each only
 * while `live` (SQL) holds, in the batch that makes the version live; a
 * try of the batch again after one that landed audits nothing twice.
 */
export const triggersFollowing = async (
  env: Env,
  by: Acting,
  workflowId: string,
  { version, previous }: { version: number; previous: number | null },
  live: SQL
) => {
  const db = drizzle(env.DB);
  const following = await db
    .select({
      id: triggerResources.id,
      owner: triggerResources.ownerId,
    })
    .from(triggerResources)
    .where(
      and(
        isNull(triggerResources.deletedAt),
        eq(triggerResources.workflowResourceId, workflowId)
      )
    )
    .orderBy(asc(triggerResources.id))
    .all();
  const told = new Map<string, string>();
  for (const { id, owner } of following) {
    if (owner !== by.userId && !told.has(owner)) {
      told.set(owner, id);
    }
  }
  return [
    ...following.map(({ id }) => {
      const event = createAuditEvent(
        entry(by, "trigger.updated", id, {
          workflowVersion: version,
          previous,
        }),
        "core"
      );
      return outboxedEventWhere(
        db,
        event,
        sql`${live} AND NOT ${storedEvent(event.id)}`
      );
    }),
    ...[...told].map(([owner, triggerId]) =>
      triggerWorkflowNoticed(env, db, {
        triggerId,
        workflowId,
        personId: owner,
        recorded: live,
      })
    ),
  ];
};

/**
 * Disables trigger `id` for `by`, who manages it, or enables it again for
 * its owner: disabled, it starts nothing more; runs it started go on. A
 * schedule trigger enabled again goes on from its next occurrence after
 * now: the ones it missed while disabled start nothing. Enabling one that
 * is enabled but whose schedule stopped (workflows/schedule-triggers.ts)
 * starts its schedule again, the same way, audited
 * (`trigger.schedule.restarted`).
 */
export const setTriggerEnabled = async (
  env: Env,
  by: Acting,
  id: unknown,
  wanted: unknown
): Promise<void> => {
  // Over `/rpc` anything may arrive: only a boolean says which way, and
  // which of the two checks applies.
  const enabled = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    z.boolean(),
    wanted
  );
  const trigger = await requireTriggerManager(
    env,
    by,
    id,
    enabled ? "own" : "manage"
  );
  const schedule =
    enabled && trigger.kind === "schedule"
      ? await scheduleOf(env, trigger.id)
      : undefined;
  const db = drizzle(env.DB);
  // Each statement only while the trigger is live as it runs: one deleted
  // since the check above (alone, or with its workflow) is left as it is.
  const live = and(
    eq(triggerResources.id, trigger.id),
    isNull(triggerResources.deletedAt)
  );
  const toggled = [
    db
      .update(triggerResources)
      .set({ enabled })
      .where(and(live, eq(triggerResources.enabled, !enabled))),
    outboxedIfChanged(
      db,
      entry(by, enabled ? "trigger.enabled" : "trigger.disabled", trigger.id)
    ),
  ] as const;
  /** Refuses as for a trigger that isn't there, once it is gone. */
  const requireStillLive = async (): Promise<void> => {
    const now = await db
      .select({ id: triggerResources.id })
      .from(triggerResources)
      .where(live)
      .get();
    if (now === undefined) {
      throw unavailable();
    }
  };
  if (schedule === undefined) {
    await auditedBatch(env, db, toggled);
    await requireStillLive();
    return;
  }
  await auditedBatch(env, db, [
    // Before the trigger's own change, while it is still disabled, so
    // enabling one already enabled moves no occurrence on, unless its
    // schedule stopped.
    db
      .update(triggerSchedules)
      .set({
        nextAt:
          nextOccurrence(schedule.cron, schedule.timeZone, new Date()) ?? null,
        failedStarts: 0,
        attempts: 0,
        lastAttemptAt: null,
      })
      .where(
        and(
          eq(triggerSchedules.triggerId, trigger.id),
          sql`EXISTS (SELECT 1 FROM trigger_resources
            WHERE id = ${trigger.id} AND deleted_at IS NULL
              AND (enabled = 0 OR ${triggerSchedules.nextAt} IS NULL))`
        )
      ),
    // Only for one already enabled: enabling a disabled one is audited
    // as that.
    outboxedWhere(
      db,
      entry(by, "trigger.schedule.restarted", trigger.id),
      sql`changes() > 0 AND EXISTS (SELECT 1 FROM trigger_resources
        WHERE id = ${trigger.id} AND enabled = 1 AND deleted_at IS NULL)`
    ),
    ...toggled,
  ]);
  await requireStillLive();
};

/**
 * Deletes trigger `id` for `by`, who manages it, as every trigger goes
 * (triggers-deleted.ts), audited once it landed.
 */
export const deleteTriggerResource = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<void> => {
  const trigger = await requireTriggerManager(env, by, id);
  const db = drizzle(env.DB);
  const { deleted, revoked } = triggersDeleted(
    db,
    by,
    eq(triggerResources.id, trigger.id)
  );
  await auditedBatch(env, db, [
    deleted,
    outboxedIfChanged(db, entry(by, "trigger.deleted", trigger.id)),
    ...revoked,
  ]);
};

/** What a trigger keeps, as `triggersWhere` reads it. */
interface TriggerRow extends KindFields {
  id: string;
  kind: TriggerKind;
  owner: string;
  enabled: boolean;
  createdAt: Date;
  workflowId: string;
  principal: string;
  emailAddress: string | null;
  sourceName: string | null;
  sourceDeletedAt: Date | null;
  nextAt: Date | null;
  failedStarts: number | null;
  start: string | null;
  events: string | null;
}

/** The source a webhook trigger starts on, as its row names it. */
const sourceOf = (row: {
  eventSourceId: string | null;
  sourceName: string | null;
  sourceDeletedAt: Date | null;
}): TriggerSource | null =>
  row.eventSourceId === null || row.sourceName === null
    ? null
    : {
        id: row.eventSourceId,
        name: row.sourceName,
        deleted: row.sourceDeletedAt !== null,
      };

/** What a workflow's listing carries of a trigger (`ListedTrigger`). */
const listedOf = (row: TriggerRow): ListedTrigger => ({
  ...configOf(row),
  nextAt: row.kind === "schedule" ? (row.nextAt?.toISOString() ?? null) : null,
  source: sourceOf(row),
  // Stopped by its own failing starts (workflows/schedule-triggers.ts):
  // no next time, after `maxFailedStarts` in a row.
  stopped:
    row.kind === "schedule" &&
    row.nextAt === null &&
    (row.failedStarts ?? 0) >= maxFailedStarts,
  start: permissionStatusSchema.nullable().parse(row.start),
  events: permissionStatusSchema.nullable().parse(row.events),
});

const viewOf = (row: TriggerRow, eventChanged: boolean): WorkflowTrigger => ({
  ...listedOf(row),
  id: row.id,
  owner: row.owner,
  workflowId: row.workflowId,
  principal: row.principal,
  enabled: row.enabled,
  createdAt: row.createdAt.toISOString(),
  address: row.emailAddress,
  eventAction: row.eventAction,
  eventDescription: row.eventDescription,
  eventChanged,
});

/**
 * Where a trigger's permission on `object` (of `objectType`, and matching
 * `also`) allowing `action` stands, as SQL for a query of
 * `trigger_resources`: of
 * its permissions for it, an active one first, then a requested one, then
 * a revoked one; NULL if none.
 */
const heldStatusSql = (
  objectType: "workflow" | "connection",
  object: SQL,
  action: SQL,
  also: SQL = sql``
) => sql<string | null>`(SELECT ${permissions.status}
  FROM ${permissions}
  WHERE ${permissions.subjectType} = 'trigger'
    AND ${permissions.subjectId} = ${triggerResources.id}
    AND ${permissions.objectType} = ${objectType}
    AND ${permissions.objectId} = ${object}${also}
    AND EXISTS (SELECT 1 FROM json_each(${permissions.actions}) WHERE value = ${action})
  ORDER BY CASE ${permissions.status}
    WHEN 'active' THEN 0 WHEN 'requested' THEN 1 ELSE 2 END
  LIMIT 1)`;

// A publish can change where data goes. Keep a schedule due and stop
// listening for events while a fixed connector awaits its version review.
export const connectorApprovalsReady = (): SQL => sql`NOT EXISTS (
  SELECT 1 FROM workflow_resources AS wf JOIN ${sdkResourceBindings}
    ON ${sdkResourceBindings.resourceId} = wf.id AND ${sdkResourceBindings.resourceVersion} = wf.current_version
  LEFT JOIN ${bindingApprovals} ON ${servesRecordedBinding("workflow")}
  WHERE wf.id = ${triggerResources.workflowResourceId}
    AND ${sdkResourceBindings.kind} = 'connector' AND ${bindingApprovals.id} IS NULL
)`;

/** Where a trigger's `start` on the workflow it starts stands (`heldStatusSql`). */
export const startStatusSql = heldStatusSql(
  "workflow",
  sql`${triggerResources.workflowResourceId}`,
  sql`'start'`
);

/**
 * Where a connector trigger's read of its event on the connection and part
 * it names stands (`heldStatusSql`); NULL for any other
 * kind, which names no connection.
 */
const eventsStatusSql = heldStatusSql(
  "connection",
  sql`${triggerResources.connectionId}`,
  sql`${triggerResources.eventAction}`,
  sql` AND ${permissions.resource} IS ${triggerResources.connectionResource}`
);

/**
 * The events each of `connectionIds` reports now, by connection, as
 * connect lists them (`ConnectApi.connectionEvents`), one call each, side
 * by side: none for one connect didn't answer for, so a trigger on it is
 * never said to hear nothing because connect couldn't say.
 */
const reportedEvents = async (
  env: Env,
  connectionIds: readonly string[]
): Promise<Map<string, ConnectionEvent[]>> => {
  const read = await Promise.all(
    [...new Set(connectionIds)].map(async (id) => {
      try {
        return [[id, await env.CONNECT.connectionEvents(id)] as const];
      } catch (error) {
        log.warn("trigger.connection_events_unread", {
          connection: id,
          ...errorFields(error),
        });
        return [];
      }
    })
  );
  return new Map(read.flat());
};

/** The rows of the live triggers `where` finds, oldest first. */
const triggerRowsWhere = async (
  env: Env,
  where: SQL | undefined
): Promise<TriggerRow[]> =>
  await drizzle(env.DB)
    .select({
      id: triggerResources.id,
      kind: triggerResources.kind,
      owner: triggerResources.ownerId,
      enabled: triggerResources.enabled,
      createdAt: triggerResources.createdAt,
      workflowId: triggerResources.workflowResourceId,
      principal: triggerResources.principalBinding,
      emailAddress: triggerResources.emailAddress,
      eventType: triggerResources.eventType,
      eventAction: triggerResources.eventAction,
      eventDescription: triggerResources.eventDescription,
      scheduleCron: triggerResources.scheduleCron,
      scheduleTimeZone: triggerResources.scheduleTimeZone,
      scheduleInput: triggerResources.scheduleInput,
      connectionId: triggerResources.connectionId,
      connectionResource: triggerResources.connectionResource,
      inputMapping: triggerResources.inputMapping,
      eventSourceId: triggerResources.eventSourceId,
      label: triggerResources.label,
      sourceName: eventSources.name,
      sourceDeletedAt: eventSources.deletedAt,
      nextAt: triggerSchedules.nextAt,
      failedStarts: triggerSchedules.failedStarts,
      start: startStatusSql,
      events: eventsStatusSql,
    })
    .from(triggerResources)
    .leftJoin(
      triggerSchedules,
      eq(triggerSchedules.triggerId, triggerResources.id)
    )
    .leftJoin(eventSources, eq(eventSources.id, triggerResources.eventSourceId))
    .where(and(isNull(triggerResources.deletedAt), where))
    .orderBy(asc(triggerResources.createdAt), asc(triggerResources.id))
    .all();

/** The live triggers `where` finds, oldest first. */
const triggersWhere = async (
  env: Env,
  where: SQL | undefined
): Promise<WorkflowTrigger[]> => {
  const rows = await triggerRowsWhere(env, where);
  const reported = await reportedEvents(
    env,
    rows.flatMap(({ kind, connectionId }) =>
      kind === "connector" && connectionId !== null ? [connectionId] : []
    )
  );
  return rows.map((row) => {
    const events =
      row.connectionId === null ? undefined : reported.get(row.connectionId);
    const heard = events?.find(({ type }) => type === row.eventType);
    return viewOf(
      row,
      // Unknown, as connect didn't answer, is never said to be changed.
      events !== undefined &&
        (heard === undefined ||
          heard.action !== row.eventAction ||
          !fitsPart(heard.resource, row.connectionResource))
    );
  });
};

/**
 * What each of the live triggers `ids` is (`TriggerSummary`), by ID, for
 * the permissions they hold as listed to whoever may see them
 * (permissions-open.ts): one read, however many. A trigger deleted since
 * has none.
 */
export const triggerSummaries = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, TriggerSummary>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({
      id: triggerResources.id,
      kind: triggerResources.kind,
      cron: triggerResources.scheduleCron,
      timeZone: triggerResources.scheduleTimeZone,
      event: triggerResources.eventType,
      eventAction: triggerResources.eventAction,
      eventDescription: triggerResources.eventDescription,
      connectionId: triggerResources.connectionId,
      resource: triggerResources.connectionResource,
      eventSourceId: triggerResources.eventSourceId,
      sourceName: eventSources.name,
      sourceDeletedAt: eventSources.deletedAt,
    })
    .from(triggerResources)
    .leftJoin(eventSources, eq(eventSources.id, triggerResources.eventSourceId))
    .where(
      and(
        inList(triggerResources.id, [...new Set(ids)]),
        isNull(triggerResources.deletedAt)
      )
    )
    .all();
  return new Map(
    rows.map((row): [string, TriggerSummary] => [
      row.id,
      {
        kind: row.kind,
        schedule:
          row.cron === null || row.timeZone === null
            ? null
            : { cron: row.cron, timeZone: row.timeZone },
        event: row.event,
        connection:
          row.connectionId === null
            ? null
            : { connectionId: row.connectionId, resource: row.resource },
        source: sourceOf(row),
        eventAction: row.eventAction,
        eventDescription: row.eventDescription,
      },
    ])
  );
};

/**
 * The live webhook triggers on event source `sourceId`,
 * oldest first, each with the workflow it starts: every one, as only an
 * admin sees them, so whoever calls decides who asks
 * (`sendTestEvent`, workflows/source-events.ts).
 */
export const triggersOnSource = async (
  env: Env,
  sourceId: string
): Promise<EventSourceTrigger[]> => {
  const rows = await drizzle(env.DB)
    .select({
      id: triggerResources.id,
      type: triggerResources.eventType,
      enabled: triggerResources.enabled,
      start: startStatusSql,
      workflowId: workflowResources.id,
      workflowName: workflowResources.name,
    })
    .from(triggerResources)
    // For its workflow's name: a live trigger's workflow is live, as a
    // workflow's triggers go with it (triggers-deleted.ts).
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, triggerResources.workflowResourceId)
    )
    .where(
      and(
        eq(triggerResources.kind, "webhook"),
        eq(triggerResources.eventSourceId, sourceId),
        isNull(triggerResources.deletedAt)
      )
    )
    .orderBy(asc(triggerResources.createdAt), asc(triggerResources.id))
    .all();
  return rows.map((row) => ({
    id: row.id,
    type: row.type ?? "",
    enabled: row.enabled,
    start: permissionStatusSchema.nullable().parse(row.start),
    workflow: { id: row.workflowId, name: row.workflowName },
  }));
};

/** Live trigger `id`, as anyone who may manage it (`requireTriggerManager`) sees it. */
export const workflowTrigger = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowTrigger> => {
  const trigger = await requireTriggerManager(env, by, id);
  const [view] = await triggersWhere(env, eq(triggerResources.id, trigger.id));
  if (view === undefined) {
    throw unavailable();
  }
  return view;
};

/**
 * The enabled triggers of each of `workflows` (as listed to a reader, with
 * the reader's `role`) whose triggers the reader manages, oldest first, by
 * workflow, as their listing carries them
 * (`ListedWorkflowResource.triggers`), in one read. A reader manages them
 * where they build the workflow, as an admin builds every one: whom
 * `listWorkflowTriggers` lists all of them to. A workflow they don't
 * manage has no entry; one they do with no enabled trigger, an empty list.
 */
export const enabledTriggersOf = async (
  env: Env,
  workflows: readonly Pick<WorkflowResource, "id" | "role">[]
): Promise<Map<string, ListedTrigger[]>> => {
  const managed = workflows.flatMap(({ id, role }) =>
    role === "builder" ? [id] : []
  );
  if (managed.length === 0) {
    return new Map();
  }
  const rows = await triggerRowsWhere(
    env,
    and(
      inList(triggerResources.workflowResourceId, managed),
      eq(triggerResources.enabled, true)
    )
  );
  const listed = new Map(
    managed.map((id): [string, ListedTrigger[]] => [id, []])
  );
  for (const row of rows) {
    listed.get(row.workflowId)?.push(listedOf(row));
  }
  return listed;
};

/**
 * The live triggers that start workflow `workflowId`, for `by`: every one
 * for the organization's admins and the workflow's builders, who may
 * disable any of them; `by`'s own for anyone else, so nobody learns of a
 * trigger they may not manage.
 */
export const listWorkflowTriggers = async (
  env: Env,
  by: Acting,
  workflowId: unknown
): Promise<WorkflowTrigger[]> => {
  const id = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    z.string().min(1).max(128),
    workflowId
  );
  const ofWorkflow = eq(triggerResources.workflowResourceId, id);
  if (isAdmin(by.role)) {
    return await triggersWhere(env, ofWorkflow);
  }
  try {
    await requireWorkflowRole(env, by, id, "builder");
  } catch (error) {
    if (isExpectedError(error)) {
      return await triggersWhere(
        env,
        and(ofWorkflow, eq(triggerResources.ownerId, by.userId))
      );
    }
    throw error;
  }
  return await triggersWhere(env, ofWorkflow);
};

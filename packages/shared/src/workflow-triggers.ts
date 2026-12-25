import { z } from "zod";

import type { ConnectionEvent } from "./connect.ts";
import {
  connectionIdSchema,
  identifierSchema,
  workflowResourceIdSchema,
} from "./ids.ts";
import type { Json } from "./json.ts";
import { jsonPointerPattern, valueAtPointer } from "./json.ts";
import type { PermissionRequest, PermissionStatus } from "./permissions.ts";
import { workflowEventTypeSchema } from "./workflow-resources.ts";
import { eventTypeSchema } from "./workflows.ts";

// An independent workflow's triggers (platform specification 15, 24), as
// the session's `workflowResources.triggers` serves them: each a resource
// of its own that starts one workflow on its own, at the version live as
// it starts, acting for the person who created it. Who may do what, and why, is in
// core's trigger-resources.ts.

/** The kinds of trigger: what each is started by. */
export const triggerKinds = [
  "connector",
  "webhook",
  "schedule",
  "email",
] as const;

export type TriggerKind = (typeof triggerKinds)[number];

/**
 * A schedule trigger's configuration (spec 15.1, 15.2): when it starts its
 * workflow, a five-field cron expression read in an IANA time zone; the
 * literal input each run starts with; and what it does about occurrences
 * missed while nothing ran, which is to start one run for them all
 * (`coalesce`, the only choice).
 */
export const scheduleTriggerConfigSchema = z.strictObject({
  schedule: z.strictObject({
    cron: z.string().min(1).max(256),
    timeZone: z.string().min(1).max(64),
  }),
  input: z.json(),
  missedOccurrences: z.literal("coalesce"),
});

export type ScheduleTriggerConfig = z.output<
  typeof scheduleTriggerConfigSchema
>;

/** Most input fields a connector trigger's mapping names. */
const maxMappedFields = 50;

const inputFieldSchema = z.string().min(1).max(128);

/**
 * How a connector trigger's event becomes its run's input (spec 15.2):
 * each input field from a JSON Pointer into the event (RFC 6901; `/id`,
 * `/payload/subject`), and literal defaults for fields the event lacks.
 * Nothing in it is evaluated.
 */
export const inputMappingSchema = z.strictObject({
  fields: z
    .record(
      inputFieldSchema,
      z.string().max(512).regex(jsonPointerPattern, "Not a JSON Pointer")
    )
    .refine((fields) => Object.keys(fields).length <= maxMappedFields)
    .default({}),
  defaults: z
    .record(inputFieldSchema, z.json())
    .refine((defaults) => Object.keys(defaults).length <= maxMappedFields)
    .default({}),
});

/** A connector trigger's mapping of its event to its run's input. */
export type InputMapping = z.infer<typeof inputMappingSchema>;

/**
 * The input `mapping` makes of `source` (an event, a message): its
 * defaults, then each field the source has a value at the field's pointer
 * for. Nothing is evaluated.
 */
export const mappedInput = (
  mapping: InputMapping,
  source: unknown
): Record<string, Json> => {
  const document = z.json().parse(source);
  const input: Record<string, Json> = {};
  for (const [field, value] of Object.entries(mapping.defaults)) {
    input[field] = value;
  }
  for (const [field, pointer] of Object.entries(mapping.fields)) {
    const value = valueAtPointer(document, pointer);
    if (value !== undefined) {
      input[field] = value;
    }
  }
  return input;
};

/**
 * A connector trigger's configuration (spec 15.1, "Connect verified
 * event"): the connection whose events start it, and the part of it (a
 * mailbox, a drive) or none for the account's own; the event type, one
 * the connection reports (`ConnectApi.connectionEvents`, checked as the
 * trigger is created); and how each event becomes the run's input.
 */
export const connectorTriggerConfigSchema = z.strictObject({
  connection: z.strictObject({
    connectionId: connectionIdSchema,
    resource: identifierSchema.optional(),
  }),
  event: eventTypeSchema,
  input: inputMappingSchema,
});

export type ConnectorTriggerConfig = z.output<
  typeof connectorTriggerConfigSchema
>;

/** An email trigger's name, its label: one line of at most 80 characters. */
export const emailTriggerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/u, "One line");

/**
 * An email trigger's configuration: how each message to its address
 * becomes the run's input, mapped as a connector trigger's event is, from
 * the message as an App's email trigger hands it over (`inboundEmailSchema`
 * in workflows.ts: `/subject`, `/from/address`, `/text`). An attachment a
 * run file may be also carries `file` (`/attachments/0/file`): mapped
 * where the workflow's input takes a file, it is copied into the run as a
 * file of its own.
 */
export const emailTriggerConfigSchema = z.strictObject({
  input: inputMappingSchema,
  /**
   * The name its builder gives it (`emailTriggerNameSchema`), its label in
   * the app: never part of its address, which is always one of its own
   * that nobody can guess (`WorkflowTrigger.address`).
   */
  name: emailTriggerNameSchema.optional(),
});

export type EmailTriggerConfig = z.output<typeof emailTriggerConfigSchema>;

/**
 * A webhook trigger's configuration (GRA-1560): the event source whose
 * events start it, by its ID, and the event type it starts on. Each such
 * event's `data` is its run's input, as is, checked against the workflow
 * version's input schema as any start's input is.
 */
export const webhookTriggerConfigSchema = z.strictObject({
  source: identifierSchema,
  type: workflowEventTypeSchema,
});

export type WebhookTriggerConfig = z.output<typeof webhookTriggerConfigSchema>;

/**
 * A new trigger: its kind, the workflow it starts, and its own
 * configuration (its schedule, event type, mapping) in its kind's schema.
 */
export const workflowTriggerCreateSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("connector"),
    workflowId: workflowResourceIdSchema,
    config: connectorTriggerConfigSchema,
  }),
  z.strictObject({
    kind: z.literal("webhook"),
    workflowId: workflowResourceIdSchema,
    config: webhookTriggerConfigSchema,
  }),
  z.strictObject({
    kind: z.literal("schedule"),
    workflowId: workflowResourceIdSchema,
    config: scheduleTriggerConfigSchema,
  }),
  z.strictObject({
    kind: z.literal("email"),
    workflowId: workflowResourceIdSchema,
    config: emailTriggerConfigSchema,
  }),
]);

export type WorkflowTriggerCreate = z.input<typeof workflowTriggerCreateSchema>;

/** A new trigger as `workflowTriggerCreateSchema` checked it. */
export type CheckedTriggerCreate = z.output<typeof workflowTriggerCreateSchema>;

/**
 * A trigger's kind, and its configuration as it is now, in its kind's
 * schema (an email trigger's with its name, never its address, which is
 * `WorkflowTrigger.address`); null for a trigger from before it was kept.
 */
export type TriggerConfig =
  | { kind: "connector"; config: ConnectorTriggerConfig | null }
  | { kind: "webhook"; config: WebhookTriggerConfig | null }
  | { kind: "schedule"; config: ScheduleTriggerConfig | null }
  | { kind: "email"; config: EmailTriggerConfig | null };

/** A live trigger of a workflow, as `workflowResources.triggers` shows it. */
export type WorkflowTrigger = TriggerConfig & TriggerState;

/** What a live trigger is, besides its kind and configuration. */
interface TriggerState {
  id: string;
  /** Who created it, and may enable it again. */
  owner: string;
  /** The workflow it starts, at the version live as each run starts. */
  workflowId: string;
  /** The person its runs act for: its creator. */
  principal: string;
  enabled: boolean;
  createdAt: string;
  /**
   * When a schedule trigger next starts a run; null for any other kind,
   * for one whose workflow isn't published yet, and for one whose schedule
   * names no time to come or stopped after its starts kept failing
   * (enabling it again starts it afresh).
   */
  nextAt: string | null;
  /**
   * The tag an email trigger receives mail at, after the `+` in the
   * organization's inbox (`Organization.inbox`, ./inbound-mail.ts
   * `taggedAddress`): `t-` and 128 random bits of its own, never derived
   * from its ID or its name; null for any other kind.
   */
  address: string | null;
  /**
   * The event source a webhook trigger starts on (`config.source`), by its
   * ID and its name, and whether it was deleted since, when the trigger
   * starts nothing; null for any other kind.
   */
  source: TriggerSource | null;
  /**
   * Whether a schedule trigger stopped after its starts kept failing
   * (`maxFailedStarts` in a row): it starts nothing until its owner
   * enables it again, which starts its schedule afresh.
   */
  stopped: boolean;
  /**
   * Where its `start` on its workflow stands, which it asks an admin for
   * as it is created (under `triggerStartBinding`): `active` once
   * granted, `requested` while it waits, `revoked` once refused or taken
   * back, when its builders ask again with a new request
   * (`PermissionsApi.request`, under the same binding). Null only if it
   * holds none, as no trigger made since it asks does.
   */
  start: PermissionStatus | null;
  /**
   * Where a connector trigger's read of its event on its connection (and
   * part of it) stands, which it asks an admin for beside `start` as it is
   * created (`triggerEventsRequest`): as `start` says. Null for any other
   * kind, and for one holding none.
   */
  events: PermissionStatus | null;
  /**
   * A connector trigger's event as it keeps it from when it was created:
   * the read action whose data the event carries, which the trigger must
   * be granted on its connection to hear it (`triggerEventsRequest`), and
   * what the event says happened, in English, both as its connection
   * reported them then (`ConnectionEvent`). Null for any other kind.
   */
  eventAction: string | null;
  eventDescription: string | null;
  /**
   * Whether a connector trigger no longer hears its event: its connection
   * reports the event with another read action than the one the trigger
   * keeps, or taking a part of the connection where the trigger names
   * none or the other way round (a release of its connector changed it),
   * or no longer reports it. Read from connect as the trigger is listed, never stored; false
   * for any other kind, and when connect didn't answer.
   */
  eventChanged: boolean;
}

/**
 * An enabled trigger as a workflow's listing carries it
 * (`ListedWorkflowResource.triggers`): what starts the workflow and whether
 * it can, without its connection's reported events, which only a read of
 * the workflow's own triggers asks connect for.
 */
export type ListedTrigger = TriggerConfig &
  Pick<TriggerState, "nextAt" | "source" | "stopped" | "start" | "events">;

/**
 * The binding name a trigger's `start` on its workflow is asked for under,
 * as it is created and whenever it is asked for again.
 */
export const triggerStartBinding = "START";

/**
 * The binding name a connector trigger's read of its connection's events
 * is asked for under, as it is created and whenever it is asked for again.
 */
export const triggerEventsBinding = "EVENTS";

/** The request for trigger `triggerId`'s `start` on `workflowId`, the workflow it pins. */
export const triggerStartRequest = (
  triggerId: string,
  workflowId: string
): PermissionRequest => ({
  subject: { type: "trigger", triggerId },
  object: { type: "workflow", workflowId },
  actions: ["start"],
  binding: triggerStartBinding,
});

/**
 * The request for connector trigger `triggerId` to hear its event on
 * `connection` (and the part of it it names): the event's read `action`
 * there, as the trigger keeps it (`WorkflowTrigger.eventAction`), and
 * nothing else, as core grants a trigger on a connection.
 */
export const triggerEventsRequest = (
  triggerId: string,
  connection: { connectionId: string; resource?: string | undefined },
  action: string
): PermissionRequest => ({
  subject: { type: "trigger", triggerId },
  object: {
    type: "connection",
    connectionId: connection.connectionId,
    ...(connection.resource === undefined
      ? {}
      : { resource: connection.resource }),
  },
  actions: [action],
  binding: triggerEventsBinding,
});

/**
 * What a trigger holding a permission is, for whoever decides it (the
 * admin's pending requests): its kind, and what starts it, without its
 * input or mapping. A schedule's expression and time zone; a connector
 * trigger's event type, connection, and its event as it keeps it; a
 * webhook trigger's event type and source. An email trigger's address and
 * a source's URL are never in it.
 */
export interface TriggerSummary {
  kind: TriggerKind;
  schedule: { cron: string; timeZone: string } | null;
  event: string | null;
  connection: { connectionId: string; resource: string | null } | null;
  source: TriggerSource | null;
  /** A connector trigger's event, as `WorkflowTrigger` has it. */
  eventAction: string | null;
  eventDescription: string | null;
}

/** The event source a webhook trigger starts on, as a trigger names it. */
export interface TriggerSource {
  id: string;
  name: string;
  deleted: boolean;
}

/**
 * Why a trigger refused a message for good: `automatic`, it says it was
 * sent automatically, so it may loop; `own_inbox`, it comes from the
 * organization's own inbox; `loop`, a workflow run sent it, and starting
 * another could go on without end; `paused`, the trigger's workflow was;
 * `input`, it doesn't make an input the workflow takes; `not_allowed`, the
 * trigger, its owner or what the workflow uses lacked access or an
 * approval; `attachments`, there are more than a run takes, or no room for
 * them in the workflow's file storage.
 */
export const arrivalRefusals = [
  "automatic",
  "own_inbox",
  "loop",
  "paused",
  "input",
  "not_allowed",
  "attachments",
] as const;

export type ArrivalRefusal = (typeof arrivalRefusals)[number];

/**
 * What became of a message to an email trigger: never who sent it, what it
 * said, or which run it started.
 */
export type TriggerArrival = {
  /** When it first came, or for one that started a run, when that was. */
  at: string;
} & (
  | {
      /** It started a run, however that ended. */
      outcome: "started";
      reason: null;
    }
  | {
      /** It waits and is tried again, or was dropped after a day of waiting. */
      outcome: "waiting" | "dropped";
      /**
       * What it waited for: `cannot_start`, its start was refused for what
       * may pass (an approval or a parameter's value is missing, or too many
       * runs haven't ended); null, room at the trigger's hourly limit.
       */
      reason: "cannot_start" | null;
    }
  | {
      outcome: "refused";
      /** Why; null where that wasn't kept. */
      reason: ArrivalRefusal | null;
    }
);

/** How far back `WorkflowTriggersApi.arrivals` reads, and how many it answers. */
export const arrivalsListed = { days: 7, most: 10 } as const;

/**
 * An independent workflow's triggers over `/rpc`
 * (`workflowResources.triggers`). A trigger starts nothing until an admin
 * grants it `start` on its workflow, a permission of its own, which it
 * asks for as it is created, and its workflow is published: one never
 * published may have its triggers made ready.
 */
export interface WorkflowTriggersApi {
  /**
   * The live triggers of workflow `workflowId`, oldest first: every one
   * for its builders and the organization's admins, the caller's own for
   * anyone else.
   */
  list: (workflowId: string) => Promise<WorkflowTrigger[]>;
  /**
   * What became of the latest messages to email trigger `id`, newest
   * first, within `arrivalsListed`, for whoever builds its workflow (its
   * owner too only while they do). Mail that bounced (its workflow not
   * published, the trigger disabled, or a message too large or unreadable)
   * is recorded nowhere, so it isn't among them. Another kind of trigger is
   * `workflow.resource_invalid`.
   */
  arrivals: (id: string) => Promise<TriggerArrival[]>;
  /**
   * The events connection `connectionId` reports, for a connector trigger
   * of workflow `workflowId` to start on, to whoever may create one there,
   * by creation's own checks: a builder of the workflow (Grasp staff the
   * organization lets in are admins), on a connection that is connected
   * and, if personal, their own. Refused alike for a connection they may
   * not use and one that doesn't exist.
   */
  connectionEvents: (
    workflowId: string,
    connectionId: string
  ) => Promise<ConnectionEvent[]>;
  /**
   * Creates a trigger (`workflowTriggerCreateSchema`) that acts for the
   * caller, who must build the workflow, and with it the request for its
   * `start` on the workflow (under `triggerStartBinding`) and, for a
   * connector trigger, for its event's read on its connection (under
   * `triggerEventsBinding`), which wait for an admin; all audited.
   * Deleting the trigger revokes them.
   */
  create: (input: unknown) => Promise<CreatedWorkflowTrigger>;
  /**
   * Replaces trigger `id`'s configuration with `config`, the whole of it,
   * in its kind's schema (`WorkflowTrigger.config`), for its owner while
   * they still build the workflow; audited. Its address, permissions and
   * whether it is enabled stay as they are, so a connector trigger keeps
   * its connection and event and a webhook trigger its source and type:
   * others are `workflow.resource_invalid`. Its input is checked against
   * the version live, or the draft before the first. `draft.conflict` when
   * the trigger or the live version changed meanwhile.
   */
  update: (id: string, config: unknown) => Promise<WorkflowTrigger>;
  /**
   * Disables trigger `id`, for its owner, the workflow's builders and the
   * organization's admins, or enables it again, for its owner while they
   * still build the workflow; audited.
   */
  setEnabled: (id: string, enabled: boolean) => Promise<WorkflowTrigger>;
  /** Deletes trigger `id`, for whoever may disable it; audited. */
  delete: (id: string) => Promise<void>;
}

/** A trigger as it was created. */
export type CreatedWorkflowTrigger = WorkflowTrigger;

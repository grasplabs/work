import { isRecord } from "@grasp-os/shared/json";
import type { PermissionStatus } from "@grasp-os/shared/permissions";
import {
  startPrefillPath,
  startPrefillSchema,
} from "@grasp-os/shared/start-prefill";
import type { StartPrefill } from "@grasp-os/shared/start-prefill";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type {
  TriggerKind,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";

import { signInConfig } from "./auth/config.ts";
import type { Acting } from "./auth/identity.ts";
import { listEventSources } from "./event-sources.ts";
import {
  listConnectionEvents,
  listWorkflowTriggers,
  nextOccurrence,
} from "./trigger-resources.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";
import { workflowStartForm } from "./workflow-start-form.ts";

// What starts a workflow, for the chat's agent building it: it reads how
// its starts stand, and hands its person a link to Start filled in, which
// they finish and add. Nothing here writes: adding a trigger asks an admin
// for its permissions and, once granted, starts runs as the person, so it
// stays their own act in Grasp (trigger-resources.ts).
//
// Threat model, and how each is closed:
//
// - The agent, steered by what it read, adding, changing, turning on or
//   asking for a start: there is no call for it here, and the link does
//   nothing until its person presses Add.
// - An email start's address, which is all it takes to start its runs:
//   said to exist, never what it is. A webhook's URL and secret: a source
//   is its ID and name alone.
// - A value a run starts with, a password typed as a schedule's input
//   say: the names of the fields filled in so, never what with; and the
//   part of a connection watched, a mailbox or a folder, only that one is.
// - Learning of another builder's start: its kind and how it stands, as
//   the workflow's builders see it is there, never what it hears or fills in.
// - A link that opens a form for what its person couldn't add: each part
//   is checked as they are, by the reads Start itself makes.

/** A start of the workflow, as the agent reads it. */
export interface StartView {
  kind: TriggerKind;
  enabled: boolean;
  /** Where the permission to start runs stands, and for a connection's event the one to hear it. */
  start: PermissionStatus | null;
  events: PermissionStatus | null;
  /** The rest is only of the person's own. */
  own?: {
    name?: string;
    schedule?: { cron: string; timeZone: string };
    /** Its next run, once the workflow is published. */
    nextAt?: string | null;
    connectionId?: string;
    /** Whether it hears only a part of the connection, such as one mailbox. */
    part?: boolean;
    event?: string;
    /** The webhook's name. */
    webhook?: string | null;
    /** An email start has an address, which its person copies from Start. */
    address?: true;
    /** The input fields what arrives fills in, by JSON Pointer. */
    fields?: Record<string, string>;
    /** The input fields given a fixed value, by name. */
    fixed?: string[];
  };
}

/** What starts a workflow now, and what one more could be. */
export interface WorkflowStartSetup {
  starts: StartView[];
  /** The input a run needs, that a start fills in. */
  input: { name: string; required: boolean }[];
  webhooks: { id: string; name: string }[];
  /** What the connection asked about reports, and whether each takes a part of it. */
  events?: { event: string; part: "none" | "optional" | "required" }[];
}

const ownOf = (trigger: WorkflowTrigger): NonNullable<StartView["own"]> => {
  const { kind, config } = trigger;
  if (config === null) {
    return {};
  }
  switch (kind) {
    case "schedule": {
      return {
        schedule: config.schedule,
        nextAt: trigger.nextAt,
        fixed: isRecord(config.input) ? Object.keys(config.input) : [],
      };
    }
    case "email": {
      return {
        address: true,
        ...(config.name === undefined ? {} : { name: config.name }),
        fields: config.input.fields,
        fixed: Object.keys(config.input.defaults),
      };
    }
    case "connector": {
      return {
        connectionId: config.connection.connectionId,
        part: config.connection.resource !== undefined,
        event: config.event,
        fields: config.input.fields,
        fixed: Object.keys(config.input.defaults),
      };
    }
    case "webhook": {
      return { webhook: trigger.source?.name ?? null, event: config.type };
    }
    default: {
      return kind satisfies never;
    }
  }
};

/**
 * The fields a start of workflow `id` fills in, as adding one checks them:
 * its live version's, or its draft's before the first. For its builders.
 */
const inputOf = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<{ workflowId: string; input: WorkflowStartSetup["input"] }> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const { args } = await workflowStartForm(
    env,
    by,
    workflow.id,
    workflow.currentVersion === null ? "draft" : "live"
  );
  const { properties, required } = args ?? {};
  const needed = new Set(Array.isArray(required) ? required : []);
  return {
    workflowId: workflow.id,
    input: isRecord(properties)
      ? Object.keys(properties).map((name) => ({
          name,
          required: needed.has(name),
        }))
      : [],
  };
};

/** What starts workflow `id`, for `by`, who builds it, and what `connection` reports, if named. */
export const workflowStarts = async (
  env: Env,
  by: Acting,
  id: unknown,
  connection?: unknown
): Promise<WorkflowStartSetup> => {
  const { workflowId, input } = await inputOf(env, by, id);
  const [triggers, sources, events] = await Promise.all([
    listWorkflowTriggers(env, by, workflowId),
    listEventSources(env, by),
    connection === undefined
      ? undefined
      : listConnectionEvents(env, by, workflowId, connection),
  ]);
  return {
    starts: triggers.map((trigger) => ({
      kind: trigger.kind,
      enabled: trigger.enabled,
      start: trigger.start,
      events: trigger.events,
      ...(trigger.owner === by.userId ? { own: ownOf(trigger) } : {}),
    })),
    input,
    webhooks: sources.map(({ id: source, name }) => ({ id: source, name })),
    ...(events === undefined
      ? {}
      : {
          events: events.map(({ type, resource }) => ({
            event: type,
            part: resource,
          })),
        }),
  };
};

const invalid = (issue: string) =>
  workflowResourceErrors.create("workflow.resource_invalid", {
    issues: [issue],
  });

/** Refuses `prefill` where Start wouldn't take it; whether its event takes a part of its connection. */
const requireOffered = async (
  env: Env,
  by: Acting,
  workflowId: string,
  prefill: StartPrefill
): Promise<"none" | "optional" | "required"> => {
  if (prefill.kind === "schedule") {
    const { cron, timeZone } = prefill;
    if (nextOccurrence(cron, timeZone, new Date()) === undefined) {
      throw invalid(
        "start: Not five cron fields in a known time zone that name a time to come."
      );
    }
  }
  if (prefill.kind === "webhook") {
    const sources = await listEventSources(env, by);
    if (!sources.some(({ id }) => id === prefill.source)) {
      throw invalid("start.source: Not a webhook of this workspace.");
    }
  }
  if (prefill.kind === "connector") {
    const { connectionId, event } = prefill;
    const events = await listConnectionEvents(
      env,
      by,
      workflowId,
      connectionId
    );
    const heard = events.find(({ type }) => type === event);
    if (heard === undefined) {
      throw invalid("start.event: Its connection reports no such event.");
    }
    return heard.resource;
  }
  return "none";
};

/** A start handed to a person to finish. */
export interface PreparedStart {
  /** Opens the workflow's Start filled in; nothing starts until the person adds it. */
  link: string;
  /** What they still fill in there: input fields by name, and which part of the connection. */
  left: { fields: string[]; part?: "optional" | "required" };
}

/**
 * A link that opens the Start of workflow `id` filled in as `start` says
 * (`startPrefillSchema`), for `by`, who builds it, to finish and add.
 */
export const prepareWorkflowStart = async (
  env: Env,
  by: Acting,
  id: unknown,
  start: unknown
): Promise<PreparedStart> => {
  const prefill = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    startPrefillSchema,
    start
  );
  const { workflowId, input } = await inputOf(env, by, id);
  const filled = "fields" in prefill ? Object.keys(prefill.fields) : [];
  const unknown = filled.find(
    (field) => !input.some(({ name }) => name === field)
  );
  if (unknown !== undefined) {
    throw invalid(`start.fields.${unknown}: Not an input the workflow takes.`);
  }
  const part = await requireOffered(env, by, workflowId, prefill);
  const path = startPrefillPath(workflowId, prefill);
  const origin = signInConfig(env)?.origin;
  return {
    link: origin === undefined ? path : new URL(path, origin).href,
    left: {
      // A webhook's event is its run's input as it is.
      fields:
        prefill.kind === "webhook"
          ? []
          : input
              .filter(
                ({ name, required }) => required && !filled.includes(name)
              )
              .map(({ name }) => name),
      ...(part === "none" ? {} : { part }),
    },
  };
};

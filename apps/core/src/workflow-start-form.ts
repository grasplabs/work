import { ValueDefinitionError } from "@grasp-os/runtime/app";
import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { descriptorFromText, jsonSchemaOf } from "@grasp-os/runtime/host";
import type { JsonSchema } from "@grasp-os/runtime/host";
import { actorOf } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";
import {
  workflowInputOfSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowInputOf,
  WorkflowResource,
  WorkflowStartForm,
  WorkflowStartPeople,
} from "@grasp-os/shared/workflow-resources";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { keepAuditEvent } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { workflowResourceVersions } from "./db/core/schema.ts";
import { stateOfObject } from "./object-drafts.ts";
import { organizationPeopleAndTeams } from "./sharing.ts";
import { isOutdated, outdated } from "./versions.ts";
import { draftedAt, liveOf } from "./workflow-editor.ts";
import {
  requireWorkflowRole,
  versionContract,
  workflowDraftDefinition,
} from "./workflow-resources.ts";

// What a person needs to start an independent workflow by hand from its
// page (GRA-1305): the version a start would run, and the JSON Schema its
// input must match, as that version's contract says. Anyone with a role
// in the workflow may start it (workflow-starts.ts decides, again, on the
// start), so anyone with a role may read this; nobody else learns the
// workflow exists. The version is the live one, the only one a start
// runs (workflow-starts.ts). The workflow's builders may read its draft's
// input instead, the same way, to set up its triggers before it is
// published; nobody else reads a draft. The schema
// is the exact form a start is checked against: a field with a default
// must be given, as nothing fills it in. A field that takes a person, at
// any depth of the input's objects and lists, is
// marked so (`startSchemaOf`); whom it may name is a read of its own
// (`workflowStartPeople`), made only once the Run dialog opens on such a
// form, never as the page loads: the organization's people and teams, by
// name and ID alone, as a workflow's share offers them (sharing.ts,
// `organizationPeopleAndTeams`). Whoever may
// start it may name anyone in such a field (the start checks only that it
// is a reference, and the run's decision that it is a person, team or role
// its binding covers), so they learn names they need to pick, and no more: no
// address, role, or a team's members. Each such read is recorded
// (`workflow.people.read`: the workflow, and how many people and teams it
// answered, never whom), as an App's reads of them are (app-people.ts). A
// builder decides a workflow's input, and reads these anyway to share it;
// a binding's deciders still decide who answers its decisions, whoever a
// start names. A form with no such field reads none. A nullable person
// field isn't marked, as the picker can't send null, nor is a person in a
// union or a record, or one that is the whole input: none is a field of its
// own to pick one for.
// Money and a moment are marked too, for the form to take each in fields of
// its own. That reads nobody: `takesPerson` alone says whether people are.

/** Whether `descriptor` is a person the form can offer to pick. */
const isPicked = (descriptor: ValueDescriptor): boolean =>
  descriptor.kind === "person" && !descriptor.nullable;

/**
 * Whether input `descriptor` has a field, or an item of a list, that the
 * start form marks as a person (`startSchemaOf`), at any depth.
 */
const takesPerson = (descriptor: ValueDescriptor): boolean => {
  let parts: readonly ValueDescriptor[] = [];
  if (descriptor.kind === "object") {
    parts = Object.values(descriptor.fields);
  } else if (descriptor.kind === "array") {
    parts = [descriptor.item];
  }
  return parts.some((part) => isPicked(part) || takesPerson(part));
};

/** `descriptor`'s own exact schema, marked for the form as a value of its kind. */
const markedSchemaOf = (descriptor: ValueDescriptor): JsonSchema => ({
  ...jsonSchemaOf(descriptor, { exact: true }),
  "x-grasp-value": { kind: descriptor.kind },
});

/** `part` of an input as the start form's schema: a person to pick marked so. */
const partOf = (part: ValueDescriptor): JsonSchema =>
  isPicked(part)
    ? markedSchemaOf(part)
    : // oxlint-disable-next-line no-use-before-define -- the two recurse
      startSchemaOf(part);

/**
 * `descriptor` as the start form's exact JSON Schema, with what its values
 * don't say of themselves marked (`"x-grasp-value": { "kind": … }`), at any
 * depth of its objects and lists: a `person` (`person:`, `team:` or
 * `role:`), so the form offers people to pick, never an ID to type;
 * `money`, taken as an amount and a currency; and a `timestamp`, taken as a
 * day and a time, never as milliseconds. The mark only annotates: what a
 * start takes stays the descriptor's to check.
 */
export const startSchemaOf = (descriptor: ValueDescriptor): JsonSchema => {
  if (descriptor.nullable && descriptor.kind !== "person") {
    return {
      anyOf: [
        startSchemaOf({ ...descriptor, nullable: false }),
        { type: "null" },
      ],
    };
  }
  if (descriptor.kind === "money" || descriptor.kind === "timestamp") {
    return markedSchemaOf(descriptor);
  }
  const schema = jsonSchemaOf(descriptor, { exact: true });
  if (descriptor.kind === "object") {
    return {
      ...schema,
      properties: Object.fromEntries(
        Object.entries(descriptor.fields).map(([name, field]) => [
          name,
          partOf(field),
        ])
      ),
    };
  }
  return descriptor.kind === "array"
    ? { ...schema, items: partOf(descriptor.item) }
    : schema;
};

/**
 * The input descriptor a version stores as `text`: `version.outdated` for
 * one this release can't read, which an earlier one stored.
 */
const storedInput = (text: string): ValueDescriptor => {
  try {
    return descriptorFromText(text);
  } catch (error) {
    throw error instanceof ValueDefinitionError ? outdated() : error;
  }
};

const draftArgsSchema = z.object({ args: z.json().optional() });

/**
 * The input descriptor of `workflow`'s draft, as a publish of it would
 * seal it, whatever its steps are; null when it can't be read. The caller
 * checked that whoever asks builds the workflow.
 */
export const draftInput = async (
  env: Env,
  workflow: Parameters<typeof liveOf>[0] & { id: string }
): Promise<ValueDescriptor | null> => {
  const draft = await stateOfObject(
    draftedAt(env, workflow.id, liveOf(workflow))
  );
  const { source } = await workflowDraftDefinition(env, workflow.id, draft);
  let written: unknown;
  try {
    written = JSON.parse(source);
  } catch {
    return null;
  }
  const read = draftArgsSchema.safeParse(written);
  if (!read.success) {
    return null;
  }
  // Its input alone, so a step still being written hides none of it.
  const checked = checkWorkflow({
    $schema: workflowSchemaUrl,
    ...read.data,
    steps: [],
  });
  return checked.ok ? checked.workflow.contract.args : null;
};

/**
 * Workflow `id`, `by` having a role in it, its live version and that
 * version's input descriptor: null for none live, or one it can't read.
 * `of` its draft, which only its builders read, no version.
 */
const inputOf = async (
  env: Env,
  by: Acting,
  id: unknown,
  of: unknown
): Promise<{
  workflowId: string;
  version: number | null;
  descriptor: ValueDescriptor | null;
}> => {
  const which = workflowResourceErrors.parse(
    "workflow.resource_invalid",
    workflowInputOfSchema,
    of
  );
  const workflow = await requireWorkflowRole(
    env,
    by,
    id,
    which === "draft" ? "builder" : "user"
  );
  if (which === "draft") {
    return {
      workflowId: workflow.id,
      version: null,
      descriptor: await draftInput(env, workflow),
    };
  }
  const version = workflow.currentVersion;
  if (version === null) {
    return { workflowId: workflow.id, version, descriptor: null };
  }
  const contract = await versionContract(env, workflow.id, version);
  return {
    workflowId: workflow.id,
    version,
    descriptor:
      contract === undefined
        ? null
        : storedInput(JSON.stringify(contract.args)),
  };
};

/**
 * How workflow `id` is started by hand, for `by`, who has a role in it:
 * its version and input only, read on every visit to its page and by Add
 * trigger, so it reads nobody (`workflowStartPeople` does). `of` its draft,
 * for its builders, the draft's input and no version.
 */
export const workflowStartForm = async (
  env: Env,
  by: Acting,
  id: unknown,
  of: WorkflowInputOf = "live"
): Promise<WorkflowStartForm> => {
  const { version, descriptor } = await inputOf(env, by, id, of);
  return {
    version,
    args: descriptor === null ? null : startSchemaOf(descriptor),
  };
};

/**
 * What a run of the live version of each of `workflows` asks for as it
 * starts, as its form has it, by workflow, in one read; none for one whose
 * version can't be read. The caller decided who may read them.
 */
export const liveInputsOf = async (
  env: Env,
  workflows: readonly Pick<WorkflowResource, "id" | "currentVersion">[]
): Promise<Map<string, JsonSchema>> => {
  if (workflows.length === 0) {
    return new Map();
  }
  const versions = workflowResourceVersions;
  const live = JSON.stringify(
    workflows.map(({ id, currentVersion }) => [id, currentVersion])
  );
  const rows = await drizzle(env.DB).all(sql`
    SELECT ${versions.workflowResourceId} AS workflow,
      CASE WHEN json_valid(${versions.contract})
        THEN json_extract(${versions.contract}, '$.args') END AS args
    FROM json_each(${live}) AS live CROSS JOIN ${versions}
    WHERE ${versions.workflowResourceId} = live.value ->> 0
      AND ${versions.version} = live.value ->> 1`);
  return new Map(
    z
      .array(z.object({ workflow: z.string(), args: z.string().nullable() }))
      .parse(rows)
      .flatMap(({ workflow, args }): [string, JsonSchema][] => {
        if (args === null) {
          return [];
        }
        try {
          return [[workflow, startSchemaOf(storedInput(args))]];
        } catch (error) {
          // One workflow to publish again never hides the others.
          if (isOutdated(error)) {
            log.error("workflow.input_unreadable", { workflow });
            return [];
          }
          throw error;
        }
      })
  );
};

/**
 * Whom a field of workflow `id`'s live input that takes a person may name,
 * for `by`, who has a role in it and opened its Run dialog on such a
 * form: the organization's people and teams, the read recorded
 * (`workflow.people.read`). Null, read and recorded nothing, when its input
 * takes no person. `of` its draft, for its builders, the draft's input.
 */
export const workflowStartPeople = async (
  env: Env,
  by: Acting,
  id: unknown,
  of: WorkflowInputOf = "live"
): Promise<WorkflowStartPeople | null> => {
  const { workflowId, descriptor } = await inputOf(env, by, id, of);
  if (descriptor === null || !takesPerson(descriptor)) {
    return null;
  }
  const people = await organizationPeopleAndTeams(env);
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: by.actor ?? actorOf(by),
    action: "workflow.people.read",
    target: { type: "workflow_resource", id: workflowId },
    detail: { people: people.people.length, teams: people.teams.length },
  });
  return people;
};

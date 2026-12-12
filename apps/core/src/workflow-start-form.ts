import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { descriptorFromText, jsonSchemaOf } from "@grasp-os/runtime/host";
import type { JsonSchema } from "@grasp-os/runtime/host";
import { actorOf } from "@grasp-os/shared/audit";
import type {
  WorkflowStartForm,
  WorkflowStartPeople,
} from "@grasp-os/shared/workflow-resources";
import { drizzle } from "drizzle-orm/d1";

import { keepAuditEvent } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { organizationPeopleAndTeams } from "./sharing.ts";
import { requireWorkflowRole, versionContract } from "./workflow-resources.ts";

// What a person needs to start an independent workflow by hand from its
// page (GRA-1305): the version a start would run, and the JSON Schema its
// input must match, as that version's contract says. Anyone with a role
// in the workflow may start it (workflow-starts.ts decides, again, on the
// start), so anyone with a role may read this; nobody else learns the
// workflow exists. The version is the live one, the only one a start
// runs (workflow-starts.ts). The schema
// is the exact form a start is checked against: a field with a default
// must be given, as nothing fills it in. A field that takes a person is
// marked so (`startSchemaOf`); whom it may name is a read of its own
// (`workflowStartPeople`), made only once the Run dialog opens on such a
// form, never as the page loads: the organization's people and teams, by
// name and ID alone, as a workflow's share offers them (sharing.ts,
// `organizationPeopleAndTeams`). Whoever may
// start it may name anyone in such a field (the start checks only that it
// is a person, team or role, and the run's decision that its binding
// covers them), so they learn names they need to pick, and no more: no
// address, role, or a team's members. Each such read is recorded
// (`workflow.people.read`: the workflow, and how many people and teams it
// answered, never whom), as an App's reads of them are (app-people.ts). A
// builder decides a workflow's input, and reads these anyway to share it;
// a binding's deciders still decide who answers its decisions, whoever a
// start names. A form with no such field reads none. A nullable person
// field isn't marked: the picker can't send null, so that input is typed
// as JSON.

/**
 * `descriptor` as the start form's exact JSON Schema, each field of the
 * input that takes a person, team or role (`person:`, `team:` or `role:`)
 * marked as a person (`"x-grasp-value": { "kind": "person" }`), so
 * the form offers people to pick, never an ID to type. The mark only
 * annotates: what a start takes stays the descriptor's to check.
 */
const startSchemaOf = (descriptor: ValueDescriptor): JsonSchema => {
  const schema = jsonSchemaOf(descriptor, { exact: true });
  if (descriptor.kind !== "object") {
    return schema;
  }
  const properties: JsonSchema = {};
  for (const [name, field] of Object.entries(descriptor.fields)) {
    const property = jsonSchemaOf(field, { exact: true });
    properties[name] =
      field.kind === "person" && !field.nullable
        ? { ...property, "x-grasp-value": { kind: "person" } }
        : property;
  }
  return { ...schema, properties };
};

/** Whether input `descriptor` has a field the start form marks as a person. */
const takesPerson = (descriptor: ValueDescriptor): boolean =>
  descriptor.kind === "object" &&
  Object.values(descriptor.fields).some(
    (field) => field.kind === "person" && !field.nullable
  );

/**
 * Workflow `id`, `by` having a role in it, its live version and that
 * version's input descriptor: null for none live, or one it can't read.
 */
const liveInput = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<{
  workflowId: string;
  version: number | null;
  descriptor: ValueDescriptor | null;
}> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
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
        : descriptorFromText(JSON.stringify(contract.args)),
  };
};

/**
 * How workflow `id` is started by hand, for `by`, who has a role in it:
 * its version and input only, read on every visit to its page and by Add
 * trigger, so it reads nobody (`workflowStartPeople` does).
 */
export const workflowStartForm = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowStartForm> => {
  const { version, descriptor } = await liveInput(env, by, id);
  return {
    version,
    args: descriptor === null ? null : startSchemaOf(descriptor),
  };
};

/**
 * Whom a field of workflow `id`'s live input that takes a person may name,
 * for `by`, who has a role in it and opened its Run dialog on such a
 * form: the organization's people and teams, the read recorded
 * (`workflow.people.read`). Null, read and recorded nothing, when its input
 * takes no person.
 */
export const workflowStartPeople = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowStartPeople | null> => {
  const { workflowId, descriptor } = await liveInput(env, by, id);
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

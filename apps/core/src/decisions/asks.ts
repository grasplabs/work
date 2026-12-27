import type {
  DecisionAsked,
  DecisionAsks,
  ServedAsks,
} from "@grasp-os/shared/binding-approvals";
import { roleSchema } from "@grasp-os/shared/roles";
import type { WorkflowDocument } from "@grasp-os/workflow-schema/format";
import { eachStep } from "@grasp-os/workflow-schema/format";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { membersAmong, nameableRoleOf } from "../auth/identity.ts";
import type { Acting } from "../auth/identity.ts";
import { organizationId } from "../auth/membership-sql.ts";
import { approvalServing, declarationOfPinned } from "../bindings/approvals.ts";
import { teams, users } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { coversRecipient, partsOf } from "../workflows/resource-decisions.ts";
import { requireWorkflowRole } from "../workflows/resources.ts";
import { baseDefinitionOf, versionBindingsOf } from "../workflows/versions.ts";

// Whom a workflow's live version asks to decide, for whoever approves or
// builds it: an approval that leaves out someone it asks serves a start all
// the same, and its run then stops as it asks them. What could go wrong,
// and what stops it:
//
// - More of a workflow told than whom it asks: of its definition, only
//   the people, teams and roles its decision steps name are answered, by
//   decision binding, and that a run works out others. No step, title,
//   question, input or expression.
// - Told to someone who may not read its definition: a workflow's builders
//   may, and so may the organization's admins, builders of every workflow
//   (`requireWorkflowRole`). What waits on an admin is asked for by one
//   (bindings/requests.ts).
// - A draft taken for what runs: only a published version is read.
// - Said to be covered, and refused by the run, or the other way around:
//   both ask `coversRecipient`.
// - A choice made for the admin: it only says. Approving takes the
//   deciders they name, checked as ever (bindings/targets.ts).

/** Whom decision binding `alias` asks, as a definition's steps say. */
interface Named {
  readonly deciders: Set<string>;
  chosenByRun: boolean;
}

/** Whom each decision binding of `document` asks, by alias. */
const namedIn = (document: WorkflowDocument): ReadonlyMap<string, Named> => {
  const named = new Map<string, Named>();
  for (const { step } of eachStep(document.steps)) {
    if (step.type !== "decide") {
      continue;
    }
    const asks = named.get(step.decision) ?? {
      deciders: new Set<string>(),
      chosenByRun: false,
    };
    named.set(step.decision, asks);
    for (const recipient of [step.recipients].flat()) {
      if (typeof recipient === "string") {
        asks.deciders.add(recipient);
      } else {
        asks.chosenByRun = true;
      }
    }
  }
  return named;
};

/** The IDs of `deciders` of `kind`. */
const idsOf = (deciders: readonly string[], kind: string): string[] =>
  deciders.flatMap((decider) => {
    const parts = partsOf(decider);
    return parts.kind === kind ? [parts.id] : [];
  });

/** Of `deciders`, who can answer a decision and what they are called, read at once. */
const readAsked = async (env: Env, deciders: readonly string[]) => {
  const db = drizzle(env.DB);
  const people = idsOf(deciders, "person");
  const teamIds = idsOf(deciders, "team");
  const [members, named, found] = await Promise.all([
    membersAmong(env, people),
    people.length === 0
      ? []
      : db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inList(users.id, people)),
    teamIds.length === 0
      ? []
      : db
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(
            and(
              inList(teams.id, teamIds),
              eq(teams.organizationId, organizationId)
            )
          ),
  ]);
  const personNames = new Map(named.map(({ id, name }) => [id, name]));
  const teamNames = new Map(found.map(({ id, name }) => [id, name]));
  const stateOf = (decider: string, approved: readonly string[]) =>
    coversRecipient(members, approved, decider) ? "covered" : "uncovered";
  return (decider: string, approved: readonly string[]): DecisionAsked => {
    const { kind, id } = partsOf(decider);
    if (kind === "role") {
      const known = roleSchema.safeParse(id).success;
      return {
        decider,
        name: null,
        state: known ? stateOf(decider, approved) : "gone",
      };
    }
    // Whoever may be named as a decider at all (`requireDeciders`).
    const role = nameableRoleOf(members.get(id));
    const answers =
      kind === "person"
        ? role !== undefined && role !== "staff"
        : teamNames.has(id);
    return answers
      ? {
          decider,
          name: (kind === "person" ? personNames : teamNames).get(id) ?? null,
          state: stateOf(decider, approved),
        }
      : { decider, name: null, state: "gone" };
  };
};

/**
 * Whom published version `version` of workflow `id` asks through each of
 * its decision bindings `approved` names, against the deciders approved for
 * it (none for one that waits). None for a version this Grasp doesn't read.
 */
export const asksOf = async (
  env: Env,
  id: string,
  version: number,
  approved: ReadonlyMap<string, readonly string[]>
): Promise<DecisionAsks[]> => {
  const definition =
    approved.size === 0 ? null : await baseDefinitionOf(env, id, version);
  if (definition === null) {
    return [];
  }
  // SAFETY: a published definition is read only once it passed the format's
  // check again (`readWorkflowDefinition`).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const named = namedIn(JSON.parse(definition) as WorkflowDocument);
  const askedOf = await readAsked(env, [
    ...new Set([...named.values()].flatMap(({ deciders }) => [...deciders])),
  ]);
  return [...approved].map(([alias, deciders]) => {
    const asks = named.get(alias);
    return {
      alias,
      asked: [...(asks?.deciders ?? [])].map((each) => askedOf(each, deciders)),
      chosenByRun: asks?.chosenByRun ?? false,
    };
  });
};

/**
 * Whom the live version of workflow `workflowId` asks through each of its
 * decision bindings, for `by`, one of its builders: against the approval
 * serving each now, as a start takes it (`approvalServing`).
 */
export const workflowAsks = async (
  env: Env,
  by: Acting,
  workflowId: unknown
): Promise<ServedAsks[]> => {
  const { id, currentVersion: live } = await requireWorkflowRole(
    env,
    by,
    workflowId,
    "builder"
  );
  if (live === null) {
    return [];
  }
  const versions = await versionBindingsOf(env, id, [live]);
  const serving = await Promise.all(
    (versions.get(live) ?? [])
      .filter(({ kind }) => kind === "decision")
      .map(async (binding) => {
        const approval = await approvalServing(
          env,
          { type: "workflow", id },
          declarationOfPinned(binding),
          live
        );
        return { alias: binding.alias, approval };
      })
  );
  const asks = await asksOf(
    env,
    id,
    live,
    new Map(
      serving.map(({ alias, approval }) => [
        alias,
        approval?.target.kind === "decision" ? approval.target.deciders : [],
      ])
    )
  );
  const approvals = new Map(
    serving.map(({ alias, approval }) => [alias, approval?.id ?? null])
  );
  // Read one after another: each says what it was compared with, so a page
  // that shows another version or approval by now shows none of it.
  return asks.map((each) => ({
    ...each,
    version: live,
    approval: approvals.get(each.alias) ?? null,
  }));
};

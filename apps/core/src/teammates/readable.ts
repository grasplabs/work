import type { Key } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Check } from "../home/company-evidence.ts";
import {
  edgesOf,
  mayActSql,
  permitted,
  refuse,
  workflowsShown,
} from "./access.ts";
import type { Parties, People } from "./access.ts";
import { noSources, proofOf, restsOf } from "./draft.ts";
import type { Draft, Sources } from "./draft.ts";
import { factsBy } from "./knowledge.ts";

/** Refuses `user` a draft while they may not read what the workflow that asked for it may have read. */
export const requireWorkflowShown = async (
  env: Env,
  { workflow }: Pick<Draft, "workflow">,
  user: string
) => {
  if (workflow !== null) {
    const { shown, unchecked } = await workflowsShown(env, user, [workflow]);
    if (shown.length === 0) {
      refuse(unchecked ? "unavailable" : "not_found");
    }
  }
};
/**
 * Refuses `draft` once somebody it is about is erased, and to `user`, who
 * looks at it, while they may not read what the workflow that asked for it
 * may have read. Nobody looks while it is written, nor as a run asks again.
 */
export const requireReadable = async (
  env: Env,
  key: Pick<Key, "teammateId">,
  draft: Parties & Pick<Draft, "workflow">,
  user: string | null,
  active = false
) => {
  const edges = edgesOf(draft);
  if (
    edges.length &&
    (await drizzle(env.DB).get<{ ok: number }>(
      sql`select 1 ok where ${permitted(key.teammateId, edges, active)}`
    )) === undefined
  ) {
    refuse("not_found");
  }
  if (user !== null) {
    await requireWorkflowShown(env, draft, user);
  }
};
/** Those of `people` who were erased, also while the clean-up still has to take their words. */
export const goneOf = async (
  env: Env,
  ...people: (string | null | undefined)[]
): Promise<Set<string | null>> => {
  const asked = people.filter((id) => typeof id === "string");
  if (asked.length === 0) {
    return new Set();
  }
  const erased = await drizzle(env.DB).all<{ id: string }>(
    sql`select user_id id from person_erasures where user_id in (select value from json_each(${JSON.stringify(asked)}))`
  );
  return new Set(erased.map(({ id }) => id));
};
/** The names of those of `ids` who may still act, by id. */
export const namesOf = async (
  env: Env,
  ids: (string | null)[]
): Promise<People> => {
  const asked = [...new Set(ids)].filter((id) => id !== null);
  if (asked.length === 0) {
    return new Map();
  }
  const found = await drizzle(env.DB).all<{ id: string; name: string }>(
    sql`select id,name from users where id in (select value from json_each(${JSON.stringify(asked)})) and ${mayActSql(sql`users.id`)}`
  );
  return new Map(found.map(({ id, name }) => [id, name]));
};
/**
 * How the evidence `draft` rests on stands for `user`, with its text and
 * its skill's only for `sources`. A skill that is gone or changed since
 * takes nothing from what was written by it.
 */
export const evidenceOf = async (
  env: Env,
  store: SqlStorage,
  user: string,
  draft: Draft,
  sources: boolean
): Promise<{ state: Check | null; from: Sources }> => {
  const proof = proofOf(draft);
  if (proof === null) {
    return { state: null, from: noSources };
  }
  const { checkCompanyEvidence, verifyCompanyEvidence } =
    await import("../home/company-evidence.ts");
  if (!sources) {
    return {
      state: await verifyCompanyEvidence(env, user, restsOf(proof)),
      from: noSources,
    };
  }
  const { skillShown } = await import("./skill.ts");
  const [{ state, evidence }, skill] = await Promise.all([
    checkCompanyEvidence(env, user, proof.pins, proof.rests),
    skillShown(env, user, proof.skill),
  ]);
  return {
    state,
    from: {
      evidence,
      noted: (proof.noted ?? []).map(
        (id) => factsBy(store, "id", id)[0] ?? null
      ),
      found: proof.found ?? null,
      skill,
    },
  };
};
/** Whether `user` may read, now, what was looked up for `draft`: in a workflow, or in a mailbox, which is its person's alone. */
export const mayReadFound = async (
  env: Env,
  user: string,
  draft: Draft
): Promise<Check> => {
  const { found, mailbox } = proofOf(draft) ?? {};
  if (mailbox !== undefined && mailbox.person !== user) {
    return "withdrawn";
  }
  if (found === undefined) {
    return "current";
  }
  const { shown, unchecked } = await workflowsShown(env, user, [
    found.workflow,
  ]);
  if (shown.length > 0) {
    return "current";
  }
  return unchecked ? "unavailable" : "withdrawn";
};

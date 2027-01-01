import type { SkillLookup } from "@grasp-os/brain/skill-needs";
import { teammateActorSchema } from "@grasp-os/shared/ids";

import { refuse } from "./access.ts";
import type { Row } from "./access.ts";
import { proofOf } from "./draft.ts";
import type { Draft } from "./draft.ts";

export const actor = (row: Row) =>
  teammateActorSchema.parse({
    type: "teammate",
    teammateId: row.id,
    ownerId: row.owner_id,
    generation: row.generation,
  });
/** Who checks what `row`'s teammate writes. */
export const reviewersOf = ({ owner_id: owner, backup_id: backup }: Row) =>
  [owner, backup].filter((id) => id !== null);
/**
 * Looks at the last mails `by` had with whom `draft` goes to, where they
 * handed its request in themselves and nobody else checks it: whoever
 * does would read that mailbox in the reply.
 */
export const mailboxFor = (
  env: Env,
  { contact, task, ...draft }: Draft,
  row: Row,
  by: string
) =>
  contact !== null &&
  draft.workflow === null &&
  draft.audience === "outside" &&
  draft.participant === null &&
  draft.author === by &&
  reviewersOf(row).every((id) => id === by)
    ? async () => {
        const { lastMailsWith } = await import("./last-mails.ts");
        return await lastMailsWith(env, by, contact, task);
      }
    : undefined;
/** What `lookup` finds now of `address`, whom a draft goes to. */
export const lookUpFor = async (
  env: Env,
  row: Row,
  address: string,
  lookup: SkillLookup,
  signal?: AbortSignal
) => {
  const { lookUp } = await import("./lookup.ts");
  return await lookUp(env, {
    actor: actor(row),
    reviewers: reviewersOf(row),
    address,
    lookup,
    signal,
  });
};
/** Refuses `draft` once what was looked up for it says something else. */
export const requireFound = async (env: Env, row: Row, draft: Draft) => {
  const found = proofOf(draft)?.found;
  if (found === undefined) {
    return;
  }
  const now = await lookUpFor(
    env,
    row,
    draft.contact ?? refuse("changed"),
    found
  );
  if (now === "silent") {
    refuse("unavailable");
    return;
  }
  const { sameFound } = await import("./lookup.ts");
  if (now === "refused" || !sameFound(now, found)) {
    refuse("changed");
  }
};

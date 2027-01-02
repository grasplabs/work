import { teammateInputs } from "@grasp-os/shared/teammates";
import type { Card, Input } from "@grasp-os/shared/teammates";

import type { Check } from "../home/company-evidence.ts";
import { refuse } from "./access.ts";
import type { Row } from "./access.ts";
import { editorsOf } from "./delivery.ts";
import { canRedraft, jobOf, ownerGone, proofOf } from "./draft.ts";
import type { Draft, Gone, Job } from "./draft.ts";
import type { Proof, Writing } from "./writing.ts";

/**
 * What `by` asks to have changed in `draft`. Asked while it is being written,
 * it starts again with that and what they asked before it; not over what
 * somebody else asked, whose words are theirs to have erased. Once `draft`
 * already has a proof, `keepAsked` stores each remark in `proof.asked` and
 * `writtenOn` hands earlier ones to the model in `earlier`, so only the new
 * instruction goes on the job.
 */
const withAsked = (
  draft: Draft,
  by: string,
  instruction: string | undefined
): string | null => {
  if (draft.state !== "writing") {
    return instruction ?? null;
  }
  const { by: asker, redraft } = jobOf(draft);
  if (redraft && asker !== by) {
    refuse("conflict");
  }
  if (draft.proof !== null) {
    return instruction ?? null;
  }
  const combined =
    [redraft?.instruction, instruction].filter(Boolean).join("\n") || null;
  if (
    combined !== null &&
    !teammateInputs.redraft.shape.instruction.safeParse(combined).success
  ) {
    refuse("invalid");
  }
  return combined;
};
/** Refuses to have `read` written again where it can't be, or while nobody can say who may read what was looked up (`found`), as what was written would be lost. Answers whether it still holds, to be written on. */
export const requireRedraft = (
  row: Row,
  draft: Draft,
  read: { card: Card; fresh: boolean } | undefined,
  found: Check
): boolean => {
  if (
    !canRedraft(row, draft) ||
    (read?.card.state !== "writing" &&
      read?.card.actions.includes("redraft") !== true)
  ) {
    refuse("changed");
  }
  if (found === "unavailable") {
    refuse("unavailable");
  }
  return read?.fresh === true && found === "current";
};
/** What `by` asked for with `redraft`, where nothing was asked before. */
export const firstAsked = (
  by: string | null,
  redraft: Job["redraft"]
): NonNullable<Proof["asked"]> =>
  redraft ? [{ by, text: redraft.instruction ?? "" }] : [];
/** The reply the first remark on `draft` was about, while `next` rests on all that did: it is written on from it, with the same looked up, pinned and granted. */
export const aboutStill = (draft: Draft, next: Proof) => {
  const last = proofOf(draft);
  return last !== null &&
    draft.body !== null &&
    JSON.stringify(last.found) === JSON.stringify(next.found) &&
    last.grantIds.every((id) => next.grantIds.includes(id)) &&
    last.pins.every((pin) =>
      next.pins.some((each) => JSON.stringify(each) === JSON.stringify(pin))
    )
    ? last.about
    : undefined;
};
/**
 * What `user` made of `draft` themselves, where they did. Not once a colleague
 * edited any version of it: their words may be in it, and have to go when they
 * do.
 */
export const rewritingOf = (
  draft: Draft,
  user: string,
  { body }: Input<"redraft">
) =>
  editorsOf(draft).some((editor) => editor !== user) ||
  draft.body === null ||
  body === draft.body
    ? undefined
    : body;
export const keepsPrior = (
  draft: Draft,
  goesOn: boolean,
  removed: readonly number[]
): boolean =>
  (goesOn || draft.proof === null) &&
  removed.length === 0 &&
  !(
    draft.state === "writing" &&
    draft.job !== null &&
    jobOf(draft).redraft?.keeps === false
  );
export const redraftJobOf = (
  draft: Draft,
  by: string,
  key: Pick<Input<"redraft">, "generation" | "instruction">,
  redraft: boolean,
  keeps: boolean
): string | null => {
  if (!redraft) {
    return null;
  }
  const found =
    proofOf(draft)?.found?.workflow ??
    (draft.job === null ? undefined : jobOf(draft).redraft?.found);
  const job: Job = {
    by,
    generation: key.generation,
    redraft: {
      instruction: withAsked(draft, by, key.instruction),
      keeps,
      ...(found === undefined ? {} : { found }),
    },
  };
  return JSON.stringify(job);
};
export const previousFoundOf = (
  proof: Proof | null,
  redraft: Job["redraft"]
): { workflow: string } | undefined =>
  proof?.found ??
  (redraft?.found === undefined ? undefined : { workflow: redraft.found });
/**
 * What of `draft` the next version is written on. What was written with the
 * access of someone erased is no text to go on with, and no word of theirs is
 * said again. Where another reviewer reads the reply, remarks whose text went
 * away are kept out of the prompt too so they never return through the body.
 */
export const writtenOn = (
  draft: Draft,
  redraft: Job["redraft"],
  gone: Gone,
  reviewers: readonly string[]
): Pick<
  Writing,
  "added" | "earlier" | "previous" | "previousFound" | "readers" | "rewritten"
> & { soleOnly?: true } => {
  const proof = proofOf(draft);
  const previousFound = previousFoundOf(proof, redraft);
  if (proof === null || redraft === null || ownerGone(draft, gone)) {
    return previousFound === undefined ? {} : { previousFound };
  }
  const { asked = [], reader, readers = [], rewritten } = proof;
  const otherReads = (by: string | null) =>
    reviewers.some((reviewer) => reviewer !== by);
  const hidden = (each: (typeof asked)[number]) =>
    gone.has(each.by) ||
    (otherReads(each.by) && (each.textGone === true || !redraft.keeps));
  const usedPrivate = asked.some(
    (each) =>
      !hidden(each) &&
      (each.textGone === true || !redraft.keeps) &&
      (each.text !== "" || (each.added?.length ?? 0) > 0)
  );
  // The last is what this one is written for.
  const earlier = asked
    .slice(0, -1)
    .flatMap((each) => (each.text === "" || hidden(each) ? [] : [each.text]));
  return {
    // Also where its text went: the remarks were made of it.
    readers: [...new Set([reader, ...readers])],
    ...(previousFound !== undefined && { previousFound }),
    ...(earlier.length > 0 && { earlier }),
    ...(usedPrivate && { soleOnly: true as const }),
    added: asked.flatMap((each) => (hidden(each) ? [] : (each.added ?? []))),
    ...(redraft.keeps &&
      draft.body !== null && {
        previous: { ...proof, body: rewritten ?? draft.body },
        ...(rewritten !== undefined && { rewritten: true }),
      }),
  };
};

import { isRecord } from "@grasp-os/shared/json";

import {
  answerText,
  approvedText,
  followingIn,
  followingSteps,
} from "./after-approval.ts";
import type { Seen } from "./after-approval.ts";
import {
  StepEditError,
  documentOf,
  listAt,
  newStepId,
  own,
  pointerOf,
  sourceOf,
  stepAt,
  stepIdsOf,
  stepRecordAt,
} from "./draft-document.ts";
import type { Inserted, JsonRecord } from "./draft-document.ts";
import { mentions } from "./expression-reads.ts";

// The branch on an approval's answer: added after it, no reply told from a
// refusal in it, and the steps that follow put under its Yes.

/** A branch called `title` on no answer to `step` in time: Yes where none came, No for what `declined` does. */
const noReplyBranch = (
  document: JsonRecord,
  step: JsonRecord,
  title: string,
  declined: readonly unknown[]
): JsonRecord => ({
  id: newStepId("noReply", stepIdsOf(document)),
  type: "if",
  title,
  condition: { $expr: answerText(step, "unanswered") },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: [...declined],
});

/**
 * `source` with a branch called `title` right after the step with ID `id`,
 * which asks for approval: Yes once it was approved in time, No for a
 * refusal or no answer. Plain steps of the draft, both ways empty: what
 * follows still runs either way, until its builder moves it into one. With
 * `noReply`, its No holds a branch of that title, which tells no answer
 * from a refusal.
 */
export const branchOnAnswer = (
  source: string,
  id: string,
  title: string,
  noReply?: string
): Inserted => {
  const document = documentOf(source);
  const pointer = pointerOf(source, id);
  const { list, index, step } = stepAt(document, pointer);
  if (step.type !== "decide") {
    throw new StepEditError(`${id} asks nobody.`);
  }
  const made = newStepId("approved", stepIdsOf(document));
  list.splice(index + 1, 0, {
    id: made,
    type: "if",
    title,
    condition: { $expr: approvedText(step) },
    // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
    then: [],
    else:
      noReply === undefined ? [] : [noReplyBranch(document, step, noReply, [])],
  });
  return {
    source: sourceOf(document),
    id: made,
    pointer: `${pointer.slice(0, pointer.lastIndexOf("/"))}/${index + 1}`,
  };
};

/** Where the branch on a yes right after step `id`, which asks for approval, stands, where nothing in its No tells no answer from a refusal yet; none otherwise. */
const undividedNo = (document: JsonRecord, id: string): string | undefined => {
  const { into } = followingIn(document, id);
  if (into === undefined) {
    return undefined;
  }
  const pointer = pointerOf(sourceOf(document), into);
  const no = own(stepAt(document, pointer).step, "else");
  const divided =
    Array.isArray(no) &&
    no.some(
      (each) =>
        isRecord(each) &&
        each.type === "if" &&
        mentions(
          each.condition,
          ({ name, member }) => name === id && member === "timedOut"
        )
    );
  return divided ? undefined : pointer;
};

/** Whether no answer to step `id` may get a way of its own (`partNoReply`): it has a time limit, and a refusal goes the same way now. */
export const mayPartNoReply = (source: string, id: string): boolean => {
  const document = documentOf(source);
  const { step } = stepAt(document, pointerOf(source, id));
  return (
    typeof step.timeout === "string" && undividedNo(document, id) !== undefined
  );
};

/**
 * `source` with no answer to step `id` told from a refusal, by a branch
 * called `title` in the No of the branch on its yes. What that No held is
 * what a refusal does, as before; no answer starts with nothing to do.
 */
export const partNoReply = (
  source: string,
  id: string,
  title: string
): Inserted => {
  const document = documentOf(source);
  const branch = undividedNo(document, id);
  if (branch === undefined) {
    throw new StepEditError("The steps changed since they were shown.");
  }
  const { step } = stepAt(document, pointerOf(source, id));
  const no = listAt(document, { step: branch, path: "else" });
  const made = noReplyBranch(document, step, title, no);
  no.splice(0, no.length, made);
  return {
    source: sourceOf(document),
    id: String(made.id),
    pointer: `${branch}/else/0`,
  };
};

/**
 * `source` with the steps that follow step `id` put under Yes: of the
 * branch it is, or, for a step that asks for approval, of the branch on its
 * yes right after it, at its end, or else of one called `title` added there
 * (`branchOnAnswer`). They keep their order and
 * their IDs, and what they read stays before them. `seen` is what their
 * builder saw: refused when others follow by now, when the step they'd go
 * under decides otherwise or holds something, as after someone else's
 * write, or when something outside reads them, as they may not have run.
 */
export const underYes = (
  source: string,
  id: string,
  seen: Seen,
  title: string
): Inserted => {
  const before = followingSteps(source, id);
  if (
    seen.steps.length === 0 ||
    JSON.stringify(before.seen) !== JSON.stringify(seen)
  ) {
    throw new StepEditError("The steps changed since they were shown.");
  }
  if (!before.movable) {
    throw new StepEditError(
      "Some act on the answer, or what they give is read outside them."
    );
  }
  const asks = stepRecordAt(source, pointerOf(source, id))?.type === "decide";
  const held = asks ? before.into : id;
  const branch =
    held === undefined
      ? branchOnAnswer(source, id, title)
      : { source, id: held, pointer: pointerOf(source, held) };
  const document = documentOf(branch.source);
  const { list, index } = stepAt(document, branch.pointer);
  const yes = listAt(document, { step: branch.pointer, path: "then" });
  yes.push(...list.splice(index + 1));
  return { ...branch, source: sourceOf(document) };
};

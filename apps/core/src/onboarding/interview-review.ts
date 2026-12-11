import { RECORD_FIELDS } from "@grasp-os/shared/admin/interviews";
import type { RecordField } from "@grasp-os/shared/admin/interviews";
import type {
  InterviewLine,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { interviewPhases } from "@grasp-os/shared/interview-links";
import {
  interviewReviewSchema,
  reviewProblems,
} from "@grasp-os/shared/interview-review";
import type { InterviewReview } from "@grasp-os/shared/interview-review";
import type { InterviewKind } from "@grasp-os/shared/onboarding";

import { defaultModelOf, modelSettings, models } from "../models.ts";
import type { Took } from "./store.ts";

// How one interview did its job, for Grasp's staff (GRA-2604): once
// someone agreed to theirs, the store asks the careful model to read the
// conversation and grade it (the store's `reviewNext`). Staff read the
// review in the admin beside the person's name. Everyone who talks agreed
// that their shared lines are read as how their team works and their views
// are counted anonymously (`participationNotice`): Grasp's staff are not
// among the readers of what they said. So a review says how the interview
// went and nothing of what was said in it. How it could carry what someone
// said to staff all the same, and what stops each:
//
// - The model quoting them, or retelling a detail of theirs (a tool, a
//   customer, a number, a complaint about their manager): a review has no
//   field that holds words. It is three grades, problem kinds with the
//   part of the interview each was in, and parts of the record left open,
//   each one of a fixed list (`@grasp-os/shared/interview-review`). An
//   answer is read with that schema alone: a field it doesn't name (a
//   note, a reason, a quote) is dropped and never stored, and a value
//   outside a list is refused whole, so that review is absent and tried
//   again (`reviewNext`).
// - The model naming a colleague: there is no text a name could be in,
//   and the model is told nobody's name (the person is "them").
// - Words smuggled through the choices (what someone said steering which
//   grades and kinds come out): at most a few bits, of one interview, and
//   the same choices whatever was said; nothing that says what.
// - A review outliving what it was of: it goes with its interview in the
//   same transaction, on a delete, a new start, a removal from the list or
//   an erasure (the store's `#erase`), and when its person withdraws. One
//   written while any of those happened is thrown away as it ends
//   (`#reviewMark`).
// - A model reading what it may not: only an interview agreed to by
//   someone taking part who hasn't withdrawn is read, and of it only the
//   lines they kept: a line they removed holds nothing (`removedLine`).
// - The company's own admin reading it: it leaves the store only in the
//   admin's snapshot (admin-snapshot.ts), which only Grasp's signed
//   request reads, never `/rpc` or any session.
// - What was said reaching a log: a failure is logged by its kind of
//   error alone, never the answer.

/** What a review is written from: one agreed interview, as kept. */
export interface ReviewInput {
  kind: InterviewKind;
  /** The conversation, with the lines they removed left out. */
  lines: { from: InterviewLine["from"]; text: string }[];
  /** The part it ended in. */
  phase: InterviewProgress["phase"];
  /** Facts written down and kept, and those they took out in the read-back. */
  facts: number;
  out: number;
}

/** What each part of the record is, as the model is told. */
const fieldWords: Record<RecordField, string> = {
  trigger: "what starts one",
  done: "when one is done",
  steps: "the steps, in order",
  handoffs: "who it goes to and from",
  waits: "where it waits, and for what",
  exceptions: "what goes differently, and how often",
  decisions: "what they decide by",
  workarounds: "their own lists and workarounds",
  volume: "how many there are",
  time: "how long one takes",
  rework: "how many come in wrong",
  result: "what done right looks like",
  cases: "a real case they walked through",
  terms: "their own words for things",
  next: "who gets it after them",
};

const reviewSystem = `You are Grasp's reviewer. Stephen, Grasp's AI interviewer, interviewed someone about how their work runs. Read the conversation and say how well the interview did its job. You judge Stephen, never the person or their work.

Answer in JSON with these fields:
- coverage: whether their work was covered: "good" (every part an interview should bring was asked and answered), "mixed" (some was left out) or "poor" (little of it was).
- flow: whether the conversation moved: "good", "mixed" or "poor". It is worse for every stall and every time it went in circles.
- understanding: whether Stephen understood them: "good", "mixed" or "poor". It is worse for everything he wrote down or built on that they didn't mean, and for every fact they took out when he read it back.
- problems: each problem the interview had, once per part it was in. kind is one of: "stalled" (an answer didn't come, or Stephen didn't move on), "circled" (he asked the same again, or went back over what was covered), "misunderstood" (he wrote down or built on what they didn't mean), "cut_short" (it ended before its parts were through). part is the part of the interview it was in, one of: ${interviewPhases.map((part) => `"${part}"`).join(", ")}. An empty list when it had none.
- open: the parts of the record the interview left open, from this list: ${RECORD_FIELDS.map((field) => `"${field}" (${fieldWords[field]})`).join(", ")}. An empty list when it brought them all, and for a team lead's interview, which is about the team's work as a whole.

Answer with these fields only, each with one of the values given. Never quote the conversation, never name anyone or anything from it, and never add a field.`;

/** What the model is asked, from one interview. */
const promptOf = (input: ReviewInput): string =>
  [
    input.kind === "lead"
      ? "A team lead's interview, about their team's work as a whole."
      : "An interview about one piece of someone's work.",
    `It ended in the part "${input.phase}". Stephen wrote down ${String(input.facts + input.out)} facts; they took out ${String(input.out)} when he read them back.`,
    "The conversation:",
    ...input.lines.map(
      ({ from, text }) => `${from === "stephen" ? "Stephen" : "Them"}: ${text}`
    ),
  ].join("\n");

/**
 * `review` as kept: each problem once in each part, and each part of the
 * record once, in the order their lists have them, so the same review is
 * the same JSON.
 */
const keptOf = (review: InterviewReview): InterviewReview => ({
  coverage: review.coverage,
  flow: review.flow,
  understanding: review.understanding,
  problems: reviewProblems.flatMap((kind) =>
    [
      ...new Set(
        review.problems
          .filter((problem) => problem.kind === kind)
          .map(({ part }) => part)
      ),
    ].map((part) => ({ kind, part }))
  ),
  open: RECORD_FIELDS.filter((field) => review.open.includes(field)),
});

/**
 * The review of one interview, from the careful model, as the store keeps
 * it: only what the review's schema names (`interviewReviewSchema`).
 * Throws when no model answers or its answer doesn't fit.
 */
export const reviewInterview = async (
  env: Env,
  input: ReviewInput,
  count: (took: Took) => void
): Promise<InterviewReview> => {
  const model = defaultModelOf(await modelSettings(env));
  const { output, usage } = await models(env).call({
    model,
    purpose: "onboarding.review",
    trigger: { type: "system" },
    work: { onboarding: true },
    effort: "medium",
    system: reviewSystem,
    input: promptOf(input),
    schema: interviewReviewSchema,
  });
  count({
    purpose: "interviews",
    model,
    tokensIn: usage.inputTokens,
    tokensCached: usage.cacheRead,
    tokensOut: usage.outputTokens,
  });
  return keptOf(interviewReviewSchema.parse(output));
};

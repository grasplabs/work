import { RECORD_FIELDS } from "@grasp-os/shared/admin/interviews";
import type { RecordField } from "@grasp-os/shared/admin/interviews";
import type {
  InterviewLine,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { interviewPhases } from "@grasp-os/shared/interview-links";
import {
  canonicalReview,
  interviewReviewSchema,
  wentWell,
} from "@grasp-os/shared/interview-review";
import type {
  InterviewReview,
  ReviewProblem,
  ReviewTotals,
} from "@grasp-os/shared/interview-review";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import type { InterviewKind } from "@grasp-os/shared/onboarding";

import { defaultModelOf, modelSettings, models } from "../models.ts";
import type { Took } from "./store.ts";

// How one interview did its job (GRA-2604): once someone agreed to theirs,
// the store asks the careful model to read the conversation and grade it
// (the store's `reviewNext`), and keeps the review. Grasp's staff read
// only what a company's reviews come to (`reviewTotalsOf`), in the admin.
// Everyone who talks agreed, under the participation notice from version
// 3 (`participationNotice`, `reviewedFromNotice`), that their shared lines
// are read as how their team works, their views are counted anonymously,
// and an automated check rates how the interview did its job, in fixed
// categories, which Grasp sees for the company as a whole and never what
// anyone said. So a review says how the interview went and nothing of what
// was said, and no one review leaves core. How it could reach staff all
// the same, or reach further than the notice says, and what stops each:
//
// - Reviewing someone who wasn't told: only an interview whose person
//   agreed to take part under notice 3 or later, before it began, is ever
//   read (`#reviewsDue`, and again as the review is written,
//   `#reviewMark`). One agreed under an older notice never is, even after
//   they agree to the new one to add something.
// - Staff reading one person's review, or anything beside their name: no
//   review leaves the store. The admin's snapshot carries the company's
//   totals alone, and none while fewer than `minTeamShown` interviews are
//   reviewed, the floor every count of what was said goes by: with one or
//   two, a total would be theirs. What remains: staff who read the totals
//   before and after one more review, and know whose interview it was
//   from when each finished (the admin shows that, for support), can tell
//   how that one went. Accepted: it says how the interviewer did, in
//   fixed categories, never what was said.
// - The model quoting them, or retelling a detail of theirs (a tool, a
//   customer, a number, a complaint about their manager): a review has no
//   field that holds words. It is three grades, problem kinds with the
//   part of the interview each was in, and parts of the record left open,
//   each one of a fixed list (`@grasp-os/shared/interview-review`). An
//   answer is read with that schema alone: a field it doesn't name (a
//   note, a reason, a quote) is dropped and never stored, and a value
//   outside a list is refused whole, so that review is absent and tried
//   again (`reviewNext`). And only counts of it leave core.
// - The model naming a colleague: there is no text a name could be in,
//   and the model is told nobody's name (the person is "them").
// - Words smuggled through the choices (what someone said steering which
//   grades and kinds come out): at most a few bits, of one interview, and
//   counted with at least four others before staff see any; nothing that
//   says what. Nor through their order or repeats: a review is kept in
//   its one form (`canonicalReview`), whatever order the model answered
//   in.
// - A review outliving what it was of: it goes with its interview in the
//   same transaction, on a delete, a new start, a removal from the list or
//   an erasure (the store's `#erase`), when its person withdraws, when
//   what counts of it changes (a fact they approved edited or revoked,
//   `#admissionChanged`) and when they take a line out (`#keepErased`).
//   One written while any of those happened is thrown away as it ends
//   (`#reviewMark`, which every save moves on).
// - A model reading what it may not: only an interview that counts (agreed
//   to, `agreedAt`) of someone taking part who hasn't withdrawn is read,
//   and of it only the lines they kept: a line they removed holds nothing
//   (`removedLine`).
// - The company's own admin reading the totals: they leave the store only
//   in the admin's snapshot (admin-snapshot.ts), which only Grasp's signed
//   request reads, never `/rpc` or any session.
// - What was said reaching a log: a failure is logged by its kind of
//   error alone, never the answer.

/**
 * The first participation notice that tells people their interview is
 * reviewed (`participationNotice`): one agreed under an older one never
 * is.
 */
export const reviewedFromNotice = 3;

/**
 * What `reviews` come to, for Grasp's staff: how many, how many went
 * well, and how many had each kind of problem; or null while there are
 * fewer than `minTeamShown`, as no count of what was said stands for
 * fewer people, so no total is one person's.
 */
export const reviewTotalsOf = (
  reviews: readonly InterviewReview[]
): ReviewTotals | null => {
  if (reviews.length < minTeamShown) {
    return null;
  }
  const had = (kind: ReviewProblem): number =>
    reviews.filter((review) =>
      review.problems.some((problem) => problem.kind === kind)
    ).length;
  return {
    reviewed: reviews.length,
    well: reviews.filter(wentWell).length,
    problems: {
      stalled: had("stalled"),
      circled: had("circled"),
      misunderstood: had("misunderstood"),
      cut_short: had("cut_short"),
    },
  };
};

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
  return canonicalReview(interviewReviewSchema.parse(output));
};

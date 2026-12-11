import { z } from "zod";

import { RECORD_FIELDS } from "./admin/interviews.ts";
import { interviewPhases } from "./interview-links.ts";

// How one interview did its job (GRA-2604): a review the company's own
// core writes once someone agreed to theirs, under a notice that tells
// them so (core's onboarding/interview-review.ts), and keeps. It says how
// the interview went, never what was said: it is made only of the fixed
// words below, a grade for each of three things, the kinds of problem it
// had and the part each was in, and the parts of the record it left open.
// There is no field for words of its own, so nothing anyone said can ride
// along in one. No review leaves core: Grasp's staff read only the totals
// of a company's reviews (`ReviewTotals`), once there are enough of them.

/** How well one side of an interview went. */
export const reviewGrades = ["good", "mixed", "poor"] as const;
export type ReviewGrade = (typeof reviewGrades)[number];

/**
 * What can go wrong in an interview, by kind: it stalled (an answer
 * didn't come, or Stephen didn't move on), went in circles (the same
 * question again, or back over ground already covered), Stephen
 * misunderstood (wrote down or built on what they didn't mean), or it was
 * cut short (it ended before its parts were through).
 */
export const reviewProblems = [
  "stalled",
  "circled",
  "misunderstood",
  "cut_short",
] as const;
export type ReviewProblem = (typeof reviewProblems)[number];

/** The most problems one review names: each kind once in each part. */
const problemsMost = reviewProblems.length * interviewPhases.length;

/**
 * One interview's review: whether the person's work was covered, whether
 * the conversation moved, and whether Stephen understood them; each
 * problem it had and the part of the interview it was in; and the parts
 * of the record the interview left open. Read with `z.object`, as the
 * admin's snapshot is, so a field a later core adds is dropped, not
 * refused.
 */
export const interviewReviewSchema = z.object({
  coverage: z.enum(reviewGrades),
  flow: z.enum(reviewGrades),
  understanding: z.enum(reviewGrades),
  problems: z
    .array(
      z.object({
        kind: z.enum(reviewProblems),
        part: z.enum(interviewPhases),
      })
    )
    .max(problemsMost),
  open: z.array(z.enum(RECORD_FIELDS)).max(RECORD_FIELDS.length),
});
export type InterviewReview = z.output<typeof interviewReviewSchema>;

/**
 * `review` in its one form: each kind of problem once in each part, kinds
 * in `reviewProblems`' order and parts in `interviewPhases`', and each
 * part of the record once, in `RECORD_FIELDS`' order. Whatever order a
 * model answers in, the same review is the same JSON, so the order says
 * nothing: core keeps this form and the admin shows it.
 */
export const canonicalReview = (review: InterviewReview): InterviewReview => ({
  coverage: review.coverage,
  flow: review.flow,
  understanding: review.understanding,
  problems: reviewProblems.flatMap((kind) =>
    interviewPhases
      .filter((part) =>
        review.problems.some(
          (problem) => problem.kind === kind && problem.part === part
        )
      )
      .map((part) => ({ kind, part }))
  ),
  open: RECORD_FIELDS.filter((field) => review.open.includes(field)),
});

/** Whether an interview went well: every side of it good, and no problem in it. */
export const wentWell = (review: InterviewReview): boolean =>
  review.coverage === "good" &&
  review.flow === "good" &&
  review.understanding === "good" &&
  review.problems.length === 0;

/**
 * What a company's reviews come to, as Grasp's staff read them in the
 * admin's snapshot: how many interviews are reviewed, how many of those
 * went well (`wentWell`), and how many had each kind of problem, in any
 * part. Never one interview's: core sends none while fewer than
 * `minTeamShown` are reviewed. Read with `z.object`, as the snapshot is.
 */
export const reviewTotalsSchema = z.object({
  reviewed: z.int().nonnegative(),
  well: z.int().nonnegative(),
  problems: z.object({
    stalled: z.int().nonnegative(),
    circled: z.int().nonnegative(),
    misunderstood: z.int().nonnegative(),
    cut_short: z.int().nonnegative(),
  }),
});
export type ReviewTotals = z.output<typeof reviewTotalsSchema>;

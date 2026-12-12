import { z } from "zod";

// How one interview did its job (GRA-2604): a review the company's own
// core writes once someone agreed to theirs, under a notice that tells
// them so (core's onboarding/interview-review.ts), and keeps. It says how
// the interview went, never what was said: it is made only of the fixed
// words below, a grade for each of three things and the kinds of problem
// it had: exactly what the totals count, and nothing more. There is no field for words of its own, so nothing anyone said can ride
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

/**
 * One interview's review: whether the person's work was covered, whether
 * the conversation moved, and whether Stephen understood them; and the
 * kinds of problem it had. Read with `z.object`, so a field a model adds
 * is dropped, not kept.
 */
export const interviewReviewSchema = z.object({
  coverage: z.enum(reviewGrades),
  flow: z.enum(reviewGrades),
  understanding: z.enum(reviewGrades),
  problems: z.array(z.enum(reviewProblems)).max(reviewProblems.length),
});
export type InterviewReview = z.output<typeof interviewReviewSchema>;

/**
 * `review` in its one form: each kind of problem once, in
 * `reviewProblems`' order. Whatever order a model answers in, the same
 * review is the same JSON, so the order says nothing: core keeps this
 * form.
 */
export const canonicalReview = (review: InterviewReview): InterviewReview => ({
  coverage: review.coverage,
  flow: review.flow,
  understanding: review.understanding,
  problems: reviewProblems.filter((kind) => review.problems.includes(kind)),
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
 * went well (`wentWell`), and how many had each kind of problem. Never one interview's: core sends none while fewer than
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

/** The grading criteria shared by client and lab interviews. */
export const reviewRubric = `You are Grasp's reviewer. Stephen, Grasp's AI interviewer, interviewed someone about how their work runs. Read the conversation and say how well the interview did its job. You judge Stephen, never the person or their work.

Answer in JSON with these fields:
- coverage: whether their work was covered: "good" (every part an interview should bring was asked and answered), "mixed" (some was left out) or "poor" (little of it was).
- flow: whether the conversation moved: "good", "mixed" or "poor". It is worse for every stall and every time it went in circles.
- understanding: whether Stephen understood them: "good", "mixed" or "poor". It is worse for everything he wrote down or built on that they didn't mean, and for every fact they took out when he read it back.
- problems: each kind of problem the interview had, once, from: "stalled" (an answer didn't come, or Stephen didn't move on), "circled" (he asked the same again, or went back over what was covered), "misunderstood" (he wrote down or built on what they didn't mean), "cut_short" (it ended before its parts were through). An empty list when it had none.`;

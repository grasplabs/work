import type { LabRow } from "@grasp-os/shared/interview-lab";
import { wentWell } from "@grasp-os/shared/interview-review";
import type { ReviewProblem } from "@grasp-os/shared/interview-review";

import { average } from "./words.ts";

/** What a group of interviews shows, from what was recorded for each. */
export interface Summary {
  invited: number;
  completed: number;
  /** Average score of the scored ones, 0 to 100. */
  score: number | null;
  scored: number;
  rating: number | null;
  rated: number;
  reviewed: number;
  well: number;
  /** How many reviews graded each dimension good. */
  good: { coverage: number; flow: number; understanding: number };
  facts: number | null;
  durationMs: number | null;
  /** Review problems, the most frequent first. */
  problems: [ReviewProblem, number][];
}

export const summarize = (rows: readonly LabRow[]): Summary => {
  const completed = rows.filter((row) => row.completedAt !== null);
  const reviews = rows.flatMap((row) =>
    row.review === null ? [] : [row.review]
  );
  const scores = rows.flatMap((row) =>
    row.score === undefined ? [] : [row.score]
  );
  const ratings = rows.flatMap((row) =>
    row.rating === null ? [] : [row.rating]
  );
  const timed = completed.filter((row) => row.durationMs > 0);
  const problems = new Map<ReviewProblem, number>();
  for (const problem of reviews.flatMap((review) => review.problems)) {
    problems.set(problem, (problems.get(problem) ?? 0) + 1);
  }
  const good = (dimension: "coverage" | "flow" | "understanding") =>
    reviews.filter((review) => review[dimension] === "good").length;
  return {
    invited: rows.length,
    completed: completed.length,
    score: average(scores),
    scored: scores.length,
    rating: average(ratings),
    rated: ratings.length,
    reviewed: reviews.length,
    well: reviews.filter(wentWell).length,
    good: {
      coverage: good("coverage"),
      flow: good("flow"),
      understanding: good("understanding"),
    },
    facts: average(completed.map((row) => row.facts)),
    durationMs: average(timed.map((row) => row.durationMs)),
    problems: [...problems].toSorted((a, b) => b[1] - a[1]),
  };
};

/** Where interviews stand, across every invite: the operational picture. */
export const statusCounts = (rows: readonly LabRow[]) => {
  const count = (status: LabRow["status"]) =>
    rows.filter((row) => row.status === status).length;
  const emailed = rows.filter((row) => row.email !== undefined);
  return {
    invited: count("invited"),
    opened: count("opened"),
    started: count("started"),
    completed: count("completed"),
    revoked: count("revoked"),
    emailed: emailed.length,
    sent: emailed.filter((row) => row.delivery === "sent").length,
    failed: emailed.filter((row) => row.delivery === "failed").length,
    pending: emailed.filter((row) => row.delivery === "pending").length,
    returning: rows.filter((row) => row.returning === true).length,
  };
};

import type {
  AnonymousBenchmark,
  LabRow,
  RoleFit,
} from "@grasp-os/shared/interview-lab";
import { wentWell } from "@grasp-os/shared/interview-review";
import type { ReviewProblem } from "@grasp-os/shared/interview-review";

import { average, reveals, rolePlayOf } from "./words.ts";
import type { Reveal } from "./words.ts";

/**
 * One interview as the results count it: a current one's row, or what one
 * that expired left (`archivedOutcome`, marked `archived`).
 */
export type Outcome = { archived?: true } & Pick<
  LabRow,
  | "version"
  | "locale"
  | "persona"
  | "personaName"
  | "score"
  | "weightedScore"
  | "rating"
  | "facts"
  | "corrections"
  | "durationMs"
  | "review"
  | "roleReview"
  | "metrics"
  | "recordedMs"
  | "status"
  | "createdAt"
  | "completedAt"
>;

/**
 * An expired interview's statistics as an outcome: it was completed, its
 * audio is gone, and of its time only its month is known, so it counts
 * from the month's first moment. Only completed interviews leave one, so it
 * never counts toward a completion rate.
 */
export const archivedOutcome = ({
  month,
  ...benchmark
}: AnonymousBenchmark): Outcome => {
  const at = Date.parse(`${month}-01T00:00:00Z`);
  return {
    ...benchmark,
    archived: true,
    status: "completed",
    createdAt: at,
    completedAt: at,
  };
};

// Invitations awaiting a choice count in Overview. Their placeholder
// profile and mail language are not the participant’s role or language.
export const outcomesOf = ({
  rows,
  benchmarks,
}: {
  rows: readonly LabRow[];
  benchmarks: readonly AnonymousBenchmark[];
}): Outcome[] => [
  ...rows.filter((row) => !row.awaitingChoice),
  ...benchmarks.map(archivedOutcome),
];

/**
 * What the role-play reviews of a group of interviews estimate, summed.
 * Only reviewed interviews count: a missing review is unknown, not zero.
 */
export interface RoleSummary {
  reviewed: number;
  adherence: Record<RoleFit, number>;
  consistency: Record<RoleFit, number>;
  /** Reviewed interviews played off script, still counted everywhere. */
  off: number;
  /** Found facts by how each first came up. */
  revealed: Record<Reveal, number>;
  /** Found facts, however they first came up. */
  found: number;
  /** The interviewer's distinct notes, checked against the participant's words. */
  supported: number;
  unsupported: number;
  uncertain: number;
  /** Reviewed interviews with at least one possibly unsupported note. */
  flagged: number;
}

const fits = (values: readonly RoleFit[]): Record<RoleFit, number> => ({
  consistent: values.filter((value) => value === "consistent").length,
  mixed: values.filter((value) => value === "mixed").length,
  different: values.filter((value) => value === "different").length,
  unclear: values.filter((value) => value === "unclear").length,
});

export const summarizeRoles = (rows: readonly Outcome[]): RoleSummary => {
  const reviews = rows.flatMap((row) =>
    row.roleReview === undefined ? [] : [row.roleReview]
  );
  const total = (key: Reveal | "supported" | "unsupported" | "uncertain") =>
    reviews.reduce((sum, review) => sum + review[key], 0);
  const revealed = {
    volunteered: total("volunteered"),
    prompted: total("prompted"),
    probed: total("probed"),
    unclassified: total("unclassified"),
  };
  return {
    reviewed: reviews.length,
    adherence: fits(reviews.map((review) => review.adherence)),
    consistency: fits(reviews.map((review) => review.consistency)),
    off: rows.filter((row) => rolePlayOf(row) === "off").length,
    revealed,
    found: reveals.reduce((sum, reveal) => sum + revealed[reveal], 0),
    supported: total("supported"),
    unsupported: total("unsupported"),
    uncertain: total("uncertain"),
    flagged: reviews.filter((review) => review.unsupported > 0).length,
  };
};

/**
 * The current interviews the participant started, completed ones included,
 * revoked ones too once completed: what completion rates and kept audio
 * count against. Expired ones leave statistics only when completed, so
 * they never count.
 */
export const startedOf = <Row extends Outcome>(rows: readonly Row[]): Row[] =>
  rows.filter(
    (row) =>
      row.archived !== true &&
      (row.completedAt !== null || row.status === "started")
  );

/** What a group of interviews shows, from what was recorded for each. */
export interface Summary {
  /** Current interviews, started or not. */
  invited: number;
  /** Current interviews started (`startedOf`): what the completion rate counts against. */
  started: number;
  /** Of those, the ones completed: never more than `started`. */
  completed: number;
  /** Expired interviews kept as anonymous statistics, all completed. */
  archived: number;
  /** Completed interviews, current and expired: what the averages count. */
  finished: number;
  /** Average score of the scored ones, 0 to 100: each persona fact counts once. */
  score: number | null;
  scored: number;
  /** Average weighted score, 0 to 100: deeper facts count more. Only revisions with fact depths have one. */
  weighted: number | null;
  weightedScored: number;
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
  roles: RoleSummary;
}

export const summarize = (rows: readonly Outcome[]): Summary => {
  const current = rows.filter((row) => row.archived !== true);
  const started = startedOf(rows);
  const completed = rows.filter((row) => row.completedAt !== null);
  const reviews = rows.flatMap((row) =>
    row.review === null ? [] : [row.review]
  );
  const scores = rows.flatMap((row) =>
    row.score === undefined ? [] : [row.score]
  );
  const weighted = rows.flatMap((row) =>
    row.weightedScore === undefined ? [] : [row.weightedScore]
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
    invited: current.length,
    started: started.length,
    completed: started.filter((row) => row.completedAt !== null).length,
    archived: rows.length - current.length,
    finished: completed.length,
    score: average(scores),
    scored: scores.length,
    weighted: average(weighted),
    weightedScored: weighted.length,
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
    roles: summarizeRoles(rows),
  };
};

/**
 * Where interviews stand, across every invite: the operational picture.
 * An invite was emailed when it has a delivery: the address itself is
 * erased after the contact retention period, its delivery never.
 */
export const statusCounts = (rows: readonly LabRow[]) => {
  const count = (status: LabRow["status"]) =>
    rows.filter((row) => row.status === status).length;
  const emailed = rows.filter((row) => row.delivery !== undefined);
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

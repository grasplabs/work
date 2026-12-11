import type { RunFilterStatus } from "@grasp-os/shared/run-filter";
import type { ListedRun, RunStatus } from "@grasp-os/shared/workflows";

// What Workflows › Runs narrows its log to on the page, over the runs
// core listed for the status in the address: a day of the week's chart
// (the UTC day a run started, as core counts the week), a workflow, and
// words typed in the search. Pure, so the page only draws them; and how
// long a run took, in the words its row says it in.

/** The log's narrowing on the page. */
export interface RunsView {
  /** A UTC day of the week's chart, `YYYY-MM-DD`. */
  day?: string;
  /** A workflow, by its ID. */
  workflow?: string;
  /** Words typed in the search; "" for none. */
  query: string;
}

/** Whether `view` narrows the log at all. */
export const isNarrowed = ({ day, workflow, query }: RunsView): boolean =>
  day !== undefined || workflow !== undefined || query.trim() !== "";

/** The UTC day a run started, as core counts the week's days. */
export const dayOfRun = ({ createdAt }: Pick<ListedRun, "createdAt">): string =>
  new Date(createdAt).toISOString().slice(0, 10);

/** The status filter a run falls under, as core's filter sorts them. */
export const filterStatusOf = (status: RunStatus): RunFilterStatus => {
  if (status === "waiting" || status === "failed") {
    return status;
  }
  return status === "completed" || status === "cancelled" ? "done" : "running";
};

/**
 * The runs `view` lets through, in their order: started on its day, of
 * its workflow, and holding what was typed in any of `wordsOf` (its
 * workflow's name, who started it, its ID), whatever its case.
 */
export const runsIn = <Run extends ListedRun>(
  runs: readonly Run[],
  view: RunsView,
  wordsOf: (run: Run) => readonly string[],
  locale: string
): Run[] => {
  const wanted = view.query.trim().toLocaleLowerCase(locale);
  return runs.filter(
    (run) =>
      (view.day === undefined || dayOfRun(run) === view.day) &&
      (view.workflow === undefined || run.workflowId === view.workflow) &&
      (wanted === "" ||
        wordsOf(run).some((words) =>
          words.toLocaleLowerCase(locale).includes(wanted)
        ))
  );
};

/** How many runs fall under each status filter, and all of them. */
export type StatusCounts = Readonly<Record<RunFilterStatus | "all", number>>;

/** How many of `runs` fall under each status filter, and all of them. */
export const countsOf = (runs: readonly ListedRun[]): StatusCounts => {
  const counts = {
    all: runs.length,
    waiting: 0,
    running: 0,
    failed: 0,
    done: 0,
  };
  for (const { status } of runs) {
    counts[filterStatusOf(status)] += 1;
  }
  return counts;
};

/** How long a run took, in milliseconds; undefined while it hasn't ended. */
export const tookMs = ({
  createdAt,
  endedAt,
}: Pick<ListedRun, "createdAt" | "endedAt">): number | undefined =>
  endedAt === null
    ? undefined
    : Math.max(0, Date.parse(endedAt) - Date.parse(createdAt));

const units = [
  { unit: "day", seconds: 86_400 },
  { unit: "hour", seconds: 3600 },
  { unit: "minute", seconds: 60 },
  { unit: "second", seconds: 1 },
] as const;

/**
 * `ms` in its two largest whole units, the second left out where it is
 * none ("12s", "2m 14s", "3h", "2d 4h"), as `locale` writes units narrow
 * and lists them.
 */
export const durationWords = (ms: number, locale: string): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const at = units.findIndex((each) => seconds >= each.seconds);
  const [largest, next] = units.slice(at === -1 ? units.length - 1 : at);
  const parts =
    largest === undefined
      ? []
      : [
          { unit: largest.unit, amount: Math.floor(seconds / largest.seconds) },
          ...(next === undefined
            ? []
            : [
                {
                  unit: next.unit,
                  amount: Math.floor(
                    (seconds % largest.seconds) / next.seconds
                  ),
                },
              ]),
        ].filter(({ amount }, index) => index === 0 || amount > 0);
  return new Intl.ListFormat(locale, { type: "unit", style: "narrow" }).format(
    parts.map(({ unit, amount }) =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "narrow",
      }).format(amount)
    )
  );
};

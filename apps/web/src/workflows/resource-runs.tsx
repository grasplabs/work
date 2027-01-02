import type { DecisionView } from "@grasp-os/shared/decisions";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type { DataTableColumn } from "@grasp-os/ui/components/data-table";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { HistoryIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { formatDateTime } from "../format.ts";
import type { Names, VersionLabels } from "./activity-words.ts";
import { versionName } from "./activity-words.ts";
import { RunStatusBadge } from "./run-detail.tsx";
import { runSourceLabels } from "./run-status.ts";
import { durationWords, tookMs } from "./runs-view.ts";
import { WaitingForAiProvider, starterOf } from "./runs.tsx";

// An independent workflow's runs (GRA-674), newest first, the latest page,
// as core lists them for its builders, who see every run
// (`workflowResources.runs`). A run its engine holds for a
// decision says so, with the way to answer it, as the Runs log does. Each
// row opens the run's own page (run-page.tsx).

const styles = stylex.create({
  // Its status over what it waits for.
  status: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
  },
  // What it waits for, a sentence: a few words a line where the table is
  // too narrow for its columns, as on a phone, never one.
  waits: { minWidth: "9rem" },
  // Decide, under its status, over the row's press area so it stays its
  // own. Not the column's `control`: that holds one line, and this cell
  // holds two.
  above: { position: "relative", zIndex: 1 },
});

/** Which empty list of runs stands there, by who reads it and what is known. */
type NoRunsCase =
  /** The reader's own alone: they use the workflow, and don't build it. */
  | "own"
  /** Its builders', and no version of it was ever published. */
  | "unpublished"
  /** Its builders', once published, or where that isn't known. */
  | "live";

/**
 * No runs yet, where a list of them would stand: what will, and, for its
 * builders, that a test of the draft isn't a run and where it shows. The
 * way on (`children`), where the list has one.
 */
export const NoRuns = ({
  of,
  children,
}: {
  of: NoRunsCase;
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const about = {
    own: t`Only your own runs show here.`,
    unpublished: t`Live runs show here once you publish it. Tests use sample answers and show their results in Flow.`,
    live: t`Each run of the published workflow shows here. Tests use sample answers and show their results in Flow.`,
  } satisfies Record<NoRunsCase, string>;
  return (
    <Empty size={children === undefined ? "sm" : "default"}>
      <EmptyHeader>
        <EmptyMedia icon={HistoryIcon} variant="icon" />
        <EmptyTitle>
          {of === "own" ? t`You haven't run it yet` : t`No live runs yet`}
        </EmptyTitle>
        <EmptyDescription>{about[of]}</EmptyDescription>
      </EmptyHeader>
      {children === undefined ? null : <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
};

/** How many runs a page of a workflow's runs holds. */
const runsPageSize = 20;

/** The open decisions the reader may answer, by the run that waits for each. */
type Decisions = ReadonlyMap<string, string>;

/**
 * Its status as a Badge: a held run with a decision the reader may answer
 * waits for that decision, with Decide beside it, standing over the row's
 * press area; and what it waits for while its AI provider fails.
 */
const RunStatus = ({
  run,
  decision,
}: {
  run: WorkflowResourceRun;
  decision: string | undefined;
}) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.status)}>
      <RunStatusBadge
        status={decision === undefined ? run.status : "waiting"}
      />
      {decision === undefined ? null : (
        <span {...stylex.props(styles.above)}>
          <TextLink asChild variant="plain">
            <Link params={{ decision }} to="/decisions/$decision">
              {t`Decide`}
            </Link>
          </TextLink>
        </span>
      )}
      {run.aiProvider === undefined ? null : (
        <Text as="span" color="muted" size="xs" style={styles.waits}>
          <WaitingForAiProvider wait={run.aiProvider} />
        </Text>
      )}
    </span>
  );
};

/** A workflow's runs' columns, under their headers' words. */
const runColumns = (words: {
  decisions: Decisions;
  person: (run: WorkflowResourceRun) => string;
  sourceOf: (run: WorkflowResourceRun) => string;
  started: string;
  source: string;
  version: string;
  /** A version as people call it everywhere: its label, as History has it. */
  versionOf: (version: number) => string;
  by: string;
  took: string;
  /** How long an ended run took, in words. */
  tookOf: (run: WorkflowResourceRun) => string;
  status: string;
}): DataTableColumn<WorkflowResourceRun>[] => [
  {
    id: "started",
    header: words.started,
    value: (run) => run.createdAt,
    cell: (run) => formatDateTime(run.createdAt),
  },
  // Beside when it started, so it shows on a phone too. It wraps for what
  // a run waits for, a sentence.
  {
    id: "status",
    header: words.status,
    value: (run) => run.status,
    cell: (run) => (
      <RunStatus
        decision={
          run.endedAt === null ? words.decisions.get(run.id) : undefined
        }
        run={run}
      />
    ),
    wrap: true,
  },
  // On a phone a row is when it started, how it stands and how long it
  // took: the rest is on the run's own page, a press away.
  {
    id: "source",
    header: words.source,
    value: words.sourceOf,
    hideBelow: "sm",
  },
  {
    id: "version",
    header: words.version,
    value: (run) => run.version,
    cell: (run) => words.versionOf(run.version),
    hideBelow: "sm",
  },
  {
    id: "by",
    header: words.by,
    value: words.person,
    hideBelow: "sm",
  },
  {
    id: "took",
    header: words.took,
    value: (run) => tookMs(run) ?? -1,
    text: words.tookOf,
    cell: words.tookOf,
    align: "end",
  },
];

/**
 * A workflow's runs for its builders, newest first, on the library's Data
 * table as the tables pattern has it: when it started names the row; then
 * its status, what started it, its version, whom it acts for and how long
 * it took. The whole row opens its page.
 */
export const WorkflowRunsTable = ({
  workflow,
  runs,
  decisions,
  names,
  labels,
}: {
  workflow: string;
  runs: WorkflowResourceRun[];
  /** The answers its runs wait for that the reader may give. */
  decisions: readonly DecisionView[];
  names: Names;
  /**
   * Each version's label, as History names it, by its number; undefined
   * when the versions couldn't be read, when each is named by its number.
   */
  labels: VersionLabels;
}) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  if (runs.length === 0) {
    // A version is labelled as it first goes live: none means none ever was.
    return (
      <NoRuns of={labels?.size === 0 ? "unpublished" : "live"}>
        <Button asChild size="sm" variant="outline">
          <Link params={{ workflow }} replace to="/workflows/$workflow">
            {t`Back to Flow`}
          </Link>
        </Button>
      </NoRuns>
    );
  }
  const columns = runColumns({
    // Each run's latest, as they come latest first.
    decisions: new Map(decisions.toReversed().map(({ run, id }) => [run, id])),
    person: (run) => starterOf(names, run.principal),
    sourceOf: ({ source }) => i18n._(runSourceLabels[source]),
    started: t`Started`,
    source: t`What started it`,
    version: t`Version`,
    versionOf: (version) => versionName(labels, version),
    by: t({ message: "Who", context: "whom a run acts for" }),
    took: t({ message: "Duration", context: "how long a workflow run took" }),
    tookOf: (run) => {
      const took = tookMs(run);
      return took === undefined ? "" : durationWords(took, i18n.locale);
    },
    status: t`Status`,
  });
  return (
    <DataTable
      aria-label={t`Runs`}
      columns={columns}
      density="compact"
      getRowId={(run) => run.id}
      onRowClick={(run) => {
        void navigate({
          to: "/workflows/$workflow/runs/$run",
          params: { workflow, run: run.id },
        });
      }}
      pageSize={runsPageSize}
      rows={runs}
      unit={{ one: t`run`, other: t`runs` }}
    />
  );
};

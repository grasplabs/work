import { aiProviderIdSchema, aiProviders } from "@grasp-os/shared/ai-providers";
import { runsPageSize } from "@grasp-os/shared/workflows";
import type {
  ListedRun,
  RunAiProviderWait,
  RunStatus,
} from "@grasp-os/shared/workflows";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type {
  DataTableColumn,
  DataTableEmptyState,
} from "@grasp-os/ui/components/data-table";
import { Text } from "@grasp-os/ui/components/text";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";

import { formatSince } from "../format.ts";
import { personOf } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import { runStatusLabels, runToneOf } from "./run-status.ts";
import { durationWords, tookMs } from "./runs-view.ts";
import { exactlyWhen, whenOf } from "./when-words.ts";

// Runs as Workflows › Runs lists them, in the prototype's runs log
// (grasplabs/prototype `components/runs-log.tsx`): the workflow and the
// version it ran, when it started (in full under the pointer), how long
// it took, who started it, and what happened, as a Badge in the words
// every run is said in (run-status.ts). A run waiting for a decision the
// reader may answer has Decide beside it, its own press. The whole row
// opens the run, on its workflow's runs, where what it returned or why it
// failed is read.

const styles = stylex.create({
  // A result, Decide beside it, and under them what it waits for.
  outcome: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
  },
  result: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
  },
  log: { display: "grid", rowGap: space["2"] },
  // Decide, over the row's press area so it stays its own. Not the
  // column's `control`: that holds one line, and this cell may hold two.
  above: { position: "relative", zIndex: 1 },
  // The version a run ran, quiet after its workflow's name.
  version: {
    marginInlineStart: space["1"],
    color: colors.subtleForeground,
    fontVariantNumeric: "tabular-nums",
  },
  figures: { fontVariantNumeric: "tabular-nums" },
  going: { color: colors.mutedForeground },
});

/** A run's status, in words, in the page's language. */
const runStatusLabel = (status: RunStatus): string =>
  i18n._(runStatusLabels[status]);

/**
 * What a run waits for when its AI provider failed a model call, in words:
 * what the provider showed, by what was seen, and since when. It goes on
 * by itself once calls work.
 */
export const WaitingForAiProvider = ({ wait }: { wait: RunAiProviderWait }) => {
  const { t } = useLingui();
  const since = formatSince(wait.since);
  const provider = aiProviderIdSchema.safeParse(wait.provider);
  const label = provider.success
    ? aiProviders[provider.data].label
    : wait.provider;
  switch (wait.trouble) {
    case "refused": {
      return t`Waiting for ${ph({ label })}, which has been refusing its key since ${ph({ since })}. The run goes on by itself once ${ph({ label })} accepts it.`;
    }
    case "not_answering": {
      return t`Waiting for ${ph({ label })}, which hasn't responded since ${ph({ since })}. The run goes on by itself once ${ph({ label })} responds.`;
    }
    case "limiting": {
      return t`Waiting for ${ph({ label })}, which has been limiting requests since ${ph({ since })}. The run goes on by itself once ${ph({ label })} responds normally.`;
    }
    default: {
      return wait.trouble satisfies never;
    }
  }
};

/**
 * What happened: the status, with the link to the decision it waits for
 * when the person may answer it (core sends it only then).
 */
const RunOutcome = ({ run }: { run: ListedRun }) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.outcome)}>
      <span {...stylex.props(styles.result)}>
        <Badge size="sm" variant={runToneOf(run.status)}>
          {runStatusLabel(run.status)}
        </Badge>
        {run.decision === undefined ? null : (
          <Button asChild size="xs" style={styles.above} variant="outline">
            <Link params={{ decision: run.decision }} to="/decisions/$decision">
              {t`Decide`}
            </Link>
          </Button>
        )}
      </span>
      {run.status === "queued" && run.aiProvider !== undefined ? (
        <Text as="span" color="muted" size="xs">
          <WaitingForAiProvider wait={run.aiProvider} />
        </Text>
      ) : null}
    </span>
  );
};

/** Who started a run, as the log says it: "You", or them by name. */
export const starterOf = (names: Names, userId: string): string =>
  userId === names.me ? i18n._(msg`You`) : personOf(names, userId);

/** The runs log's columns, under their headers' words. */
const logColumns = (words: {
  names: Names;
  /** Each workflow by the name people see, by its ID; its own name where missing. */
  workflows: ReadonlyMap<string, string>;
  workflow: string;
  started: string;
  took: string;
  by: string;
  result: string;
  /** A version as people call it everywhere: "v3". */
  versionOf: (version: number) => string;
  /** How long a run that hasn't ended has taken: it goes on. */
  going: string;
}): DataTableColumn<ListedRun>[] => [
  {
    id: "workflow",
    header: words.workflow,
    value: (run) => words.workflows.get(run.workflowId) ?? run.name,
    cell: (run) => (
      <>
        {words.workflows.get(run.workflowId) ?? run.name}
        {run.version > 0 ? " " : null}
        {run.version > 0 ? (
          <span {...stylex.props(styles.version)}>
            {words.versionOf(run.version)}
          </span>
        ) : null}
      </>
    ),
  },
  {
    id: "started",
    header: words.started,
    value: (run) => run.createdAt,
    // Under the pointer, the cell's title: the time to the second.
    text: (run) => exactlyWhen(run.createdAt, i18n.locale),
    cell: (run) => (
      <time dateTime={run.createdAt}>{whenOf(run.createdAt, i18n)}</time>
    ),
    sortable: true,
  },
  {
    id: "took",
    header: words.took,
    value: (run) => tookMs(run) ?? -1,
    text: (run) => {
      const took = tookMs(run);
      return took === undefined
        ? words.going
        : durationWords(took, i18n.locale);
    },
    cell: (run) => {
      const took = tookMs(run);
      return took === undefined ? (
        <span {...stylex.props(styles.going)}>{words.going}</span>
      ) : (
        <span {...stylex.props(styles.figures)}>
          {durationWords(took, i18n.locale)}
        </span>
      );
    },
    align: "end",
    sortable: true,
    hideBelow: "sm",
  },
  {
    id: "by",
    header: words.by,
    value: ({ startedBy }) => starterOf(words.names, startedBy.userId),
    hideBelow: "md",
  },
  {
    id: "result",
    header: words.result,
    value: (run) => runStatusLabel(run.status),
    cell: (run) => <RunOutcome run={run} />,
    align: "end",
  },
];

/** How many runs a page of the log holds. */
const logPageSize = 20;

/**
 * The runs log, in the order core lists them (waiting runs first), on the
 * library's Data table as the tables pattern has it: the workflow names the
 * row, the result stands at its end, the count and pages under it; when a
 * run started and how long it took sort it. `more` says core had more than
 * it sent; `empty` what to say when there are none, such as that none
 * match the filters, with the way back to every run.
 */
export const RunsLog = ({
  runs,
  more,
  names,
  workflows,
  empty,
}: {
  runs: ListedRun[];
  more: boolean;
  names: Names;
  workflows: ReadonlyMap<string, string>;
  empty?: Pick<DataTableEmptyState, "description" | "action">;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const columns = logColumns({
    names,
    workflows,
    workflow: t`Workflow`,
    started: t`Started`,
    took: t({ message: "Duration", context: "column: how long a run took" }),
    by: t`Started by`,
    result: t({ message: "Result", context: "column: what happened in a run" }),
    versionOf: (version) => t`v${version}`,
    going: t({
      message: "In progress",
      context: "how long a run took: it hasn't ended",
    }),
  });
  return (
    <div {...stylex.props(styles.log)}>
      <DataTable
        aria-label={t`Runs`}
        columns={columns}
        density="compact"
        emptyState={empty ?? { description: t`Nothing has run yet.` }}
        getRowId={(run) => run.id}
        onRowClick={(run) => {
          void navigate({
            to: "/workflows/$workflow/runs/$run",
            params: { workflow: run.workflowId, run: run.id },
          });
        }}
        pageSize={logPageSize}
        rows={runs}
        unit={{ one: t`run`, other: t`runs` }}
      />
      {more ? (
        <Text color="muted" size="sm">
          {t`Showing the first ${runsPageSize} runs of more.`}
        </Text>
      ) : null}
    </div>
  );
};

import { aiProviderIdSchema, aiProviders } from "@grasp-os/shared/ai-providers";
import { runsPageSize } from "@grasp-os/shared/workflows";
import type {
  ListedRun,
  RunAiProviderWait,
  RunStatus,
} from "@grasp-os/shared/workflows";
import { Badge } from "@grasp-os/ui/components/badge";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type { DataTableColumn } from "@grasp-os/ui/components/data-table";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";

import { formatDateTime, formatSince } from "../format.ts";
import { personOf } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import { runStatusLabels, runToneOf } from "./run-status.ts";

// Runs as the Workflows page and a workflow's page list them, in the
// prototype's runs log (grasplabs/prototype `components/runs-log.tsx`):
// the workflow, when, who started it, and what happened, as a Badge in the
// words every run is said in (run-status.ts). A run waiting for a decision
// links to where it is answered. The whole row opens the run, on its
// workflow's runs, where what it returned or why it failed is read.

const styles = stylex.create({
  // A result over what it waits for, and the way to the decision.
  outcome: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
  },
  log: { display: "grid", rowGap: space["2"] },
  // Decide, under the result, over the row's press area so it stays its
  // own. Not the column's `control`: that holds one line, and this cell
  // holds two.
  above: { position: "relative", zIndex: 1 },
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
 * A run's status as a Badge (`runToneOf`). A queued run also says since when
 * it waits for a working AI provider key.
 */
const RunResult = ({
  status,
  aiProvider,
}: {
  status: RunStatus;
  /** While it is queued for a working AI provider key: since when. */
  aiProvider?: RunAiProviderWait | undefined;
}) => (
  <span {...stylex.props(styles.outcome)}>
    <Badge size="sm" variant={runToneOf(status)}>
      {runStatusLabel(status)}
    </Badge>
    {status === "queued" && aiProvider !== undefined ? (
      <Text as="span" color="muted" size="xs">
        <WaitingForAiProvider wait={aiProvider} />
      </Text>
    ) : null}
  </span>
);

/**
 * What happened: the status, with the link to the decision it waits for
 * when the person may answer it (core sends it only then).
 */
const RunOutcome = ({ run }: { run: ListedRun }) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.outcome)}>
      <RunResult aiProvider={run.aiProvider} status={run.status} />
      {run.decision === undefined ? null : (
        <span {...stylex.props(styles.above)}>
          <TextLink asChild variant="plain">
            <Link params={{ decision: run.decision }} to="/decisions/$decision">
              {t`Decide`}
            </Link>
          </TextLink>
        </span>
      )}
    </span>
  );
};

/** The runs log's columns, under their headers' words. */
const logColumns = (words: {
  names: Names;
  /** Each workflow by the name people see, by its ID; its own name where missing. */
  workflows: ReadonlyMap<string, string>;
  workflow: string;
  when: string;
  by: string;
  result: string;
}): DataTableColumn<ListedRun>[] => [
  {
    id: "workflow",
    header: words.workflow,
    value: (run) => words.workflows.get(run.workflowId) ?? run.name,
  },
  {
    id: "when",
    header: words.when,
    value: (run) => run.createdAt,
    cell: (run) => formatDateTime(run.createdAt),
  },
  {
    id: "by",
    header: words.by,
    value: ({ startedBy }) =>
      startedBy.userId === words.names.me
        ? i18n._(msg`You`)
        : personOf(words.names, startedBy.userId),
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
 * row, the result stands at its end, the count and pages under it. `more`
 * says core had more than it sent; `empty` what to say when there are none,
 * such as that none match the filters.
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
  empty?: string;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const columns = logColumns({
    names,
    workflows,
    workflow: t`Workflow`,
    when: t({ message: "When", context: "column: when a run happened" }),
    by: t`Started by`,
    result: t({ message: "Result", context: "column: what happened in a run" }),
  });
  return (
    <div {...stylex.props(styles.log)}>
      <DataTable
        aria-label={t`Runs`}
        columns={columns}
        density="compact"
        emptyState={{ description: empty ?? t`Nothing has run yet.` }}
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

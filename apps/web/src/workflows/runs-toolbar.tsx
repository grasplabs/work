import { runFilterStatuses } from "@grasp-os/shared/run-filter";
import type { RunFilterStatus } from "@grasp-os/shared/run-filter";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatNumber } from "../format.ts";
import { isRunFilterStatus } from "./page-search.ts";
import { runToneOf } from "./run-status.ts";
import type { StatusCounts } from "./runs-view.ts";

// The bar over Workflows › Runs' log: the status as a segmented row (All,
// Waiting, Running, Failed, Done), each with the dot a run of it has
// everywhere and, where the page knows them, how many runs it holds; the
// workflow to show; and a search through the runs listed, by workflow,
// who started a run or its ID. Under it, while anything filters the log,
// a chip for each filter that takes it away, and Clear all.

/** A status filter's short words in the segmented row. */
export const statusWords: Readonly<Record<RunFilterStatus, MessageDescriptor>> =
  {
    waiting: msg({ message: "Waiting", context: "a filter of runs" }),
    running: msg({ message: "Running", context: "a filter of runs" }),
    failed: msg({ message: "Failed", context: "a filter of runs" }),
    done: msg({ message: "Done", context: "a filter of runs" }),
  };

/** Each status's dot, in the tone a run of it has everywhere. */
const statusTones: Readonly<Record<RunFilterStatus, BadgeVariant>> = {
  waiting: runToneOf("waiting"),
  running: runToneOf("running"),
  failed: runToneOf("failed"),
  done: runToneOf("completed"),
};

/** The value of the status that filters nothing, and of the workflow likewise. */
const all = "all";

const styles = stylex.create({
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  // The workflow and the search, at the bar's end; on a phone, a row of their own.
  end: {
    display: "flex",
    flexWrap: "wrap",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
  workflow: { minWidth: "10rem", maxWidth: "16rem" },
  search: { flexGrow: 1, minWidth: "12rem", maxWidth: "18rem" },
  // A status's words, its dot before them and its count after them.
  status: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  dot: { display: "inline-flex", flexShrink: 0, width: size.severityDot },
  count: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** A status in the row: its dot (none for All), its words, then its count where known. */
const StatusWords = ({
  status,
  words,
  count,
}: {
  status?: RunFilterStatus;
  words: string;
  count: number | undefined;
}) => (
  <span {...stylex.props(styles.status)}>
    {status === undefined ? null : (
      <span aria-hidden="true" {...stylex.props(styles.dot)}>
        <Badge dot variant={statusTones[status]} />
      </span>
    )}
    {words}
    {count === undefined ? null : (
      <span {...stylex.props(styles.count)}>{formatNumber(count)}</span>
    )}
  </span>
);

/** A workflow the bar can show the runs of. */
export interface WorkflowChoice {
  id: string;
  label: string;
}

/** The log's bar: its status, its workflow and its search. */
export const RunsToolbar = ({
  status,
  onStatus,
  counts,
  workflow,
  onWorkflow,
  workflows,
  query,
  onQuery,
}: {
  status: RunFilterStatus | undefined;
  onStatus: (status: RunFilterStatus | undefined) => void;
  /** How many runs each status holds, where the page knows it. */
  counts: StatusCounts | undefined;
  workflow: string | undefined;
  onWorkflow: (workflow: string | undefined) => void;
  workflows: readonly WorkflowChoice[];
  query: string;
  onQuery: (query: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const statuses = runFilterStatuses.map((each) => ({
    value: each,
    words: i18n._(statusWords[each]),
  }));
  const everyWorkflow = t`All workflows`;
  const items = [
    { value: all, label: everyWorkflow },
    ...workflows.map(({ id, label }) => ({ value: id, label })),
  ];
  return (
    <div {...stylex.props(styles.bar)}>
      <ToggleGroup
        aria-label={t`Status`}
        onValueChange={(values: string[]) => {
          const [chosen] = values;
          // Pressing the chosen status again keeps it: one is always chosen.
          if (chosen !== undefined) {
            onStatus(isRunFilterStatus(chosen) ? chosen : undefined);
          }
        }}
        size="sm"
        value={[status ?? all]}
      >
        <ToggleGroupItem value={all}>
          <StatusWords
            count={counts?.all}
            words={t({ message: "All", context: "a filter of runs" })}
          />
        </ToggleGroupItem>
        {statuses.map(({ value, words }) => (
          <ToggleGroupItem key={value} value={value}>
            <StatusWords count={counts?.[value]} status={value} words={words} />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div {...stylex.props(styles.end)}>
        <Select
          items={items}
          onValueChange={(chosen: string | null) => {
            onWorkflow(chosen === null || chosen === all ? undefined : chosen);
          }}
          value={workflow ?? all}
        >
          <SelectTrigger
            aria-label={t`Workflow`}
            size="sm"
            style={styles.workflow}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem label={everyWorkflow} value={all}>
              {everyWorkflow}
            </SelectItem>
            {workflows.map(({ id, label }) => (
              <SelectItem key={id} label={label} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <InputGroup size="sm" style={styles.search}>
          <InputGroupAddon>
            <Icon icon={SearchIcon} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t`Search runs`}
            onValueChange={(value: string) => {
              onQuery(value);
            }}
            placeholder={t`Search runs`}
            type="search"
            value={query}
          />
          <InputGroupClear aria-label={t`Clear search`} />
        </InputGroup>
      </div>
    </div>
  );
};

/** A filter that is set, as a chip: its words, and what takes it away. */
export interface FilterChip {
  key: string;
  words: string;
  remove: () => void;
}

/** A chip for each filter that is set, and Clear all; nothing while none is. */
export const FilterChips = ({
  chips,
  onClear,
}: {
  chips: readonly FilterChip[];
  onClear: () => void;
}) => {
  const { t } = useLingui();
  if (chips.length === 0) {
    return null;
  }
  return (
    <div {...stylex.props(styles.chips)}>
      {chips.map(({ key, words, remove }) => (
        <Badge key={key} onRemove={remove} size="sm" variant="secondary">
          {words}
        </Badge>
      ))}
      <Button onClick={onClear} size="xs" variant="ghost">
        {t`Clear all`}
      </Button>
    </div>
  );
};

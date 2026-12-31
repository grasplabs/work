import type { DecisionPage } from "@grasp-os/shared/decisions";
import type {
  WorkflowActivity,
  WorkflowResourceRun,
} from "@grasp-os/shared/workflow-resources";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { Loaded } from "../core/load-from-core.tsx";
import { formatDateTime } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { activityKey, activityText } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import { ListedCount } from "./listed-count.tsx";
import { WorkflowRunsTable } from "./resource-runs.tsx";
import { SectionCard } from "./section-card.tsx";

// A workflow's Traces, for its builders (prototype `inside-traces.tsx`):
// one thing at a time behind a switch. Runs: every run, a row each (the
// draft is tested on its canvas, test-draft.tsx), each opening the run's page
// (run-page.tsx), which shows what it did step by step. Activity:
// everything that happened to the workflow, in full.

/** Which part of Traces shows. */
export type TracesPart = "runs" | "activity";

const styles = stylex.create({
  traces: { display: "grid", rowGap: space["6"], minWidth: 0 },
  // A part kept while the other shows.
  away: { display: "none" },
});

/** Everything that happened to the workflow, in full. */
const ActivityList = ({
  activity,
  names,
}: {
  activity: Loaded<WorkflowActivity[]>;
  names: Names;
}) => {
  const { t } = useLingui();
  if (activity.state !== "ready") {
    return <NotLoadedState page={activity} />;
  }
  if (activity.data.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyDescription>{t`Nothing has happened yet.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const label = t({
    message: "Activity",
    context: "what a workflow did lately",
  });
  return (
    <SectionCard aria-label={label} flush>
      <ItemGroup separated aria-label={label}>
        {activity.data.map((row) => (
          <Item key={activityKey(row)} size="sm">
            <ItemContent>
              <ItemTitle>{activityText(row, names)}</ItemTitle>
              <ItemDescription>
                <time dateTime={row.at}>{formatDateTime(row.at)}</time>
              </ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </SectionCard>
  );
};

export const Traces = ({
  workflow,
  runs,
  decisions,
  activity,
  names,
  part,
  onPartChange,
  labels,
}: {
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  /** The answers its runs wait for that the reader may give: the first page. */
  decisions: Loaded<DecisionPage>;
  /** Each version's label, as History names it, by its number. */
  labels: ReadonlyMap<number, string> | undefined;
  activity: Loaded<WorkflowActivity[]>;
  names: Names;
  part: TracesPart;
  onPartChange: (part: TracesPart) => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.traces)}>
      <PillTabs
        label={t`What to show of the traces`}
        onChange={onPartChange}
        tabs={[
          {
            value: "runs",
            label: t({
              message: "Runs",
              context: "activity of a workflow: what ran",
            }),
          },
          {
            value: "activity",
            label: t({
              message: "Activity",
              context: "what a workflow did lately",
            }),
            extra: (
              <ListedCount
                count={
                  activity.state === "ready" ? activity.data.length : undefined
                }
              />
            ),
          },
        ]}
        value={part}
      >
        {/* Kept while Activity shows: its page and order stay. */}
        <div {...stylex.props(styles.traces, part !== "runs" && styles.away)}>
          {runs.state === "ready" ? (
            <WorkflowRunsTable
              // Not read, its runs say they wait, without the way to answer.
              decisions={
                decisions.state === "ready" ? decisions.data.items : []
              }
              labels={labels}
              names={names}
              runs={runs.data}
              workflow={workflow}
            />
          ) : (
            <NotLoadedState page={runs} />
          )}
        </div>
        {part === "activity" ? (
          <ActivityList activity={activity} names={names} />
        ) : null}
      </PillTabs>
    </div>
  );
};

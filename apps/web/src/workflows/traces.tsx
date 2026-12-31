import type { DecisionPage } from "@grasp-os/shared/decisions";
import type {
  WorkflowActivity,
  WorkflowResourceRun,
} from "@grasp-os/shared/workflow-resources";
import { workflowRunsListed } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, KeyIcon, UploadIcon } from "@grasp-os/ui/lib/icons";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import { formatDateTime } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { SettingsGroup } from "../settings/section.tsx";
import { activityKey, activityText } from "./activity-words.ts";
import type { Names, VersionLabels } from "./activity-words.ts";
import { ListedCount } from "./listed-count.tsx";
import { WorkflowRunsTable } from "./resource-runs.tsx";
import { RunReadFailed } from "./run-detail.tsx";
import { RunMark } from "./run-mark.tsx";
import { OlderRunsLink, runLooks } from "./runs.tsx";
import { SectionCard } from "./section-card.tsx";
import { useWaitingPages } from "./waiting-pages.ts";

// A workflow's Traces, for its builders (prototype `inside-traces.tsx`):
// one thing at a time behind a switch. Runs: what waits for the reader's
// answer, however old the run that asks, then the newest runs, a row each (the
// draft is tested on its canvas, test-draft.tsx), each opening the run's page
// (run-page.tsx), which shows what it did step by step. Activity:
// everything that happened to the workflow, in full.

/** Which part of Traces shows. */
export type TracesPart = "runs" | "activity";

const styles = stylex.create({
  traces: { display: "grid", rowGap: space["4"], minWidth: 0 },
  // What waits, clear of the runs under it.
  runs: { display: "grid", rowGap: space["6"], minWidth: 0 },
  // What waits, with the way to more of it under its rows.
  waiting: { display: "grid", rowGap: space["2"], minWidth: 0 },
  further: { display: "grid", rowGap: space["2"], justifyItems: "start" },
  // At the end of the pills' line, its words on the table's end, its unseen
  // rim past it.
  older: {
    display: "inline-flex",
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  // A part kept while the other shows.
  away: { display: "none" },
  // Every line's mark in the same box, a run's dot as wide as an icon.
  mark: {
    display: "inline-grid",
    placeItems: "center",
    width: size.iconSm,
    height: size.iconSm,
  },
  // What happened, and when at the line's end; under it on a phone.
  line: {
    display: "flex",
    flexDirection: { default: "row", [media.maxSm]: "column" },
    alignItems: { default: "center", [media.maxSm]: "flex-start" },
    justifyContent: "space-between",
    columnGap: space["4"],
    minWidth: 0,
  },
  when: { fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
});

/** What a line of activity is about, at a glance: how a run stands, a version published, what it may use. */
const ActivityMark = ({ row }: { row: WorkflowActivity }) => {
  if (row.kind === "run") {
    return (
      <RunMark
        look={row.change === "started" ? "going" : runLooks[row.status]}
      />
    );
  }
  return <Icon icon={row.kind === "version" ? UploadIcon : KeyIcon} />;
};

/** How many answers show before the rest are asked for: the runs stay in sight under them. */
const firstWaiting = 5;

/**
 * The answers its runs wait for from the reader, a row each with the way to
 * give it, also of a run older than those the table under it lists: the
 * first few, then those read, then a page at a time, until every one the
 * page's Runs view counts shows. Only once all are read does it say how
 * many "all" is.
 */
const WaitingForYou = ({
  decisions,
  pages: { items, further },
}: {
  decisions: Loaded<DecisionPage>;
  pages: ReturnType<typeof useWaitingPages>;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const title = t`Waiting for you`;
  if (decisions.state !== "ready") {
    return (
      <SettingsGroup flush headOnEdge title={title}>
        <NotLoadedState heading="h3" page={decisions} />
      </SettingsGroup>
    );
  }
  const count = items.length;
  if (count === 0) {
    return null;
  }
  const folded = !all && count > firstWaiting;
  const shown = folded ? items.slice(0, firstWaiting) : items;
  return (
    <div {...stylex.props(styles.waiting)}>
      <SettingsGroup
        actions={
          folded ? (
            <Button
              onClick={() => {
                setAll(true);
              }}
              size="xs"
              variant="ghost"
            >
              {further === null ? t`Show all ${count}` : t`Show more`}
            </Button>
          ) : undefined
        }
        flush
        headOnEdge
        title={title}
      >
        <ItemGroup aria-label={title} separated>
          {shown.map(({ id, description, expiresAt }) => {
            const date = formatDateTime(expiresAt);
            const words = t`Decide`;
            return (
              <Item key={id} size="xs">
                <ItemContent>
                  <ItemTitle>{description}</ItemTitle>
                  <ItemDescription>
                    {t`No answer by ${date}: it closes.`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button asChild size="xs" variant="outline">
                    <Link
                      aria-label={`${words}: ${description}`}
                      params={{ decision: id }}
                      to="/decisions/$decision"
                    >
                      {words}
                    </Link>
                  </Button>
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      </SettingsGroup>
      {folded || further === null ? null : (
        <div {...stylex.props(styles.further)}>{further}</div>
      )}
    </div>
  );
};

/** Everything that happened to the workflow, in full. */
const ActivityList = ({
  activity,
  names,
  labels,
}: {
  activity: Loaded<WorkflowActivity[]>;
  names: Names;
  labels: VersionLabels;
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
          <Item key={activityKey(row)} size="xs">
            <ItemMedia>
              <span {...stylex.props(styles.mark)}>
                <ActivityMark row={row} />
              </span>
            </ItemMedia>
            <ItemContent>
              <div {...stylex.props(styles.line)}>
                <ItemTitle>
                  <Text as="span" size="sm">
                    {activityText(row, names, labels)}
                  </Text>
                </ItemTitle>
                <Text as="span" color="muted" size="xs">
                  <time dateTime={row.at} {...stylex.props(styles.when)}>
                    {formatDateTime(row.at)}
                  </time>
                </Text>
              </div>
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
  failure,
  onRetry,
}: {
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  /** The answers its runs wait for that the reader may give: the first page. */
  decisions: Loaded<DecisionPage>;
  /** Each version's label, as History names it, by its number. */
  labels: VersionLabels;
  activity: Loaded<WorkflowActivity[]>;
  names: Names;
  part: TracesPart;
  onPartChange: (part: TracesPart) => void;
  /** Why what shows may be behind: a follow or a read of its runs failed (live-runs.ts). */
  failure: string | undefined;
  /** Reads its runs again, and follows them anew. */
  onRetry: () => void;
}) => {
  const { t } = useLingui();
  const waiting = useWaitingPages(workflow, decisions);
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
        // Core lists the newest runs only: the way to the rest is on the
        // pills' line while the runs show, never under the fold.
        trailing={
          part === "runs" &&
          runs.state === "ready" &&
          runs.data.length >= workflowRunsListed ? (
            <span {...stylex.props(styles.older)}>
              <OlderRunsLink workflow={workflow} />
            </span>
          ) : undefined
        }
        value={part}
        wrap
      >
        {/* Kept while Activity shows: its page and order stay. */}
        <div {...stylex.props(styles.runs, part !== "runs" && styles.away)}>
          <RunReadFailed failure={failure} retry={onRetry} />
          <WaitingForYou decisions={decisions} pages={waiting} />
          {runs.state === "ready" ? (
            <WorkflowRunsTable
              // Not read, its runs say they wait, without the way to answer.
              decisions={decisions.state === "ready" ? waiting.items : []}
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
          <ActivityList activity={activity} labels={labels} names={names} />
        ) : null}
      </PillTabs>
    </div>
  );
};

import type {
  RunActivity,
  RunActivityWorkflow,
} from "@grasp-os/shared/workflows";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { formatNumber } from "../format.ts";
import { RunsDitherChart, useDayPick } from "./runs-dither-chart.tsx";
import { EndingDot, useChartDays, WeekReadout } from "./runs-week.tsx";

// Workflows › Runs' head: the week of runs as the Workflows page draws it
// (runs-week.tsx, runs-dither-chart.tsx), with Refresh at the end of its
// head, read again as the page loads it. Pressing a day's column pins it
// as the log's filter, and pressing it again lets it go. Under the chart,
// the workflows that ran in the week, busiest first, each a pill with its
// runs and, where any failed, a crimson dot and their count: pressing one
// filters the log to it. The busiest few show; Show all shows the rest.

/** How many workflows show before Show all. */
const shownWorkflows = 6;

const styles = stylex.create({
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["6"],
    padding: space["6"],
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: space["4"],
  },
  // By workflow: under the chart, apart from it by a hairline.
  workflows: {
    display: "grid",
    rowGap: space["3"],
    paddingBlockStart: space["5"],
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    maxWidth: "100%",
    minHeight: size.controlSm,
    margin: 0,
    paddingInline: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.full,
    backgroundColor: {
      default: "transparent",
      [media.hover]: { default: "transparent", ":hover": colors.accent },
    },
    color: colors.bodyForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    cursor: "pointer",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  // The workflow the log is filtered to: filled, its edge gone into the fill.
  pinned: {
    backgroundColor: {
      default: colors.accent,
      [media.hover]: { default: colors.accent, ":hover": colors.accent },
    },
    borderColor: "transparent",
    color: colors.foreground,
    // Forced colours draw no fill: the chosen one is underlined.
    textDecorationLine: { default: "none", [media.forcedColors]: "underline" },
  },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  count: {
    flexShrink: 0,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  failed: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["1"],
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  // The heading, and Show all at its end.
  workflowsHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["4"],
    minHeight: size.controlSm,
  },
});

/** Names listed as units are: "Invoice check, 21 runs, 2 failed". */
const unitsOf = (parts: readonly string[], locale: string): string =>
  new Intl.ListFormat(locale, { type: "unit", style: "short" }).format(parts);

/**
 * The workflows that ran in the week, busiest first, then the most failed;
 * the busiest few, Show all for the rest. The one the log is filtered to
 * stays shown, so it can be let go of here.
 */
const ByWorkflow = ({
  workflows,
  names,
  chosen,
  onChoose,
}: {
  workflows: readonly RunActivityWorkflow[];
  names: ReadonlyMap<string, string>;
  chosen: string | undefined;
  onChoose: (workflow: string | undefined) => void;
}) => {
  const { t, i18n } = useLingui();
  const id = useId();
  const [all, setAll] = useState(false);
  const labelOf = (workflow: RunActivityWorkflow): string =>
    names.get(workflow.workflowId) ?? workflow.name;
  const ran = workflows
    .filter(({ started }) => started > 0)
    .toSorted(
      (one, other) =>
        other.started - one.started ||
        other.failed - one.failed ||
        labelOf(one).localeCompare(labelOf(other), i18n.locale)
    );
  if (ran.length === 0) {
    return null;
  }
  const shown = all
    ? ran
    : ran.filter(
        (workflow, at) => at < shownWorkflows || workflow.workflowId === chosen
      );
  return (
    <section aria-labelledby={id} {...stylex.props(styles.workflows)}>
      <div {...stylex.props(styles.workflowsHead)}>
        <Heading id={id} level={3} size="2xs">
          {t`By workflow`}
        </Heading>
        {ran.length > shownWorkflows ? (
          <Button
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
            size="xs"
            variant="ghost"
          >
            {all ? t`Show fewer` : t`Show all`}
          </Button>
        ) : null}
      </div>
      <ul {...stylex.props(styles.pills)}>
        {shown.map((workflow) => {
          const label = labelOf(workflow);
          const pressed = workflow.workflowId === chosen;
          // By the names the catalogue knows these counts by.
          const { started: runs, failed } = workflow;
          const runWords = plural(runs, { one: "# run", other: "# runs" });
          const failedWords = plural(failed, {
            one: "# failed",
            other: "# failed",
          });
          return (
            <li key={workflow.workflowId}>
              <button
                aria-label={unitsOf(
                  failed > 0
                    ? [label, runWords, failedWords]
                    : [label, runWords],
                  i18n.locale
                )}
                aria-pressed={pressed}
                onClick={() => {
                  onChoose(pressed ? undefined : workflow.workflowId);
                }}
                type="button"
                {...stylex.props(
                  styles.pill,
                  pressed && styles.pinned,
                  focusRing
                )}
              >
                <span {...stylex.props(styles.name)}>{label}</span>
                <span {...stylex.props(styles.count)}>
                  {formatNumber(workflow.started)}
                </span>
                {workflow.failed > 0 ? (
                  <span {...stylex.props(styles.failed)}>
                    <EndingDot ending="failed" />
                    {formatNumber(workflow.failed)}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

/**
 * The week's runs over Workflows › Runs' log: what started and how it
 * ended, a day pinned as the log's filter by pressing its column, and the
 * workflows that ran, each pressed to filter the log to it.
 */
export const RunsActivity = ({
  activity,
  names,
  day,
  onDay,
  workflow,
  onWorkflow,
  onRefresh,
}: {
  activity: RunActivity;
  /** Each workflow by the name people see, by its ID. */
  names: ReadonlyMap<string, string>;
  /** The day the log is filtered to (`YYYY-MM-DD`), if any. */
  day: string | undefined;
  onDay: (day: string | undefined) => void;
  /** The workflow the log is filtered to, by its ID, if any. */
  workflow: string | undefined;
  onWorkflow: (workflow: string | undefined) => void;
  /** Reads the page again: the week, today and the log. */
  onRefresh: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const days = activity.days.slice(-7);
  const at = days.findIndex((each) => each.day === day);
  const pick = useDayPick({
    day: at === -1 ? undefined : at,
    pin: (index) => {
      onDay(index === undefined ? undefined : days[index]?.day);
    },
  });
  const chartDays = useChartDays(days);
  const held = pick.active === undefined ? undefined : days[pick.active];
  return (
    <Card asChild aria-label={t`Last 7 days`} padding="none">
      <section>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.head)}>
            <WeekReadout days={days} held={held} />
            <Button
              errorText={t`Not refreshed`}
              loadingText={t`Refreshing`}
              onClick={onRefresh}
              size="sm"
              variant="ghost"
            >
              <Icon icon={RefreshCwIcon} />
              {t`Refresh`}
            </Button>
          </div>
          <RunsDitherChart
            days={chartDays}
            label={t`Runs a day, the last 7 days: press a day to show its runs`}
            pick={pick}
            pressable
          />
          <ByWorkflow
            chosen={workflow}
            names={names}
            onChoose={onWorkflow}
            workflows={activity.workflows}
          />
        </div>
      </section>
    </Card>
  );
};

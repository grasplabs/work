import type { RunActivityDay } from "@grasp-os/shared/workflows";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { ChartDay } from "./runs-dither-chart.tsx";

// The week of runs as the Workflows page and Workflows › Runs head their
// chart (runs-dither-chart.tsx), in the rhythm of Settings › Storage's
// head: one line, its figure in the heading's size at 500 and the period
// in the quiet words after it ("53 runs in the last 7 days"), and under
// it how they ended, each behind a dot in its ink on the chart (completed
// pine, failed crimson, waiting amber), so the line is the chart's
// legend too. The day in hand (pointed at, focused or pinned) takes the
// week's place in both ("15 runs on Mon, Dec 7"). Only honest counts:
// a share of runs that asked no one says nothing an operator acts on.

/** A day of core's window (`YYYY-MM-DD`, UTC) as a date to write: its noon, so no zone moves it. */
export const dateOfDay = (day: string): Date => new Date(`${day}T12:00:00Z`);

/** Every run started that day, however it ended. */
export const runsOn = (day: RunActivityDay): number =>
  day.completed + day.failed + day.waiting + day.other;

/** A day of core's window as the page names it: "Mon, Dec 7". */
export const dayName = (day: string, i18n: I18n): string =>
  new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(dateOfDay(day));

/** A way runs ended that the head counts, each with its dot. */
type Ending = "completed" | "failed" | "waiting";

/**
 * How `days`' runs ended, each a count in words: completed always, failed
 * and waiting where any did; nothing where none ran.
 */
const endingsOf = (
  days: readonly RunActivityDay[]
): { ending: Ending; words: string }[] => {
  if (days.every((day) => runsOn(day) === 0)) {
    return [];
  }
  const completed = days.reduce((sum, day) => sum + day.completed, 0);
  const failed = days.reduce((sum, day) => sum + day.failed, 0);
  const waiting = days.reduce((sum, day) => sum + day.waiting, 0);
  return [
    {
      ending: "completed" as const,
      words: plural(completed, { one: "# completed", other: "# completed" }),
    },
    ...(failed > 0
      ? [
          {
            ending: "failed" as const,
            words: plural(failed, { one: "# failed", other: "# failed" }),
          },
        ]
      : []),
    ...(waiting > 0
      ? [
          {
            ending: "waiting" as const,
            words: plural(waiting, { one: "# waiting", other: "# waiting" }),
          },
        ]
      : []),
  ];
};

/** How `days`' runs ended, in one line for a screen reader; nothing where none ran. */
export const endedIn = (days: readonly RunActivityDay[]): string =>
  endingsOf(days)
    .map(({ words }) => words)
    .join(" · ");

/** The week's days as the chart draws them and names them to a screen reader. */
export const useChartDays = (days: readonly RunActivityDay[]): ChartDay[] => {
  const { t, i18n } = useLingui();
  const weekday = new Intl.DateTimeFormat(i18n.locale, {
    weekday: "short",
    timeZone: "UTC",
  });
  return days.map((day): ChartDay => {
    const date = dayName(day.day, i18n);
    const runs = runsOn(day);
    const figure =
      runs === 0
        ? t({ message: "No runs", context: "a day on which no workflow ran" })
        : plural(runs, { one: "# run", other: "# runs" });
    return {
      day: day.day,
      runs,
      failed: day.failed,
      weekday: weekday.format(dateOfDay(day.day)),
      name: t({
        message: `${date}: ${figure}`,
        context: "a day of the week's runs chart: its date and its runs",
      }),
      ended: endedIn([day]),
    };
  });
};

const styles = stylex.create({
  readout: { display: "grid", rowGap: space["1"], minWidth: 0 },
  // Settings › Storage's head: the figure in the heading's size at 500, the rest in quiet words.
  headline: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.headingLgLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  figure: {
    fontSize: font.headingLg,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingTitle,
    color: colors.foreground,
  },
  // How they ended: keeps its height on a day without runs, so nothing under it moves.
  endings: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["1"],
    minHeight: font.textSmLine,
    margin: 0,
    padding: 0,
    listStyle: "none",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  ending: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  dot: {
    flexShrink: 0,
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: "50%",
    forcedColorAdjust: "none",
  },
  completed: {
    backgroundColor: {
      default: colors.pine,
      [media.forcedColors]: "CanvasText",
    },
  },
  failed: {
    backgroundColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
  },
  waiting: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
});

/** An ending's dot, in its ink on the chart: the words beside it say it. */
export const EndingDot = ({ ending }: { ending: Ending }) => (
  <span aria-hidden="true" {...stylex.props(styles.dot, styles[ending])} />
);

/**
 * The week's head: how many runs started and how they ended, of the
 * whole week, or of the day in hand (`held`) in its place.
 */
export const WeekReadout = ({
  days,
  held,
}: {
  days: readonly RunActivityDay[];
  held: RunActivityDay | undefined;
}) => {
  const { i18n } = useLingui();
  const shown = held === undefined ? days : [held];
  const runs = shown.reduce((sum, day) => sum + runsOn(day), 0);
  const date = held === undefined ? "" : dayName(held.day, i18n);
  return (
    <div {...stylex.props(styles.readout)}>
      <p {...stylex.props(styles.headline)}>
        {held === undefined ? (
          <Trans>
            <span {...stylex.props(styles.figure)}>
              <Plural one="# run" other="# runs" value={runs} />
            </span>{" "}
            in the last 7 days
          </Trans>
        ) : (
          <Trans>
            <span {...stylex.props(styles.figure)}>
              <Plural one="# run" other="# runs" value={runs} />
            </span>{" "}
            on {date}
          </Trans>
        )}
      </p>
      <ul {...stylex.props(styles.endings)}>
        {endingsOf(shown).map(({ ending, words }) => (
          <li key={ending} {...stylex.props(styles.ending)}>
            <EndingDot ending={ending} />
            {words}
          </li>
        ))}
      </ul>
    </div>
  );
};

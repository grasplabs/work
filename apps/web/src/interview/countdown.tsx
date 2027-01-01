import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { duration, font, media } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { face } from "./face.stylex.ts";
import { usePointedAt } from "./guide-points.ts";
import { budgetMinutes, minutesAt, ticked } from "./progress.ts";
import { fits, pointed } from "./talk.stylex.ts";

// The interview's countdown, its one delight: the minutes and seconds left
// of the one budget (20 minutes), counting down from 20:00 in a pill of glass
// beside the language, with tabular numbers and no leading zero (19:42, 5:00, 0:00).
// Each digit stands in a cell of its own that cannot be seen and only
// clips the roll: when a digit changes, the old one
// slides up and fades as the new one comes in from below, inside the digits' own height, like an airport
// board. Only the digits that change move; the colon is plain text. From 5:00 left it takes the warning colour; at 0:00
// it stands still. Each roll is over within the library's `ui` duration on
// its curve; under reduced motion a digit simply changes. The digits are
// decorative: one hidden line carries the time for a screen reader, and
// the marks (5 minutes, 1 minute, time's up) are said through the page's
// live region, never every second.

const budgetSeconds = budgetMinutes * 60;
/** From this many seconds left the countdown shows the end is near. */
const nearSeconds = 5 * 60;

/**
 * Seconds left at `at`: the budget less the minutes the interview has
 * taken, as Stephen is told them (`minutesAt`), the time away since their
 * last turn already left out, so someone back the next day is where they
 * stopped, not at the end of the clock. Never read at a moment before the
 * interview was last seen at: the screen's clock stands still while the
 * conversation is held or paused, and the time away added meanwhile would
 * otherwise turn the countdown back.
 */
export const secondsLeft = (
  progress: InterviewProgress,
  at: number
): number => {
  const from = Math.max(at, progress.seenAt ?? at);
  return Math.max(
    0,
    Math.round(budgetSeconds - minutesAt(ticked(progress, from), from) * 60)
  );
};

/** Runs `then` once a second until stopped. */
const everySecond = (then: () => void): (() => void) => {
  const id = window.setInterval(then, 1000);
  return () => {
    window.clearInterval(id);
  };
};

/** The time now, again each second while `running`; standing still while it isn't. */
export const useNow = (running: boolean): number => {
  const [now, setNow] = useState(Date.now);
  useEffect(
    () =>
      running
        ? everySecond(() => {
            setNow(Date.now());
          })
        : undefined,
    [running]
  );
  return now;
};

/**
 * Says the countdown at its marks only (5 minutes left, 1 minute left, the
 * end), through the page's one live region, never every second.
 */
export const useCountdownMarks = (left: number, running: boolean): void => {
  const { t } = useLingui();
  let words = "";
  if (running && left === nearSeconds) {
    words = t`5 minutes left`;
  } else if (running && left === 60) {
    words = t`1 minute left`;
  } else if (running && left === 0) {
    words = t`Time’s up`;
  }
  useEffect(() => {
    if (words !== "") {
      announce(words);
    }
  }, [words]);
};

const rollOut = stylex.keyframes({
  from: { transform: "translateY(0)", opacity: 1 },
  to: { transform: "translateY(-25%)", opacity: 0 },
});
const rollIn = stylex.keyframes({
  from: { transform: "translateY(25%)", opacity: 0 },
  to: { transform: "translateY(0)", opacity: 1 },
});

const styles = stylex.create({
  row: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    paddingBlock: "7px",
    paddingInline: { default: "18px", [fits.tight]: "11px" },
    borderRadius: "99px",
    backgroundColor: face.glass,
    backdropFilter: "blur(16px)",
    fontFamily: font.sans,
    fontSize: "1.125rem",
    fontWeight: 500,
    lineHeight: "1.5rem",
    fontVariantNumeric: "tabular-nums",
    color: face.ink,
    transitionProperty: "box-shadow, color",
    transitionDuration: "600ms",
  },
  warning: { color: face.late },
  // One digit's cell: a tabular digit wide and as high as the digits themselves, clipped top and
  // bottom only, so a resting digit is never cut at its sides and a rolling one never stands
  // above or below the others.
  cell: {
    display: "inline-grid",
    width: "1ch",
    height: "1.2em",
    lineHeight: "1.2em",
    overflowX: "visible",
    overflowY: "clip",
    textAlign: "center",
  },
  // Both digits stand in the cell's one place, one rolling out as the other rolls in.
  digit: { gridArea: "1 / 1" },
  out: {
    animationName: { default: rollOut, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "forwards",
    visibility: { default: null, [media.reducedMotion]: "hidden" },
  },
  in: {
    animationName: { default: rollIn, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
});

/** One digit in its cell: the one before rolls up and out as this one rolls in. */
const Digit = ({ value }: { value: string }) => {
  // What stood here before, kept from the render that showed it, so only a change rolls.
  const [shown, setShown] = useState({ now: value, before: "" });
  if (shown.now !== value) {
    setShown({ now: value, before: shown.now });
  }
  return (
    <span aria-hidden="true" {...stylex.props(styles.cell)}>
      {shown.before === "" ? null : (
        <span
          key={`out-${shown.before}-${value}`}
          {...stylex.props(styles.digit, styles.out)}
        >
          {shown.before}
        </span>
      )}
      <span
        key={`in-${value}`}
        {...stylex.props(styles.digit, shown.before !== "" && styles.in)}
      >
        {value}
      </span>
    </span>
  );
};

/** Seconds as the countdown shows them: minutes without a leading zero, then two digits of seconds (19:42, 5:00, 0:00). */
export const clockOf = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** The interview's countdown: the minutes and seconds left, each digit rolling as it changes. */
export const Countdown = ({
  left,
}: {
  /** Seconds left. */
  left: number;
}) => {
  const { t } = useLingui();
  const shown = usePointedAt("time");
  const seconds = Math.max(0, Math.round(left));
  const clock = clockOf(seconds);
  const [minutes = "0", secs = "00"] = clock.split(":");
  return (
    <span
      {...stylex.props(
        styles.row,
        seconds <= nearSeconds && styles.warning,
        shown && pointed.at
      )}
    >
      <span {...stylex.props(visuallyHidden)}>{t`Time left: ${clock}`}</span>
      {/* The tens of minutes only while there are any: 19:42, then 9:59, never 09:59. */}
      {minutes.length > 1 ? <Digit value={minutes.slice(0, 1)} /> : null}
      <Digit value={minutes.slice(-1)} />
      <span aria-hidden="true">:</span>
      <Digit value={secs.slice(0, 1)} />
      <Digit value={secs.slice(1)} />
    </span>
  );
};

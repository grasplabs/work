import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, duration, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Ref } from "react";

import { lightness, rgb, token } from "../brain/dot-ink.ts";
import { peakOf, rowsOf, slotAt, stackOf } from "./runs-dither-layout.ts";
import { headroomPx, RunsDitherPaint } from "./runs-dither-paint.ts";
import type { RunsInks } from "./runs-dither-paint.ts";

// The week of runs on the Workflows page and Workflows › Runs
// (runs-dither-paint.ts), a column a day on a canvas at the screen's own
// pixels, painted again in the theme's inks as the theme changes. Over it
// stands a button a day, its whole slot, its weekday under the column:
// pointing at one, focusing it or pressing it brings its column forward
// and says the day over the chart (`useDayPick`). On the Workflows page
// the card's link to every run lies over the chart, so the card finds the
// column under the pointer; on Workflows › Runs pressing a day pins it as
// the log's filter, and its weekday stays marked. A day's name says it to
// a screen reader, so the canvas itself is hidden from them. The busiest
// day's count stands over its column, and the day in hand's in its place.

/** A day as the chart shows it. */
export interface ChartDay {
  /** The day itself (`YYYY-MM-DD`), which keys it. */
  day: string;
  runs: number;
  failed: number;
  /** Its weekday, short, under its column. */
  weekday: string;
  /** What its button says: its date and its runs. */
  name: string;
  /** How its runs ended, said after its name; empty on a day without runs. */
  ended: string;
}

/** The day in hand: under the pointer, else focused, else pressed. */
export interface DayPick {
  active: number | undefined;
  pressed: number | undefined;
  /** The day under the pointer; none as it leaves. */
  point: (day?: number) => void;
  /** The day focused; none as focus leaves. */
  focus: (day?: number) => void;
  press: (day: number) => void;
}

/** A pressed day kept by the chart's holder, such as a filter: the day, and how it changes. */
export interface DayPin {
  day: number | undefined;
  pin: (day: number | undefined) => void;
}

/**
 * Which day the chart has in hand, and how it came to. A second press
 * lets the day go. The pressed day is the chart's own, or `pinned`'s
 * where its holder keeps it.
 */
export const useDayPick = (pinned?: DayPin): DayPick => {
  const [pointed, setPointed] = useState<number | undefined>();
  const [focused, setFocused] = useState<number | undefined>();
  const [own, setOwn] = useState<number | undefined>();
  const pressed = pinned === undefined ? own : pinned.day;
  return {
    active: pointed ?? focused ?? pressed,
    pressed,
    point: (day) => {
      setPointed(day);
    },
    focus: (day) => {
      setFocused(day);
    },
    press: (day) => {
      if (pinned === undefined) {
        setOwn((was) => (was === day ? undefined : day));
      } else {
        pinned.pin(pinned.day === day ? undefined : day);
      }
    },
  };
};

/** The canvas's height, in CSS pixels: the columns and the room over the tallest for its count. */
const plotPx = 132;
/** How far a count stands over its column, in CSS pixels. */
const countGapPx = 6;

const styles = stylex.create({
  chart: {
    position: "relative",
    display: "grid",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  days: (count: number) => ({
    gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
  }),
  canvas: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    display: "block",
    width: "100%",
    height: `${plotPx}px`,
    pointerEvents: "none",
  },
  // A day's whole slot, over its column and its weekday: no look of its own but its focus ring.
  day: {
    position: "relative",
    display: "grid",
    gridTemplateRows: `${plotPx}px auto`,
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    cursor: "default",
  },
  // A day pressing pins as a filter: the pointer says it can be pressed.
  pressable: { cursor: "pointer" },
  // The column's part of the slot, which a count stands in over its column.
  plot: { position: "relative" },
  count: {
    position: "absolute",
    insetInline: 0,
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
    pointerEvents: "none",
    transitionProperty: "color",
    transitionDuration: duration.hover,
  },
  countAt: (above: number) => ({ insetBlockEnd: `${above}px` }),
  weekday: {
    paddingBlockStart: space["2"],
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    transitionProperty: "color",
    transitionDuration: duration.hover,
  },
  inHand: { color: colors.foreground },
  // The day pinned: its weekday stays marked while another is pointed at.
  pinned: { color: colors.foreground, fontWeight: font.weightMedium },
});

/** The evergreen the runs that didn't fail rise through, foot to top, on a light card and a dark one. */
const grownLight = [
  "--damsko-brand-ink",
  "--damsko-brand-pine",
  "--damsko-mint-deep",
  "--damsko-brand-mint",
] as const;
const grownDark = [
  "--damsko-brand-pine",
  "--damsko-pine",
  "--damsko-brand-mint",
  "--damsko-brand-sea",
] as const;

/** What the chart paints with, read from Damsko's tokens where it stands. */
const inksOf = (element: Element): RunsInks => {
  const dark = lightness(rgb(token(element, "--damsko-card"))) < 0.5;
  return {
    grown: (dark ? grownDark : grownLight).map((name) =>
      rgb(token(element, name))
    ),
    failed: rgb(token(element, "--damsko-destructive")),
    rest: rgb(token(element, "--damsko-muted-foreground")),
    dark,
  };
};

/**
 * Paints the week on `canvas`, held in `paintRef`: sized as the canvas
 * is, at the screen's own pixels, and painted again in the theme's inks
 * as the theme changes. Hands back what stops it.
 */
const paintOn = (
  canvas: HTMLCanvasElement,
  paintRef: { current: RunsDitherPaint | undefined }
): (() => void) => {
  const paint = new RunsDitherPaint(canvas, inksOf(canvas));
  paintRef.current = paint;
  const measure = (): void => {
    const { width, height } = canvas.getBoundingClientRect();
    paint.resize(width, height, window.devicePixelRatio || 1);
  };
  measure();
  const resized = new ResizeObserver(measure);
  resized.observe(canvas);
  const recolour = (): void => {
    paint.recolour(inksOf(canvas));
  };
  // The theme is the root's mode and theme (frame/theme.ts) or the system's.
  const themeWatch = new MutationObserver(recolour);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-mode", "data-theme", "class", "style"],
  });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", recolour);
  return () => {
    resized.disconnect();
    themeWatch.disconnect();
    scheme.removeEventListener("change", recolour);
    paint.destroy();
    paintRef.current = undefined;
  };
};

/** The week's runs, a dithered column a day, with a button a day over it. */
export const RunsDitherChart = ({
  days,
  label,
  pick,
  pressable = false,
  ref,
  style,
}: {
  days: readonly ChartDay[];
  /** What the days together are, for a screen reader. */
  label: string;
  pick: DayPick;
  /** Whether pressing a day does something the pointer should know of, such as filtering. */
  pressable?: boolean;
  /** The chart's box, which a holder finds the day under the pointer by. */
  ref?: Ref<HTMLFieldSetElement>;
  style?: LayoutStyle;
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paintRef = useRef<RunsDitherPaint | undefined>(undefined);
  const reduced = useReducedMotion();
  const id = useId();

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const stop = canvas === null ? undefined : paintOn(canvas, paintRef);
    return () => {
      stop?.();
    };
  }, []);

  // In this order: whether to move at all, before the week arrives under its sweep.
  useEffect(() => {
    paintRef.current?.still(reduced);
  }, [reduced]);

  useEffect(() => {
    paintRef.current?.show(days.map(({ runs, failed }) => ({ runs, failed })));
  }, [days]);

  useEffect(() => {
    paintRef.current?.focus(pick.active);
  }, [pick.active]);

  const most = Math.max(0, ...days.map(({ runs }) => runs));
  const peak = peakOf(days);
  // One count at a time, so the columns stay quiet: the day in hand's, else the busiest's.
  const counted = pick.active ?? peak;

  return (
    <fieldset
      onPointerLeave={() => {
        pick.point();
      }}
      onPointerMove={(event) => {
        const { left, width } = event.currentTarget.getBoundingClientRect();
        pick.point(slotAt(event.clientX - left, width, days.length));
      }}
      ref={ref}
      {...stylex.props(styles.chart, styles.days(days.length), style)}
    >
      <legend {...stylex.props(visuallyHidden)}>{label}</legend>
      <canvas
        aria-hidden="true"
        ref={canvasRef}
        {...stylex.props(styles.canvas)}
      />
      {days.map((day, at) => (
        <button
          aria-describedby={day.ended === "" ? undefined : `${id}-${at}`}
          aria-label={day.name}
          aria-pressed={pick.pressed === at}
          key={day.day}
          onBlur={() => {
            pick.focus();
          }}
          onClick={() => {
            pick.press(at);
          }}
          onFocus={() => {
            pick.focus(at);
          }}
          type="button"
          {...stylex.props(
            styles.day,
            pressable && styles.pressable,
            focusRingInset
          )}
        >
          <span {...stylex.props(styles.plot)}>
            {counted === at ? (
              <span
                aria-hidden="true"
                {...stylex.props(
                  styles.count,
                  styles.countAt(
                    rowsOf(stackOf(day, most, plotPx - headroomPx)) + countGapPx
                  ),
                  pick.active === at && styles.inHand
                )}
              >
                {day.runs}
              </span>
            ) : null}
          </span>
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.weekday,
              pick.active === at && styles.inHand,
              pressable && pick.pressed === at && styles.pinned
            )}
          >
            {day.weekday}
          </span>
          {day.ended === "" ? null : (
            <span id={`${id}-${at}`} {...stylex.props(visuallyHidden)}>
              {day.ended}
            </span>
          )}
        </button>
      ))}
    </fieldset>
  );
};

import type { SeriesChart } from "./chat-chart-schema.ts";
import { barPath, plotHeight, round, ticksOf } from "./chat-chart-shape.ts";
import type { PlotPoint, PlotTick } from "./chat-chart-shape.ts";

// Where two to four series over the same points stand, in CSS pixels: as
// lines, as bars side by side, or as bars one on another. Pure sums, shared
// by the page and the picture, as chat-chart-shape.ts is for one series.

type SeriesType = SeriesChart["type"];

/** Room over the highest line of the grid, and under the lowest, for its value. */
const inset = 8;
/** About how wide one character beside the plot is, and the room after it. */
const characterWidth = 6.8;
const scaleGap = 10;
/** The most one character of a point's name takes, so a name is never cut to fit under its point. */
const nameCharacterWidth = 9;
/** How much of its place a point's bars take, the widest one gets, and the clear room between two. */
const barShare = 0.64;
const barMost = { "grouped-bar": 24, "stacked-bar": 36 } as const;
const barGap = 2;

/** A quiet line across the plot, and the value it stands for. */
export interface GridLine {
  y: number;
  text: string;
}

export interface SeriesShape {
  /** Where the plot starts: after the values beside it. */
  left: number;
  /** How wide the plot is, from there. */
  width: number;
  grid: GridLine[];
  /** Where zero stands; none when the lines don't reach it. */
  base: number | undefined;
  /** Where each point stands across, at the height of its highest value. */
  points: PlotPoint[];
  /** Each series as a line, by its place in the chart; none as bars. */
  lines: { series: number; path: string; points: PlotPoint[] }[];
  /** Each value's bar, by its series and its point; none as lines. */
  bars: { series: number; index: number; path: string }[];
  ticks: PlotTick[];
}

/** The round step that cuts `range` in about three: 1, 2 or 5 times a power of ten. */
const stepOf = (range: number): number => {
  const raw = range / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const digit = raw / power;
  if (digit <= 1) {
    return power;
  }
  if (digit <= 2) {
    return 2 * power;
  }
  return digit <= 5 ? 5 * power : 10 * power;
};

/** The round values from under `least` to over `most`. */
const roundValues = (least: number, most: number): number[] => {
  // Values all alike, or as good as, still get a scale around them.
  const spread = most - least;
  const range =
    spread > Math.abs(most) * 1e-9 ? spread : Math.abs(most) / 2 || 1;
  const step = stepOf(range);
  const first = Math.floor(least / step);
  const last = Math.max(first + 1, Math.ceil(most / step));
  return Array.from({ length: last - first + 1 }, (_, index) =>
    // So 3 × 0.1 is 0.3, not a hair over.
    Number(((first + index) * step).toPrecision(12))
  );
};

/** A stretch of a bar inside a stack: square, as another follows it. */
const blockPath = (
  middle: number,
  width: number,
  from: number,
  to: number
): string =>
  `M${round(middle - width / 2)},${round(from)}V${round(to)}H${round(middle + width / 2)}V${round(from)}Z`;

/** One value of a stack: where it starts and ends, in the values' own measure. */
interface Block {
  series: number;
  from: number;
  to: number;
}

/** A point's values one on another: those over zero up from it, those under it down. */
const stackOf = (values: readonly number[], shown: readonly number[]) => {
  let up = 0;
  let down = 0;
  return shown.flatMap((series): Block[] => {
    const value = values[series] ?? 0;
    const from = value < 0 ? down : up;
    const to = from + value;
    if (value < 0) {
      down = to;
    } else {
      up = to;
    }
    return value === 0 ? [] : [{ series, from, to }];
  });
};

const ticksFor = (
  labels: readonly string[],
  points: readonly PlotPoint[],
  width: number
): PlotTick[] => {
  const room = width / labels.length - 6;
  // Every name under its point, where they all fit.
  return labels.every((label) => label.length * nameCharacterWidth <= room)
    ? points.map(({ x }, index) => ({ at: "middle", index, x, room }))
    : ticksOf(points, width);
};

/**
 * Where `rows` (a value of each series per point) stand in a chart `width`
 * wide, with only the series in `shown`; `write` writes the values beside it.
 */
export const seriesOf = ({
  labels,
  rows,
  shown,
  type,
  width: whole,
  write,
}: {
  labels: readonly string[];
  rows: readonly (readonly number[])[];
  shown: readonly number[];
  type: SeriesType;
  width: number;
  write: (values: readonly number[]) => string[];
}): SeriesShape => {
  const stacks =
    type === "stacked-bar" ? rows.map((values) => stackOf(values, shown)) : [];
  const reached = [
    ...(type === "stacked-bar"
      ? stacks.flatMap((stack) => stack.map(({ to }) => to))
      : rows.flatMap((values) => shown.map((series) => values[series] ?? 0))),
    // Bars are measured from zero, as their length is what is read.
    ...(type === "line" ? [] : [0]),
  ];
  const scale = roundValues(Math.min(...reached), Math.max(...reached));
  const low = scale[0] ?? 0;
  const high = scale.at(-1) ?? 1;
  const yOf = (value: number): number =>
    inset + ((high - value) / (high - low)) * (plotHeight - 2 * inset);
  const texts = write(scale);
  const left = Math.ceil(
    Math.max(...texts.map((text) => text.length)) * characterWidth + scaleGap
  );
  const width = Math.max(0, whole - left);
  const slot = width / rows.length;
  const acrossOf = (index: number): number => round((index + 0.5) * slot);
  const zero = yOf(0);

  const bars: SeriesShape["bars"] = [];
  if (type === "grouped-bar") {
    const each = Math.min(
      (slot * barShare) / shown.length,
      barMost[type] + barGap
    );
    const thick = Math.max(each - barGap, each / 2);
    for (const [index, values] of rows.entries()) {
      for (const [place, series] of shown.entries()) {
        const middle =
          (index + 0.5) * slot + (place - (shown.length - 1) / 2) * each;
        const path = barPath(middle, thick, zero, yOf(values[series] ?? 0));
        bars.push({ series, index, path });
      }
    }
  }
  if (type === "stacked-bar") {
    const thick = Math.min(slot * barShare, barMost[type]);
    for (const [index, stack] of stacks.entries()) {
      const outer = new Set([
        stack.findLastIndex(({ to }) => to > 0),
        stack.findLastIndex(({ to }) => to < 0),
      ]);
      for (const [place, { series, from, to }] of stack.entries()) {
        const middle = (index + 0.5) * slot;
        const start = yOf(from);
        const end = yOf(to);
        if (outer.has(place)) {
          bars.push({
            series,
            index,
            path: barPath(middle, thick, start, end),
          });
        } else {
          // The clear room is taken off its far end, but never all of it.
          const gap = Math.min(barGap, Math.abs(end - start) / 2);
          const stop = end + (end < start ? gap : -gap);
          bars.push({
            series,
            index,
            path: blockPath(middle, thick, start, stop),
          });
        }
      }
    }
  }

  const points = rows.map((values, index) => {
    const heights =
      type === "stacked-bar"
        ? (stacks[index] ?? []).map(({ to }) => yOf(to))
        : shown.map((series) => yOf(values[series] ?? 0));
    return {
      x: acrossOf(index),
      y: round(heights.length === 0 ? zero : Math.min(...heights)),
    };
  });
  return {
    left,
    width,
    grid: scale.map((value, index) => ({
      y: Math.round(yOf(value)) + 0.5,
      text: texts[index] ?? "",
    })),
    base: low <= 0 && high >= 0 ? Math.round(zero) + 0.5 : undefined,
    points,
    lines:
      type === "line"
        ? shown.map((series) => {
            const at = rows.map((values, index) => ({
              x: acrossOf(index),
              y: round(yOf(values[series] ?? 0)),
            }));
            return {
              series,
              path: `M${at.map(({ x, y }) => `${x},${y}`).join("L")}`,
              points: at,
            };
          })
        : [],
    bars,
    ticks: ticksFor(labels, points, width),
  };
};

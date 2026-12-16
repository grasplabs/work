import type { PointsChart } from "./chat-chart-schema.ts";

// Where everything in a chart of one series stands, in CSS pixels: pure
// sums, which its drawing on the page (chat-chart-points.tsx) and as a
// picture (chat-chart-picture.ts) share, so the two are the same. The
// other charts' own are in chat-chart-parts-shape.ts and
// chat-chart-series-shape.ts.

type PointsType = PointsChart["type"];

/** How tall the plot is. */
export const plotHeight = 188;

/** Where the quiet upright lines behind a line stand, as parts of the width. */
const gridAt = [0.25, 0.5, 0.75] as const;

/** Room over the highest point and under the lowest for its value. */
const labelRoom = 28;

/** Room at each side of a line, so its last point is never cut. */
const lineInset = 5;

/** How far a value stands off its point: over it, and under it. */
const labelGap = { over: 10, under: 19 };

/** How much of a category a bar, stack or group can occupy. */
export const barShare = 0.56;
const barMost = 32;
const barCorner = 4;

/** About how wide one character of a value is. */
const characterWidth = 7.5;

export interface PlotPoint {
  x: number;
  y: number;
}

/** A value written at its point: the highest or the lowest. */
export interface PlotLabel extends PlotPoint {
  index: number;
  text: string;
  anchor: "start" | "middle" | "end";
}

/** A name under the plot: at its start, at a point near its middle, or at its end. */
export interface PlotTick {
  at: "start" | "middle" | "end";
  x: number;
  index: number;
  /** The most room it has before it would meet another. */
  room: number;
}

export interface PlotShape {
  width: number;
  /** Where each value stands: a point of the line, or the tip of a bar. */
  points: PlotPoint[];
  /** Where the quiet upright lines stand; none behind bars, which are uprights themselves. */
  grid: number[];
  /** Where the line at the foot stands: zero, when the values cross it. */
  base: number;
  /** The line, and the area from it to the foot, as SVG paths; empty for bars. */
  line: string;
  area: string;
  /** Each bar, as an SVG path; none for an area. */
  bars: string[];
  /** The highest value's place (the first of equals). */
  peak: number;
  labels: PlotLabel[];
  ticks: PlotTick[];
}

export const round = (value: number): number => Math.round(value * 100) / 100;

const clamp = (value: number, from: number, to: number): number =>
  Math.min(Math.max(value, from), to);

/** A bar from the foot to its tip, up or down, its two corners at the tip round. */
export const barPath = (
  middle: number,
  width: number,
  base: number,
  tip: number
): string => {
  const corner = Math.min(barCorner, width / 2, Math.abs(base - tip));
  const shoulder = round(tip + (tip < base ? corner : -corner));
  const left = round(middle - width / 2);
  const right = round(middle + width / 2);
  const top = round(tip);
  return `M${left},${round(base)}V${shoulder}Q${left},${top} ${round(left + corner)},${top}H${round(right - corner)}Q${right},${top} ${right},${shoulder}V${round(base)}Z`;
};

/**
 * How high a value stands. Bars are measured from zero, as their length
 * is what is read. A line takes the room from its lowest to its highest,
 * but a wobble of a few per cent stays one: its range is at least a sixth
 * of its largest value. Each value is taken as a part of the largest, so
 * no sum of two passes what a number holds.
 */
const scaleOf = (
  values: readonly number[],
  type: PointsType
): ((value: number) => number) => {
  const largest = Math.max(...values.map(Math.abs)) || 1;
  const least = Math.min(...values) / largest;
  const most = Math.max(...values) / largest;
  if (type === "bar") {
    const low = Math.min(0, least);
    const high = Math.max(0, most);
    const top = labelRoom;
    const foot = plotHeight - (low < 0 ? labelRoom : 0);
    const range = high - low || 1;
    return (value) => top + ((high - value / largest) / range) * (foot - top);
  }
  const range =
    Math.max(most - least, Math.max(Math.abs(least), Math.abs(most)) / 6) || 1;
  const high = (most + least) / 2 + range / 2;
  return (value) =>
    labelRoom +
    ((high - value / largest) / range) * (plotHeight - 2 * labelRoom);
};

/** A value at its point, kept inside the plot. */
const labelAt = (
  index: number,
  point: PlotPoint,
  text: string,
  under: boolean,
  width: number
): PlotLabel => {
  const half = (text.length * characterWidth) / 2;
  const place = {
    index,
    text,
    y: round(
      clamp(
        point.y + (under ? labelGap.under : -labelGap.over),
        12,
        plotHeight - 6
      )
    ),
  };
  if (point.x < half) {
    return { ...place, anchor: "start", x: 0 };
  }
  return point.x > width - half
    ? { ...place, anchor: "end", x: width }
    : { ...place, anchor: "middle", x: round(point.x) };
};

/** The names under the plot: the first, the one nearest the middle and the last. */
export const ticksOf = (
  points: readonly PlotPoint[],
  width: number
): PlotTick[] => {
  const last = points.length - 1;
  const side = width * (last > 1 ? 0.28 : 0.48);
  const ends: PlotTick[] = [
    { at: "start", index: 0, x: 0, room: side },
    { at: "end", index: last, x: width, room: side },
  ];
  if (last < 2) {
    return ends;
  }
  const index = Math.round(last / 2);
  const x = round(points[index]?.x ?? width / 2);
  // It stands under its own point, as far as the nearer end leaves room.
  const room = 2 * (Math.min(x, width - x) - side) - 8;
  return [
    ...ends.slice(0, 1),
    { at: "middle", index, x, room: Math.max(0, room) },
    ...ends.slice(1),
  ];
};

/** Where `values` stand in a plot `width` wide; `format` writes the highest and the lowest. */
export const plotOf = (
  values: readonly number[],
  type: PointsType,
  width: number,
  format: (value: number) => string
): PlotShape => {
  const yOf = scaleOf(values, type);
  const least = Math.min(...values);
  const most = Math.max(...values);
  const slot = width / values.length;
  const step = (width - 2 * lineInset) / (values.length - 1);
  const points = values.map((value, index) => ({
    x: round(type === "bar" ? (index + 0.5) * slot : lineInset + index * step),
    y: round(yOf(value)),
  }));
  const base =
    type === "bar" || (least < 0 && most > 0) ? round(yOf(0)) : plotHeight;
  const path = points.map(({ x, y }) => `${x},${y}`).join("L");
  const peak = values.indexOf(most);
  const trough = values.indexOf(least);
  const at = (index: number): PlotPoint => points[index] ?? { x: 0, y: 0 };
  const labels = [
    labelAt(peak, at(peak), format(most), type === "bar" && most < 0, width),
    // Under a bar there is only the foot: bars name their highest alone.
    ...(type === "bar"
      ? []
      : [labelAt(trough, at(trough), format(least), true, width)]),
  ];
  return {
    width,
    points,
    grid:
      type === "bar"
        ? []
        : gridAt.map((part) => Math.round(width * part) + 0.5),
    base,
    line: type === "bar" ? "" : `M${path}`,
    area:
      type === "bar"
        ? ""
        : `M${path}L${at(values.length - 1).x},${base}L${at(0).x},${base}Z`,
    bars:
      type === "bar"
        ? points.map(({ x, y }) =>
            barPath(x, Math.min(slot * barShare, barMost), base, y)
          )
        : [],
    peak,
    labels: least === most ? [] : labels,
    ticks: ticksOf(points, width),
  };
};

/** The place of the point nearest to `x`. */
export const nearestTo = (points: readonly PlotPoint[], x: number): number => {
  let nearest = 0;
  for (const [index, point] of points.entries()) {
    if (Math.abs(point.x - x) < Math.abs((points[nearest]?.x ?? 0) - x)) {
      nearest = index;
    }
  }
  return nearest;
};

/**
 * A label as one cell of words. One a spreadsheet would run as a formula
 * gets the apostrophe that keeps it text, also inside quotes, which a
 * paste takes off: the words come from a model, which may repeat anyone's.
 */
const cellText = (label: string): string => {
  const text = label.replaceAll(/\s+/gu, " ").trim();
  return /^["\s]*[=+\-@]/u.test(text) ? `'${text}` : text;
};

/** One cell of a copied table: words, a value, or a share of the whole (0 to 1). */
export type TableCell = string | number | { share: number };

/**
 * Rows as a spreadsheet takes them, a tab between the cells. A value is
 * whole, with the decimal sign of `locale` and no other, as a spreadsheet
 * in that language reads it; a share is a percentage, to two decimals.
 */
export const tableText = (
  rows: readonly (readonly TableCell[])[],
  locale: string
): string => {
  const figures = new Intl.NumberFormat(locale, {
    useGrouping: false,
    maximumFractionDigits: 20,
  });
  const written = (cell: TableCell): string => {
    if (typeof cell === "string") {
      return cellText(cell);
    }
    return typeof cell === "number"
      ? figures.format(cell)
      : `${figures.format(round(cell.share * 100))}%`;
  };
  return rows.map((row) => row.map(written).join("\t")).join("\n");
};

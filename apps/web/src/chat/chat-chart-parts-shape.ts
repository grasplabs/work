import { plotHeight, round } from "./chat-chart-shape.ts";

// Where the parts of a whole stand, in CSS pixels: round a ring, or ranked
// as bars. Pure sums, shared by the page and the picture, as
// chat-chart-shape.ts is for one series. Angles are in radians, from
// twelve o'clock, clockwise.

/** The ring's box is as tall as any plot, and as wide. */
export const ringSide = plotHeight;

const centre = ringSide / 2;
const ringOuter = 92;
const ringInner = 69;
/** The clear room between two parts. */
const ringGap = 2;
/** How far off the ring a pointer still reads it. */
const ringReach = 8;

const turn = Math.PI * 2;

/** The room for words inside the ring, and how large its figure gets. */
export const ringRoom = 2 * ringInner - 22;
const figureMost = 24;
const figureLeast = 12;

/** The figure's size: as large as it fits inside the ring. */
export const figureSize = (text: string): number =>
  Math.floor(
    Math.min(figureMost, Math.max(figureLeast, ringRoom / (text.length * 0.6)))
  );

/** Each value's share of them all, 0 to 1; none when they make no whole (one is below zero, or all are zero). */
export const sharesOf = (values: readonly number[]): number[] | undefined => {
  const total = values.reduce((sum, value) => sum + value, 0);
  return total > 0 && values.every((value) => value >= 0)
    ? values.map((value) => value / total)
    : undefined;
};

const pointAt = (radius: number, angle: number): string =>
  `${round(centre + radius * Math.sin(angle))},${round(centre - radius * Math.cos(angle))}`;

/** The outline of the ring's stretch between two angles, as an SVG path. */
const arcPath = (from: number, to: number): string => {
  // An arc can't start and end at one point: a whole turn is two halves.
  if (to - from >= turn - 0.0001) {
    return `${arcPath(0, Math.PI)}${arcPath(Math.PI, turn)}`;
  }
  const large = to - from > Math.PI ? 1 : 0;
  // The gap is as wide at the hole as at the rim: each edge keeps its own angle.
  const rim = Math.min(ringGap / 2 / ringOuter, (to - from) / 2.5);
  const hole = Math.min(ringGap / 2 / ringInner, (to - from) / 2.5);
  return `M${pointAt(ringOuter, from + rim)}A${ringOuter},${ringOuter} 0 ${large} 1 ${pointAt(ringOuter, to - rim)}L${pointAt(ringInner, to - hole)}A${ringInner},${ringInner} 0 ${large} 0 ${pointAt(ringInner, from + hole)}Z`;
};

/** Each part of a ring as an SVG path, in order from the top; empty for a part of nothing. */
export const ringOf = (shares: readonly number[]): string[] => {
  let from = 0;
  return shares.map((share) => {
    const to = from + share * turn;
    const path = share > 0 ? arcPath(from, to) : "";
    from = to;
    return path;
  });
};

/** The part at a point of the ring's box; none inside the hole or off the ring. */
export const partAt = (
  shares: readonly number[],
  x: number,
  y: number
): number | null => {
  const across = x - centre;
  const down = y - centre;
  const away = Math.hypot(across, down);
  if (away < ringInner - ringReach || away > ringOuter + ringReach) {
    return null;
  }
  const angle = Math.atan2(across, -down);
  const place = (angle < 0 ? angle + turn : angle) / turn;
  let reached = 0;
  for (const [index, share] of shares.entries()) {
    reached += share;
    if (place < reached) {
      return index;
    }
  }
  // The sum of the shares may end a hair under one.
  return shares.findLastIndex((share) => share > 0);
};

/** A bar on its track, each 0 to 1 of the track's width. */
export interface TrackBar {
  from: number;
  length: number;
}

/** Each value as a bar from zero, the largest reaching the track's end; below zero, back from it. */
export const trackBars = (values: readonly number[]): TrackBar[] => {
  const low = Math.min(0, ...values);
  const range = Math.max(0, ...values) - low || 1;
  return values.map((value) => ({
    from: (Math.min(0, value) - low) / range,
    length: Math.abs(value) / range,
  }));
};

import type { RegionId } from "./brain-atlas.ts";

// The brain as a still drawing: its six regions seen from the side, the
// board in front on the left, each region an outline of its own with a
// gap between it and the next. Fixed numbers in one fixed box (`BOX`),
// which the page scales as a whole, so a region, a mark in it and the
// line to its name stand in the same place on every screen. Pure, no DOM.

/** A point in the drawing's box. */
export interface Point {
  x: number;
  y: number;
}

/** The drawing's box: the brain with a little air around it, in its own units. */
export const BOX = { x: 36, y: 24, width: 520, height: 440 } as const;

/** One cubic curve of an outline: its two control points and where it ends. */
type Curve = readonly [number, number, number, number, number, number];

interface Outline {
  /** Where it starts. */
  from: readonly [number, number];
  /** The curves it runs along, back to where it started; a straight piece is a curve with its controls at its ends. */
  curves: readonly Curve[];
}

/** A straight piece to `x`, `y` from where the outline is, as a curve. */
const line = (fromX: number, fromY: number, x: number, y: number): Curve => [
  fromX,
  fromY,
  x,
  y,
  x,
  y,
];

/** Each region's outline, front to back and top to bottom. */
const OUTLINES: Record<RegionId, Outline> = {
  frontal: {
    from: [262, 44],
    curves: [
      [180, 40, 96, 78, 70, 150],
      [52, 200, 62, 246, 96, 262],
      [130, 276, 170, 262, 196, 246],
      [222, 230, 244, 214, 250, 196],
      [256, 160, 258, 100, 262, 44],
    ],
  },
  parietal: {
    from: [274, 44],
    curves: [
      [330, 40, 392, 56, 432, 90],
      [420, 126, 408, 160, 400, 192],
      [356, 200, 306, 202, 264, 200],
      [268, 150, 272, 96, 274, 44],
    ],
  },
  occipital: {
    from: [442, 98],
    curves: [
      [498, 130, 540, 186, 534, 240],
      [530, 268, 512, 284, 492, 290],
      [462, 262, 432, 230, 410, 198],
      [420, 164, 432, 130, 442, 98],
    ],
  },
  cerebellum: {
    from: [394, 344],
    curves: [
      [430, 338, 466, 322, 490, 304],
      [516, 300, 540, 312, 540, 336],
      [540, 366, 506, 388, 462, 388],
      [430, 388, 404, 372, 394, 344],
    ],
  },
  temporal: {
    from: [112, 274],
    curves: [
      [150, 286, 190, 270, 214, 254],
      [240, 236, 258, 218, 266, 212],
      [310, 214, 360, 212, 398, 206],
      [420, 236, 448, 266, 478, 294],
      [440, 322, 380, 336, 320, 338],
      [250, 340, 170, 330, 130, 306],
      [116, 298, 108, 284, 112, 274],
    ],
  },
  stem: {
    from: [330, 350],
    curves: [
      line(330, 350, 382, 350),
      [384, 380, 388, 416, 396, 448],
      line(396, 448, 348, 448),
      [344, 416, 336, 380, 330, 350],
    ],
  },
};

/** A region's outline as SVG path data. */
export const outlinePath = (region: RegionId): string => {
  const { from, curves } = OUTLINES[region];
  return `M${from[0]},${from[1]} ${curves.map((curve) => `C${curve.join(",")}`).join(" ")} Z`;
};

/** How many points each curve is sampled at, for a polygon close enough to the curve that no mark crosses it. */
const STEPS = 24;

/** A point on a cubic curve from `start`, at `t`. */
const along = (start: Point, curve: Curve, t: number): Point => {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * start.x + b * curve[0] + c * curve[2] + d * curve[4],
    y: a * start.y + b * curve[1] + c * curve[3] + d * curve[5],
  };
};

/** A region's outline as a polygon, its curves sampled. */
export const outlinePolygon = (region: RegionId): Point[] => {
  const { from, curves } = OUTLINES[region];
  const points: Point[] = [];
  let start: Point = { x: from[0], y: from[1] };
  for (const curve of curves) {
    for (let step = 0; step < STEPS; step += 1) {
      points.push(along(start, curve, step / STEPS));
    }
    start = { x: curve[4], y: curve[5] };
  }
  return points;
};

/** Whether `point` is inside `polygon` (even-odd). */
export const inside = (polygon: readonly Point[], point: Point): boolean => {
  let within = false;
  for (
    let at = 0, before = polygon.length - 1;
    at < polygon.length;
    before = at, at += 1
  ) {
    const a = polygon[at];
    const b = polygon[before];
    if (
      a !== undefined &&
      b !== undefined &&
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      within = !within;
    }
  }
  return within;
};

/** How far `point` is from the nearest edge of `polygon`. */
export const toEdge = (polygon: readonly Point[], point: Point): number => {
  let nearest = Number.POSITIVE_INFINITY;
  for (let at = 0; at < polygon.length; at += 1) {
    const a = polygon[at];
    const b = polygon[(at + 1) % polygon.length];
    if (a === undefined || b === undefined) {
      continue;
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const span = dx * dx + dy * dy;
    const t =
      span === 0
        ? 0
        : Math.min(
            1,
            Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / span)
          );
    nearest = Math.min(
      nearest,
      Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy))
    );
  }
  return nearest;
};

/**
 * Where a region's name stands: the point in the region its line starts from, the side of the
 * drawing the name stands on, how far down the box the name's middle is, and where across the box
 * its inner edge is. The inner edge comes into the box's air as far as the brain leaves room at that
 * height (a name wrapped to three lines included), so the brain can take the width its column has.
 */
interface NamePlace {
  anchor: Point;
  side: "start" | "end";
  y: number;
  edge: number;
}

export const NAME_PLACES: Record<RegionId, NamePlace> = {
  frontal: { anchor: { x: 112, y: 140 }, side: "start", y: 104, edge: 62 },
  parietal: { anchor: { x: 360, y: 92 }, side: "end", y: 48, edge: 496 },
  occipital: { anchor: { x: 498, y: 182 }, side: "end", y: 168, edge: 544 },
  cerebellum: { anchor: { x: 514, y: 350 }, side: "end", y: 372, edge: 548 },
  temporal: { anchor: { x: 190, y: 310 }, side: "start", y: 352, edge: 96 },
  stem: { anchor: { x: 352, y: 426 }, side: "start", y: 440, edge: 96 },
};

import type { Point, RouteBox } from "./flow-layouts.ts";

// Where a line's label and its + stand, and the check that nothing on
// the canvas collides (concept/workflow-canvas only). Pure, over boxes
// and paths, so the lab runs it on what it draws and a unit test runs it
// on every layout and sample.
//
// A label and a + stand in the free middle of a stretch of their own
// line: never within a turn's reach, never on a card, another line, or
// another label or +, each kept a clearance from the space scale away.
// The + sits on the line; the label just above a stretch across, or
// just beside one going down. Where no place along the line is free,
// the first is taken and the check reports it.

/** A box by its edges. */
export type Box = RouteBox;

/** What stands on a line, centred on `at`, and how big it is. */
export interface Mark {
  kind: "label" | "add";
  line: string;
  box: Box;
}

/** A line to place marks on: its stretches, and whether it has a label or a +. */
export interface MarkedLine {
  key: string;
  points: readonly Point[];
  label?: string;
  add: boolean;
}

/** A + button, `icon-xs`: 24px. */
const ADD = 24;
/** A small Badge: its height, its room round the words, and a word's width at text-xs. */
const LABEL_H = 20;
const LABEL_PAD = 16;
const CHAR = 7;
/** How far a mark keeps from a card, another mark or another line (space-2). */
export const CLEAR = 8;
/** How far from a turn a mark may stand. */
const TURN = 12;
/**
 * How far above a stretch across its label stands, or beside one going
 * down: clear of its + (half the +, half the label, and a gap of
 * space-2 between them), so neither stands on the other.
 */
const RISE = ADD / 2 + LABEL_H / 2 + CLEAR;

const boxAt = (x: number, y: number, w: number, h: number): Box => ({
  left: x - w / 2,
  right: x + w / 2,
  top: y - h / 2,
  bottom: y + h / 2,
});

const grow = (box: Box, by: number): Box => ({
  left: box.left - by,
  right: box.right + by,
  top: box.top - by,
  bottom: box.bottom + by,
});

export const overlaps = (a: Box, b: Box): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Whether a right-angled stretch from `p` to `q` passes through `box`. */
export const crossesBox = (p: Point, q: Point, box: Box): boolean => {
  const left = Math.min(p.x, q.x);
  const right = Math.max(p.x, q.x);
  const top = Math.min(p.y, q.y);
  const bottom = Math.max(p.y, q.y);
  return (
    left < box.right && right > box.left && top < box.bottom && bottom > box.top
  );
};

/** A line's stretches, as pairs of points. */
export const stretchesOf = (points: readonly Point[]): [Point, Point][] =>
  points.slice(1).map((q, at): [Point, Point] => [points[at] ?? q, q]);

/** A line with its points on one straight stretch taken out: one stretch where it runs straight on. */
const straightened = (points: readonly Point[]): Point[] =>
  points.filter((point, at) => {
    const before = points[at - 1];
    const after = points[at + 1];
    if (before === undefined || after === undefined) {
      return true;
    }
    const level =
      Math.abs(before.y - point.y) < 0.5 && Math.abs(point.y - after.y) < 0.5;
    const upright =
      Math.abs(before.x - point.x) < 0.5 && Math.abs(point.x - after.x) < 0.5;
    return !(level || upright);
  });

/** A label's box: its width from its words. */
const labelSize = (text: string): { w: number; h: number } => ({
  w: text.length * CHAR + LABEL_PAD,
  h: LABEL_H,
});

/** Where a + and a label could stand along a line: the middle of each long stretch first. */
const spotsOf = (given: readonly Point[]): { at: Point; across: boolean }[] => {
  const points = straightened(given);
  const all = stretchesOf(points);
  // Near a port the line is leaving or entering its card: a mark keeps
  // a port's stub further off than it keeps off a turn.
  const PORT = 32;
  const ranked = all
    .map(([p, q], at) => ({
      p,
      q,
      length: Math.abs(q.x - p.x) + Math.abs(q.y - p.y),
      from: TURN + ADD / 2 + (at === 0 ? PORT : 0),
      to: TURN + ADD / 2 + (at === all.length - 1 ? PORT : 0),
    }))
    .toSorted((a, b) => b.length - a.length);
  const spots: { at: Point; across: boolean }[] = [];
  for (const { p, q, length, from, to } of ranked) {
    for (const share of [0.5, 0.35, 0.65, 0.25, 0.75]) {
      const along = share * length;
      if (along < from || length - along < to) {
        continue;
      }
      spots.push({
        at: { x: p.x + (q.x - p.x) * share, y: p.y + (q.y - p.y) * share },
        across: Math.abs(p.y - q.y) < 0.5,
      });
    }
  }
  return spots;
};

/** A + and a label at one spot: the + on the line, the label just off it, on the `side` given (1 above or right, -1 below or left). */
const marksAt = (
  line: MarkedLine,
  spot: { at: Point; across: boolean },
  side = 1
): Mark[] => {
  const marks: Mark[] = [];
  if (line.add) {
    marks.push({
      kind: "add",
      line: line.key,
      box: boxAt(spot.at.x, spot.at.y, ADD, ADD),
    });
  }
  if (line.label !== undefined) {
    const { w, h } = labelSize(line.label);
    marks.push({
      kind: "label",
      line: line.key,
      box: spot.across
        ? boxAt(spot.at.x, spot.at.y - side * RISE, w, h)
        : boxAt(spot.at.x + side * (RISE / 2 + w / 2), spot.at.y, w, h),
    });
  }
  return marks;
};

/** Whether a mark collides with a card, a placed mark, or a line other than its own. */
const collides = (
  mark: Mark,
  cards: readonly Box[],
  placed: readonly Mark[],
  lines: readonly MarkedLine[]
): boolean => {
  const kept = grow(mark.box, CLEAR);
  if (cards.some((card) => overlaps(kept, card))) {
    return true;
  }
  if (placed.some((other) => overlaps(kept, other.box))) {
    return true;
  }
  return lines.some((other) => {
    // A + sits on its own line; a label keeps off every line.
    if (other.key === mark.line && mark.kind === "add") {
      return false;
    }
    return stretchesOf(other.points).some(([p, q]) =>
      crossesBox(p, q, mark.kind === "add" ? mark.box : kept)
    );
  });
};

/** Every line's label and +, each where it is free. */
export const placeMarks = (
  lines: readonly MarkedLine[],
  cards: readonly Box[]
): Mark[] => {
  const placed: Mark[] = [];
  for (const line of lines) {
    if (!line.add && line.label === undefined) {
      continue;
    }
    const spots = spotsOf(line.points);
    const free = spots
      .flatMap((spot) => [marksAt(line, spot, 1), marksAt(line, spot, -1)])
      .find((marks) =>
        marks.every((mark) => !collides(mark, cards, placed, lines))
      );
    // Where no spot keeps its room: the middle of its longest stretch,
    // the label on whichever side is free, read the way that stretch runs.
    const [longest] = stretchesOf(straightened(line.points)).toSorted(
      ([p, q], [r, w]) =>
        Math.abs(w.x - r.x) +
        Math.abs(w.y - r.y) -
        (Math.abs(q.x - p.x) + Math.abs(q.y - p.y))
    );
    const middle =
      longest === undefined
        ? { at: line.points[0] ?? { x: 0, y: 0 }, across: true }
        : {
            at: {
              x: (longest[0].x + longest[1].x) / 2,
              y: (longest[0].y + longest[1].y) / 2,
            },
            across: Math.abs(longest[0].y - longest[1].y) < 0.5,
          };
    const [first] = spots;
    const chosen =
      free ??
      [marksAt(line, middle, 1), marksAt(line, middle, -1)].find((marks) =>
        marks.every((mark) => !collides(mark, cards, placed, lines))
      ) ??
      marksAt(line, first ?? middle);
    placed.push(...chosen);
  }
  return placed;
};

/** One collision the check found. */
export interface Collision {
  kind: "line through card" | "mark on card" | "marks overlap" | "mark on line";
  what: string;
}

/**
 * Everything that collides on a drawn canvas: a line through a card that
 * is not its own end, a label or + on a card, two marks that overlap, a
 * mark on another line. Cards are shrunk by a pixel, so a line that only
 * touches a card's edge where it leaves or enters is not counted.
 */
export const collisionsOf = (
  cards: ReadonlyMap<string, Box>,
  lines: readonly (MarkedLine & { from: string; to: string })[],
  marks: readonly Mark[]
): Collision[] => {
  const found: Collision[] = [];
  for (const line of lines) {
    for (const [key, card] of cards) {
      if (key === line.from || key === line.to) {
        continue;
      }
      const inside = grow(card, -1);
      if (stretchesOf(line.points).some(([p, q]) => crossesBox(p, q, inside))) {
        found.push({ kind: "line through card", what: `${line.key} × ${key}` });
      }
    }
  }
  for (const [at, mark] of marks.entries()) {
    for (const [key, card] of cards) {
      if (overlaps(mark.box, card)) {
        found.push({
          kind: "mark on card",
          what: `${mark.line} ${mark.kind} × ${key}`,
        });
      }
    }
    for (const other of marks.slice(at + 1)) {
      if (overlaps(mark.box, other.box)) {
        found.push({
          kind: "marks overlap",
          what: `${mark.line} ${mark.kind} × ${other.line} ${other.kind}`,
        });
      }
    }
    for (const line of lines) {
      if (line.key === mark.line && mark.kind === "add") {
        continue;
      }
      if (
        stretchesOf(line.points).some(([p, q]) => crossesBox(p, q, mark.box))
      ) {
        found.push({
          kind: "mark on line",
          what: `${mark.line} ${mark.kind} × ${line.key}`,
        });
      }
    }
  }
  return found;
};

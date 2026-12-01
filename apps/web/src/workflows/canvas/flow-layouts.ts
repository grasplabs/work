import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";

// The canvas's placement (concept/workflow-canvas only): one layout,
// Phases to the right. A workflow opens at 100%, and its phases stand
// side by side, left to right, each a column as tall as the canvas: its
// steps run along rows, left to right, and wrap to the next row within
// the phase, then the flow goes on into the next phase on the right, so
// the first screen fills and the rest lies to the right, to pan to.
// Without phases the whole workflow is one column.
//
// Everything nested is placed by the same rules, at any depth: a step's
// branches stand beside it, each a row of its own stacked one under the
// other, and hang below it, indented, where they would not fit beside
// it; a repeat's body stands beside its step inside its bracket, or under
// it. A nested step with branches is placed so in its own branch, and its
// ways meet before the next step there.
//
// Pure: it places slots of one size (a card's width and the tallest
// card's height); each card stands centred in its slot and the lines are
// drawn from the cards as measured (flow-lab.tsx).
//
// The earlier layouts (Spine, Phase rows, Fit wrap, Structure down, Phase
// columns, Fill) knew one level of nesting and filled the first screen
// downward; they are gone.

/** A side of a card a line leaves or enters by. */
export type Side = "left" | "right" | "top" | "bottom";

/** The way a card is read: the line comes in and goes out along it. */
export type Flow = "right" | "left" | "down";

/**
 * The layouts the lab places by: phases as columns down, side by side to
 * the right (the default); one column down, its phases stacked down it
 * as sections; and phases as
 * columns of rows across (round 13's first take).
 */
export type LayoutName = "columns" | "down" | "rows";

/** A phase: its id, its title and its steps' ids (top-level). */
export interface LabPhase {
  id: string;
  title: string;
  steps: readonly string[];
}

/** A card's slot: where it stands and the way it is read. */
export interface Slot {
  x: number;
  y: number;
  flow: Flow;
}

export interface LabBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A phase's column: where it stands, as tall as the canvas or its steps. */
export interface Lane {
  phase: string;
  first: boolean;
  box: LabBox;
}

/** What a placement gives the drawing. */
export interface Placement {
  /** Each card's slot, by its key: a step's id, `start` or `end`. */
  slots: Map<string, Slot>;
  /** A repeat's bracket, by `group:<id>`, and how its body reads. */
  groups: Map<string, LabBox & { body: "across" | "down" }>;
  /** Where a step with branches sends them. */
  branchOut: Map<string, Side>;
  /** Ways for lines that turn back or meet, by `from>to`. */
  hints: Map<string, Hint>;
  /** Each phase's column. */
  lanes: Lane[];
  width: number;
  height: number;
  /** The size its cards were placed at. */
  slotW: number;
  slotH: number;
}

/** Where a line must run: along a gap, not through cards. */
export interface Hint {
  viaX?: number;
  viaY?: number;
}

/**
 * The geometry the placing in hand uses, along the flow and across it:
 * a card's length along the flow (`along`) and breadth across it
 * (`across`), and the room between parts. Placing works along one axis;
 * a column is placed as a row and turned (`turned`). Held here while
 * `place` runs, synchronously: a concept's shortcut, which a real canvas
 * would pass as an argument.
 */
interface Geometry {
  along: number;
  across: number;
  /** Between two steps along the flow. */
  gap: number;
  /** After a step with branches: room for its ways to meet, a + and a label. */
  gapWide: number;
  /** After branches hung below their step: room for their lines to meet. */
  gapHung: number;
  /** How soon after its card a step's line splits into its branches. */
  split: number;
  /** Between a step and its branches hung below it. */
  drop: number;
  /** Between rows, and between branches side by side. */
  rowGap: number;
  stackGap: number;
  /** Round a repeat's steps, and beside them for its way back. */
  pad: number;
  arcRoom: number;
  /** After branches that end their row: room for their ways to meet and turn. */
  forkEnd: number;
}

/** Rows across: a card 224 wide along the row, 104 high across it. */
const ROWS: Geometry = {
  along: 224,
  across: 104,
  gap: 48,
  gapWide: 176,
  gapHung: 128,
  split: 28,
  drop: 48,
  rowGap: 128,
  stackGap: 32,
  pad: 24,
  arcRoom: 40,
  forkEnd: 112,
};

/**
 * Columns down: a card 280 wide (17.5rem) and 144 high with its kind's
 * tag over it, along the column; the room between steps holds a + .
 */
const COLUMNS: Geometry = {
  along: 116,
  across: 280,
  gap: 48,
  gapWide: 104,
  gapHung: 104,
  split: 24,
  drop: 48,
  rowGap: 128,
  stackGap: 48,
  pad: 24,
  arcRoom: 40,
  forkEnd: 96,
};

const g: Geometry = { ...ROWS };

/** A card's foot's height, when every card shows it. */
const FOOT = 36;

/** A card's width and height as the rows place them (the column's are COLUMNS'). */
export const SLOT_W = ROWS.along;
export const SLOT_H = ROWS.across;
/** How far in from their step its hung branches start: past its middle, with room for a label and a +. */
const indent = (): number => g.along / 2 + 148;
/** Between two phases' columns: their lanes, and the line between them in the middle. */
const PHASE_GAP = 128;
/** A column's lane round its steps, and over them for its name. */
const LANE_PAD = 24;
export const LANE_HEAD = 44;
/** Over a column's first step, room for its name above the line coming in from the phase before. */
const NAME_ROOM = 32;
/** The room the drawing keeps round its lanes (flow-lab.tsx's edge). */
export const EDGE_ROOM = 48;
/** The fewest and the most cards a phase's rows hold across. */
const LEAST_ACROSS = 2;
const MOST_ACROSS = 5;

// ---- Parts ---------------------------------------------------------------------

/** A step, a step with branches (each a row of parts), or a repeat (its body a row of parts). */
type Part =
  | { kind: "step"; key: string; stops: boolean }
  | { kind: "fork"; key: string; branches: Part[][] }
  | { kind: "loop"; key: string; body: Part[] };

const partOf = (task: DiagramTask): Part => {
  if (task.kind === "forEach") {
    return {
      kind: "loop",
      key: task.id,
      body: (task.scopes[0]?.tasks ?? []).map(partOf),
    };
  }
  if (task.scopes.length > 0) {
    return {
      kind: "fork",
      key: task.id,
      branches: task.scopes.map((scope) => scope.tasks.map(partOf)),
    };
  }
  return { kind: "step", key: task.id, stops: task.kind === "raise" };
};

/** The main path as parts, from where it starts to where it ends. */
export const partsOf = (tasks: readonly DiagramTask[]): Part[] => [
  { kind: "step", key: "start", stops: false },
  ...tasks.map(partOf),
  { kind: "step", key: "end", stops: false },
];

/** The cards a line leaves a part by: a step, a repeat's bracket, or the ends of a step's branches, at any depth. */
const outsOf = (part: Part | undefined): string[] => {
  if (part === undefined) {
    return [];
  }
  if (part.kind === "loop") {
    return [`group:${part.key}`];
  }
  if (part.kind === "fork") {
    const filled = part.branches.filter((branch) => branch.length > 0);
    return filled.length === 0
      ? [part.key]
      : filled.flatMap((branch) => outsOf(branch.at(-1)));
  }
  return part.stops ? [] : [part.key];
};

/** The cards a line leaves a row of parts by. */
const outsOfRow = (parts: readonly Part[]): string[] => outsOf(parts.at(-1));

// ---- Seats ---------------------------------------------------------------------

/** A part as a row holds it: its width, how far it reaches above and below its card on the row's spine, and whether it hangs. */
interface Seat {
  w: number;
  above: number;
  below: number;
  hung: boolean;
}

/** What placing gathers: the steps made to hang, the slots and the lines' ways. */
interface Placing {
  hung: Set<string>;
  /** A part's seat within a width (seatOf): handed round, as the parts nest. */
  seat: (part: Part, limit: number) => Seat;
  /** Places a row of parts (placeRow): handed round, as the parts nest. */
  row: (
    parts: readonly Part[],
    x: number,
    spine: number,
    limit: number
  ) => number;
  slots: Map<string, Slot>;
  groups: Placement["groups"];
  branchOut: Map<string, Side>;
  hints: Map<string, Hint>;
}

const heightOf = (seat: Seat): number => seat.above + g.across + seat.below;

/** The room after a part in its row: wider after a step's branches, for their ways to meet. */
const gapAfter = (part: Part, seat: Seat): number => {
  if (part.kind !== "fork") {
    return g.gap;
  }
  return seat.hung ? g.gapHung : g.gapWide;
};

/** A row of parts as they stand, none made to fit: its width and reach. */
const rowSeat = (
  parts: readonly Part[],
  limit: number,
  placing: Placing
): Seat => {
  let w = 0;
  let above = 0;
  let below = 0;
  for (const [at, part] of parts.entries()) {
    const seat = placing.seat(part, limit);
    const before = parts[at - 1];
    if (before !== undefined) {
      w += gapAfter(before, placing.seat(before, limit));
    }
    w += seat.w;
    above = Math.max(above, seat.above);
    below = Math.max(below, seat.below);
  }
  return { w, above, below, hung: false };
};

/**
 * A nested row (a branch, a repeat's body) within `limit`: where it is
 * too wide, its steps with branches or repeats hang one by one, first
 * first, until it fits or none is left.
 */
const innerSeat = (
  parts: readonly Part[],
  limit: number,
  placing: Placing
): Seat => {
  let seat = rowSeat(parts, limit, placing);
  for (const part of parts) {
    if (seat.w <= limit) {
      break;
    }
    if (part.kind !== "step" && !placing.hung.has(part.key)) {
      placing.hung.add(part.key);
      seat = rowSeat(parts, limit, placing);
    }
  }
  return seat;
};

/** The branches' seats, stacked: each its own row, the empty ones a card high. */
const branchSeats = (
  part: Extract<Part, { kind: "fork" }>,
  limit: number,
  placing: Placing
): Seat[] =>
  part.branches.map((branch) =>
    branch.length === 0
      ? { w: 0, above: 0, below: 0, hung: false }
      : innerSeat(branch, limit, placing)
  );

const stackHeight = (seats: readonly Seat[]): number =>
  seats.reduce((sum, seat) => sum + heightOf(seat), 0) +
  Math.max(0, seats.length - 1) * g.stackGap;

const forkAcross = (
  part: Extract<Part, { kind: "fork" }>,
  limit: number,
  placing: Placing
): Seat => {
  const seats = branchSeats(part, limit - g.along - g.gapWide, placing);
  const h = Math.max(g.across, stackHeight(seats));
  const above = (h - g.across) / 2;
  return {
    w: g.along + g.gapWide + Math.max(0, ...seats.map((seat) => seat.w)),
    above,
    below: h - g.across - above,
    hung: false,
  };
};

const forkHung = (
  part: Extract<Part, { kind: "fork" }>,
  limit: number,
  placing: Placing
): Seat => {
  const seats = branchSeats(part, limit - indent(), placing);
  return {
    w: Math.max(
      g.along,
      indent() + Math.max(0, ...seats.map((seat) => seat.w))
    ),
    above: 0,
    below: g.drop + stackHeight(seats),
    hung: true,
  };
};

const loopAcross = (
  part: Extract<Part, { kind: "loop" }>,
  limit: number,
  placing: Placing
): Seat => {
  const body = innerSeat(
    part.body,
    limit - g.pad * 2 - g.along - g.gapWide,
    placing
  );
  return {
    w: g.pad * 2 + g.along + g.gapWide + body.w,
    above: g.pad + body.above,
    below: body.below + g.arcRoom + g.pad,
    hung: false,
  };
};

const loopHung = (
  part: Extract<Part, { kind: "loop" }>,
  limit: number,
  placing: Placing
): Seat => {
  const body = innerSeat(part.body, limit - g.pad * 2 - indent(), placing);
  return {
    w: g.pad * 2 + Math.max(g.along, indent() + body.w),
    above: g.pad,
    below: g.drop + heightOf(body) + g.arcRoom + g.pad,
    hung: true,
  };
};

/** A part's seat within `limit`: across where it fits and is not made to hang, else hung. */
const seatOf = (part: Part, limit: number, placing: Placing): Seat => {
  if (part.kind === "fork") {
    const across = forkAcross(part, limit, placing);
    return !placing.hung.has(part.key) && across.w <= limit
      ? across
      : forkHung(part, limit, placing);
  }
  if (part.kind === "loop") {
    const across = loopAcross(part, limit, placing);
    return !placing.hung.has(part.key) && across.w <= limit
      ? across
      : loopHung(part, limit, placing);
  }
  return { w: g.along, above: 0, below: 0, hung: false };
};

// ---- Placing -------------------------------------------------------------------

/** Places one part, its card's top left at (x, spine). */
const placePart = (
  part: Part,
  x: number,
  spine: number,
  seat: Seat,
  limit: number,
  placing: Placing
): void => {
  placing.slots.set(part.key, { x, y: spine, flow: "right" });
  if (part.kind === "fork") {
    placing.branchOut.set(part.key, seat.hung ? "bottom" : "right");
    const inner = seat.hung ? limit - indent() : limit - g.along - g.gapWide;
    const left = seat.hung ? x + indent() : x + g.along + g.gapWide;
    let top = seat.hung ? spine + g.across + g.drop : spine - seat.above;
    for (const [b, branch] of part.branches.entries()) {
      const branchSeat = branchSeats(part, inner, placing)[b];
      const [first] = branch;
      if (branchSeat === undefined) {
        continue;
      }
      if (first !== undefined) {
        if (!seat.hung) {
          // Each branch splits off just after the card: its own long way in.
          placing.hints.set(`${part.key}>${first.key}`, {
            viaX: x + g.along + g.split,
          });
        }
        placing.row(branch, left, top + branchSeat.above, inner);
      }
      top += heightOf(branchSeat) + g.stackGap;
    }
    return;
  }
  if (part.kind === "loop") {
    placing.slots.set(part.key, { x: x + g.pad, y: spine, flow: "right" });
    placing.branchOut.set(part.key, seat.hung ? "bottom" : "right");
    placing.groups.set(`group:${part.key}`, {
      left: x,
      top: spine - seat.above,
      width: seat.w,
      height: heightOf(seat),
      body: seat.hung ? "down" : "across",
    });
    if (seat.hung) {
      const inner = limit - g.pad * 2 - indent();
      const body = innerSeat(part.body, inner, placing);
      placing.row(
        part.body,
        x + g.pad + indent(),
        spine + g.across + g.drop + body.above,
        inner
      );
    } else {
      placing.row(
        part.body,
        x + g.pad + g.along + g.gapWide,
        spine,
        limit - g.pad * 2 - g.along - g.gapWide
      );
    }
  }
};

/** Places a row of parts from (x, spine), each card on the spine: where it ends. */
const placeRow = (
  parts: readonly Part[],
  x: number,
  spine: number,
  limit: number,
  placing: Placing
): number => {
  let at = x;
  for (const [index, part] of parts.entries()) {
    const before = parts[index - 1];
    if (before !== undefined) {
      const beforeSeat = placing.seat(before, limit);
      const gap = gapAfter(before, beforeSeat);
      if (before.kind === "fork") {
        // Its ways meet in the gap after it, then go on to this part.
        for (const out of outsOf(before)) {
          placing.hints.set(`${out}>${part.key}`, { viaX: at + gap / 2 });
        }
      }
      at += gap;
    }
    const seat = placing.seat(part, limit);
    placePart(part, at, spine, seat, limit, placing);
    at += seat.w;
  }
  return at;
};

/** A fresh placing, the parts made to hang so far given, its seats and rows wired to their rules. */
const emptyPlacing = (hung: Set<string>): Placing => {
  const placing: Placing = {
    hung,
    seat: (part, limit) => seatOf(part, limit, placing),
    row: (parts, x, spine, limit) => placeRow(parts, x, spine, limit, placing),
    slots: new Map(),
    groups: new Map(),
    branchOut: new Map(),
    hints: new Map(),
  };
  return placing;
};

// ---- Rows within a phase -------------------------------------------------------

/** Whether `parts` stand within `limit` as one row. */
const fits = (
  parts: readonly Part[],
  limit: number,
  placing: Placing
): boolean => rowSeat(parts, limit, placing).w <= limit;

/** Whether a part's branches stand across: a step with branches not hung. */
const acrossFork = (
  part: Part | undefined,
  limit: number,
  placing: Placing
): part is Extract<Part, { kind: "fork" }> =>
  part?.kind === "fork" && !placing.seat(part, limit).hung;

/**
 * The rows `part` makes of `row`: one, with it at the end, or `row` and a
 * new row. A step whose branches hang ends its row; a step whose branches
 * stand across may end it where its ways have room to meet before the
 * width ends.
 */
const placeNext = (
  row: readonly Part[],
  part: Part,
  limit: number,
  placing: Placing
): Part[][] => {
  const last = row.at(-1);
  if (
    last !== undefined &&
    last.kind !== "step" &&
    placing.seat(last, limit).hung
  ) {
    return [[...row], [part]];
  }
  const next = [...row, part];
  if (fits(next, limit, placing)) {
    return [next];
  }
  if (!acrossFork(last, limit, placing)) {
    return [[...row], [part]];
  }
  if (rowSeat(row, limit, placing).w + g.forkEnd <= limit) {
    return [[...row], [part]];
  }
  if (row.length > 1 && fits([last, part], limit, placing)) {
    return [row.slice(0, -1), [last, part]];
  }
  placing.hung.add(last.key);
  return [[...row], [part]];
};

/** Splits a phase's parts into rows no wider than `limit`. */
const breakInto = (
  parts: readonly Part[],
  limit: number,
  placing: Placing
): Part[][] => {
  const rows: Part[][] = [];
  for (const part of parts) {
    const row = rows.pop();
    rows.push(
      ...(row === undefined ? [[part]] : placeNext(row, part, limit, placing))
    );
  }
  // Branches across ending the phase meet in the gap to the next phase.
  return rows;
};

/** The parts grouped by phase, the start in the first and the end in the last; a step no phase holds goes with the one before it. */
const byPhase = (
  parts: readonly Part[],
  phases: readonly LabPhase[]
): { phase: LabPhase | null; parts: Part[] }[] => {
  if (phases.length === 0) {
    return [{ phase: null, parts: [...parts] }];
  }
  const groups: { phase: LabPhase | null; parts: Part[] }[] = [];
  for (const part of parts) {
    const phase = phases.find((each) => each.steps.includes(part.key));
    const current = groups.at(-1);
    if (
      current !== undefined &&
      (phase === undefined || phase === current.phase)
    ) {
      current.parts.push(part);
    } else {
      groups.push({ phase: phase ?? phases[0] ?? null, parts: [part] });
    }
  }
  return groups;
};

/** A phase's rows within `limit`: what they are, how wide and how tall, with the hangs they made. */
const rowsWithin = (
  parts: readonly Part[],
  limit: number,
  hung: Set<string>
) => {
  const placing = emptyPlacing(new Set(hung));
  const rows = breakInto(parts, limit, placing);
  const seats = rows.map((row) => rowSeat(row, limit, placing));
  const height =
    seats.reduce((sum, seat) => sum + heightOf(seat), 0) +
    Math.max(0, seats.length - 1) * g.rowGap;
  const width = Math.max(
    ...rows.map((row, at) => {
      const w = seats[at]?.w ?? 0;
      // A row that ends on branches keeps room for their ways to meet.
      return row.at(-1)?.kind === "fork" ? w + g.forkEnd : w;
    })
  );
  return { rows, width, height, hung: placing.hung, limit };
};

/** The widest a row of `count` cards is. */
const rowOf = (count: number): number => count * g.along + (count - 1) * g.gap;

/**
 * The phase's rows: the fewest cards across for which they stand within
 * the canvas's height, so a phase is as narrow as it can be and the
 * flow goes on to the right; where none does, the widest.
 */
const phaseRows = (parts: readonly Part[], height: number) => {
  let chosen = rowsWithin(parts, rowOf(MOST_ACROSS), new Set());
  for (let count = LEAST_ACROSS; count <= MOST_ACROSS; count += 1) {
    const each = rowsWithin(parts, rowOf(count), new Set());
    if (each.height <= height) {
      chosen = each;
      break;
    }
  }
  return chosen;
};

/** Phases as columns of rows across, each as tall as the canvas, from the left. */
const placeInRows = (
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[],
  room: { width: number; height: number }
): Placement => {
  const parts = partsOf(tasks);
  // The height a column's rows may take: the canvas less its edges and the lane round them.
  const height = Math.max(
    g.across,
    room.height - EDGE_ROOM * 2 - LANE_HEAD - LANE_PAD * 2
  );
  const placing = emptyPlacing(new Set());
  const lanes: Lane[] = [];
  let x = 0;
  let tallest = 0;
  let before:
    | { parts: Part[]; right: number; join: number | undefined }
    | undefined;
  for (const group of byPhase(parts, phases)) {
    const {
      rows,
      width,
      height: own,
      hung,
      limit,
    } = phaseRows(group.parts, height);
    for (const key of hung) {
      placing.hung.add(key);
    }
    // The column hugs its rows: a phase of two steps is two steps wide.
    const columnWidth = Math.max(width, g.along);
    let y = 0;
    for (const [index, row] of rows.entries()) {
      const seat = rowSeat(row, limit, placing);
      const spine = y + seat.above;
      const [first] = row;
      if (first !== undefined) {
        const previous = rows[index - 1];
        if (previous !== undefined) {
          // Down from the row before, round the left of this row's start.
          const last = previous.at(-1);
          const gap = y - g.rowGap / 2;
          const join =
            last?.kind === "fork"
              ? x + rowSeat(previous, limit, placing).w + g.forkEnd - 16
              : undefined;
          for (const out of outsOfRow(previous)) {
            placing.hints.set(`${out}>${first.key}`, { viaY: gap, viaX: join });
          }
        } else if (before !== undefined) {
          // From the phase before: branches ending it meet inside it, else
          // the line crosses the gap between them in its middle.
          for (const out of outsOfRow(before.parts)) {
            placing.hints.set(`${out}>${first.key}`, {
              viaX: before.join ?? before.right + PHASE_GAP / 2,
            });
          }
        }
      }
      placeRow(row, x, spine, limit, placing);
      y += heightOf(seat) + g.rowGap;
    }
    const columnHeight = Math.max(height, own);
    tallest = Math.max(tallest, columnHeight);
    if (group.phase !== null) {
      lanes.push({
        phase: group.phase.id,
        first: true,
        box: {
          left: x - LANE_PAD,
          top: -LANE_HEAD,
          width: columnWidth + LANE_PAD * 2,
          height: columnHeight + LANE_HEAD + LANE_PAD,
        },
      });
    }
    const lastRow = rows.at(-1) ?? [];
    before = {
      parts: lastRow,
      right: x + columnWidth,
      join:
        lastRow.at(-1)?.kind === "fork"
          ? x + rowSeat(lastRow, limit, placing).w + g.forkEnd - 16
          : undefined,
    };
    x += columnWidth + PHASE_GAP;
  }
  return {
    slots: placing.slots,
    groups: placing.groups,
    branchOut: placing.branchOut,
    hints: placing.hints,
    lanes,
    width: x - PHASE_GAP,
    height: tallest,
    slotW: g.along,
    slotH: g.across,
  };
};

/** A placing placed along rows, turned to read down: across becomes down, along becomes across. */
const turned = (
  placing: Placing
): Pick<Placement, "slots" | "groups" | "branchOut" | "hints"> => ({
  slots: new Map(
    [...placing.slots].map(([key, slot]) => [
      key,
      { x: slot.y, y: slot.x, flow: "down" as const },
    ])
  ),
  groups: new Map(
    [...placing.groups].map(([key, box]) => [
      key,
      {
        left: box.top,
        top: box.left,
        width: box.height,
        height: box.width,
        body: box.body === "across" ? ("down" as const) : ("across" as const),
      },
    ])
  ),
  branchOut: new Map(
    [...placing.branchOut].map(([key, side]) => [
      key,
      side === "right" ? ("bottom" as const) : ("right" as const),
    ])
  ),
  hints: new Map(
    [...placing.hints].map(([key, hint]) => [
      key,
      {
        ...(hint.viaY === undefined ? {} : { viaX: hint.viaY }),
        ...(hint.viaX === undefined ? {} : { viaY: hint.viaX }),
      },
    ])
  ),
});

/**
 * Phases as columns read down, side by side to the right, or the whole
 * workflow as one column. Each column is placed as one row along the
 * flow, with no width to break at, and turned; its steps' branches stand
 * side by side under them, at any depth. A phase's last steps reach the
 * next by going down past their column, across the gap, and in at the
 * next column's top.
 */
const placeColumns = (
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[]
): Placement => {
  const parts = partsOf(tasks);
  const placing = emptyPlacing(new Set());
  const spans: {
    phase: LabPhase | null;
    from: number;
    to: number;
    along: number;
  }[] = [];
  // Along the flow is x here, across it y; turned at the end.
  let v = 0;
  let longest = 0;
  let before: { parts: Part[]; along: number; to: number } | undefined;
  for (const group of byPhase(parts, phases)) {
    const seat = rowSeat(group.parts, Number.POSITIVE_INFINITY, placing);
    const [first] = group.parts;
    if (before !== undefined && first !== undefined) {
      for (const out of outsOfRow(before.parts)) {
        // Down past the column's end, with room for each line's own +.
        placing.hints.set(`${out}>${first.key}`, {
          viaX: before.along + g.gapWide,
          viaY: before.to + PHASE_GAP / 2,
        });
      }
    }
    const end = placeRow(
      group.parts,
      0,
      v + seat.above,
      Number.POSITIVE_INFINITY,
      placing
    );
    const across = heightOf(seat);
    spans.push({ phase: group.phase, from: v, to: v + across, along: end });
    longest = Math.max(longest, end);
    before = { parts: group.parts, along: end, to: v + across };
    v += across + PHASE_GAP;
  }
  const lanes: Lane[] = spans.flatMap((span) =>
    span.phase === null
      ? []
      : [
          {
            phase: span.phase.id,
            first: true,
            // Every column as long as the longest, so the lanes end as one.
            // Its name stands over the line that comes in from the phase before.
            box: {
              left: span.from - LANE_PAD,
              top: -LANE_HEAD - NAME_ROOM,
              width: span.to - span.from + LANE_PAD * 2,
              height: longest + LANE_HEAD + NAME_ROOM + g.gapWide + LANE_PAD,
            },
          },
        ]
  );
  return {
    ...turned(placing),
    lanes,
    width: Math.max(0, v - PHASE_GAP),
    height: longest,
    slotW: g.across,
    slotH: g.along,
  };
};

/**
 * The whole workflow as one column read down, its phases stacked down it
 * as sections: every phase on one spine, so the line runs straight from
 * one into the next, its name over it in the room between them.
 */
const placeDown = (
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[]
): Placement => {
  const parts = partsOf(tasks);
  const placing = emptyPlacing(new Set());
  const groups = byPhase(parts, phases);
  const seats = groups.map((group) =>
    rowSeat(group.parts, Number.POSITIVE_INFINITY, placing)
  );
  // One spine for every phase: the widest reach either side of it.
  const above = Math.max(0, ...seats.map((seat) => seat.above));
  const below = Math.max(0, ...seats.map((seat) => seat.below));
  const across = above + g.across + below;
  // Between two phases: the lane's foot, its name's room and the next lane's top.
  const between = LANE_PAD * 2 + LANE_HEAD + g.gapWide;
  const spans: { phase: LabPhase | null; from: number; to: number }[] = [];
  let u = 0;
  let previous: Part[] | undefined;
  for (const group of groups) {
    const [first] = group.parts;
    if (previous !== undefined && first !== undefined) {
      for (const out of outsOfRow(previous)) {
        placing.hints.set(`${out}>${first.key}`, { viaX: u - between / 2 });
      }
    }
    const end = placeRow(
      group.parts,
      u,
      above,
      Number.POSITIVE_INFINITY,
      placing
    );
    spans.push({ phase: group.phase, from: u, to: end });
    previous = group.parts;
    u = end + between;
  }
  const lanes: Lane[] = spans.flatMap((span) =>
    span.phase === null
      ? []
      : [
          {
            phase: span.phase.id,
            first: true,
            box: {
              left: -LANE_PAD,
              top: span.from - LANE_HEAD,
              width: across + LANE_PAD * 2,
              height: span.to - span.from + LANE_HEAD + LANE_PAD,
            },
          },
        ]
  );
  return {
    ...turned(placing),
    lanes,
    width: across,
    height: Math.max(0, u - between),
    slotW: g.across,
    slotH: g.along,
  };
};

/** Places the workflow one way, with that way's geometry held while it does. */
export const place = (
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[],
  room: { width: number; height: number },
  layout: LayoutName = "columns",
  /** Every card shows its foot (the Technical view): taller slots down the flow. */
  technical = false
): Placement => {
  Object.assign(
    g,
    layout === "rows"
      ? ROWS
      : { ...COLUMNS, along: COLUMNS.along + (technical ? FOOT : 0) }
  );
  try {
    if (layout === "rows") {
      return placeInRows(tasks, phases, room);
    }
    return layout === "down"
      ? placeDown(tasks, phases)
      : placeColumns(tasks, phases);
  } finally {
    Object.assign(g, ROWS);
  }
};

// ---- Lines -----------------------------------------------------------------

export interface Point {
  x: number;
  y: number;
}

/** A card's box as the router reads it. */
export interface RouteBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const OUT = 20;

const pointOn = (box: RouteBox, side: Side): Point => {
  const midX = (box.left + box.right) / 2;
  const midY = (box.top + box.bottom) / 2;
  if (side === "left") {
    return { x: box.left, y: midY };
  }
  if (side === "right") {
    return { x: box.right, y: midY };
  }
  if (side === "top") {
    return { x: midX, y: box.top };
  }
  return { x: midX, y: box.bottom };
};

/** Which way a line travels as it leaves by `side`. */
const away: Record<Side, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

const across = (side: Side): boolean => side === "left" || side === "right";

/** Between a line out of one side and into another, both across: on, or back along a gap. */
const betweenAcross = (
  a: RouteBox,
  b: RouteBox,
  p1: Point,
  p2: Point,
  way: number,
  hint: Hint | undefined
): Point[] => {
  if ((p2.x - p1.x) * way > 0 && hint?.viaY === undefined) {
    const mx = hint?.viaX ?? (p1.x + p2.x) / 2;
    return [
      { x: mx, y: p1.y },
      { x: mx, y: p2.y },
    ];
  }
  const my =
    hint?.viaY ??
    (b.top >= a.bottom
      ? (a.bottom + b.top) / 2
      : Math.max(a.bottom, b.bottom) + OUT);
  if (hint?.viaX !== undefined) {
    // Branches that rejoin on the next row meet beside their stack first.
    return [
      { x: hint.viaX, y: p1.y },
      { x: hint.viaX, y: my },
      { x: p2.x, y: my },
    ];
  }
  return [
    { x: p1.x, y: my },
    { x: p2.x, y: my },
  ];
};

/** Between a line out of a card's foot and into another's top: on down, or across a gap. */
const betweenDown = (
  a: RouteBox,
  b: RouteBox,
  p1: Point,
  p2: Point,
  way: number,
  hint: Hint | undefined
): Point[] => {
  if ((p2.y - p1.y) * way > 0 && hint?.viaX === undefined) {
    const my = hint?.viaY ?? (p1.y + p2.y) / 2;
    return [
      { x: p1.x, y: my },
      { x: p2.x, y: my },
    ];
  }
  const mx =
    hint?.viaX ??
    (b.left >= a.right
      ? (a.right + b.left) / 2
      : Math.max(a.right, b.right) + OUT);
  if (hint?.viaY !== undefined) {
    // Down past what stands under it first, then across, then back up.
    return [
      { x: p1.x, y: hint.viaY },
      { x: mx, y: hint.viaY },
      { x: mx, y: p2.y },
    ];
  }
  return [
    { x: mx, y: p1.y },
    { x: mx, y: p2.y },
  ];
};

/**
 * The line from `a` to `b` as right-angled stretches: out of `a` by `out`,
 * into `b` by `into` (the side it enters by), along the gap `hint` names
 * where it must turn back.
 */
export const route = (
  a: RouteBox,
  b: RouteBox,
  out: Side,
  into: Side,
  hint: Hint | undefined
): Point[] => {
  const p0 = pointOn(a, out);
  const p3 = pointOn(b, into);
  const p1 = { x: p0.x + away[out].x * OUT, y: p0.y + away[out].y * OUT };
  const p2 = { x: p3.x + away[into].x * OUT, y: p3.y + away[into].y * OUT };
  let middle: Point[];
  if (across(out) && across(into)) {
    middle = betweenAcross(a, b, p1, p2, away[out].x, hint);
  } else if (!(across(out) || across(into))) {
    middle = betweenDown(a, b, p1, p2, away[out].y, hint);
  } else if (across(out)) {
    middle = [{ x: p2.x, y: p1.y }];
  } else if (hint?.viaY !== undefined && hint.viaX !== undefined) {
    middle = [
      { x: p1.x, y: hint.viaY },
      { x: hint.viaX, y: hint.viaY },
      { x: hint.viaX, y: p2.y },
    ];
  } else {
    middle = [{ x: p1.x, y: p2.y }];
  }
  return [p0, p1, ...middle, p2, p3];
};

/**
 * A repeat's way back, from a last step of its body to its step: out of
 * the step's side, along the inside of the bracket's end and foot (body
 * across) or end (body down), so it passes nothing of the body however
 * deep that is.
 */
export const loopRoute = (
  last: RouteBox,
  head: RouteBox,
  group: { left: number; top: number; width: number; height: number },
  body: "across" | "down"
): Point[] => {
  const gx = group.left + group.width - 12;
  const gy = group.top + group.height - 12;
  if (body === "across") {
    // Out of its end, down the bracket's end and along its foot, up into the step's.
    const ly = (last.top + last.bottom) / 2;
    const hx = (head.left + head.right) / 2;
    const ex = Math.max(last.right + 12, gx);
    return [
      { x: last.right, y: ly },
      { x: ex, y: ly },
      { x: ex, y: gy },
      { x: hx, y: gy },
      { x: hx, y: head.bottom },
    ];
  }
  // Read down: out of its foot, along the bracket's foot and up its end,
  // into the step's side, so it passes nothing of the body, however deep.
  const lx = (last.left + last.right) / 2;
  const hy = (head.top + head.bottom) / 2;
  return [
    { x: lx, y: last.bottom },
    { x: lx, y: gy },
    { x: gx, y: gy },
    { x: gx, y: hy },
    { x: head.right, y: hy },
  ];
};

/** The sides a line leaves and enters by: along the way each card is read, or a step's branches. */
export const sidesOf = (
  from: Flow,
  to: Flow,
  fromBranches: Side | undefined
): { out: Side; into: Side } => {
  const outOf: Record<Flow, Side> = {
    right: "right",
    left: "left",
    down: "bottom",
  };
  const intoOf: Record<Flow, Side> = {
    right: "left",
    left: "right",
    down: "top",
  };
  return { out: fromBranches ?? outOf[from], into: intoOf[to] };
};

// ---- Scoring -----------------------------------------------------------------

/** How a placement reads: its collisions, how tall and wide it is, how often its lines cross. */
export interface Score {
  /** Labels, +'s or lines that collide (flow-check.ts): none is the first thing asked. */
  collisions: number;
  height: number;
  width: number;
  crossings: number;
}

/** Whether a horizontal and a vertical stretch cross inside both. */
const crosses = (h: [Point, Point], v: [Point, Point]): boolean => {
  const [h0, h1] = h;
  const [v0, v1] = v;
  const { x } = v0;
  const { y } = h0;
  return (
    x > Math.min(h0.x, h1.x) + 1 &&
    x < Math.max(h0.x, h1.x) - 1 &&
    y > Math.min(v0.y, v1.y) + 1 &&
    y < Math.max(v0.y, v1.y) - 1
  );
};

/** How often the lines cross each other. */
export const crossingsOf = (lines: readonly (readonly Point[])[]): number => {
  const stretches = lines.map((points) =>
    points
      .slice(1)
      .map((point, at): [Point, Point] => [points[at] ?? point, point])
  );
  let crossings = 0;
  for (const [i, line] of stretches.entries()) {
    for (const other of stretches.slice(i + 1)) {
      for (const s of line) {
        for (const o of other) {
          const sh = Math.abs(s[0].y - s[1].y) < 0.5;
          const oh = Math.abs(o[0].y - o[1].y) < 0.5;
          if ((sh && !oh && crosses(s, o)) || (!sh && oh && crosses(o, s))) {
            crossings += 1;
          }
        }
      }
    }
  }
  return crossings;
};

/** Scores a placement's lines, drawn between its slots. */
export const scoreOf = (
  placement: Placement,
  lines: readonly (readonly Point[])[],
  collisions: number
): Score => ({
  collisions,
  height: placement.height,
  width: placement.width,
  crossings: crossingsOf(lines),
});

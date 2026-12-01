import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";

// The layout lab's placement (concept/workflow-canvas only): five ways to
// place one workflow's steps on the canvas, all from the same model (the
// steps in order; a condition's branches; a repeat's body; phases if it
// has them) and drawn by the same cards, lines and router, so only the
// placement differs. Pure: it places slots of one size (a card's width
// and the tallest card's height); the cards are centred in their slots
// and the lines are drawn from the cards as measured (flow-lab.tsx).
//
// - Spine: everything on one row, left to right, as concept E draws it
//   today. The reference the others are judged against.
// - Phase rows: each phase is a row read left to right; the next phase
//   starts on the row below, its name at the row's start, and the line
//   drops from a row's end, back under it, to the next row's start.
//   Without phases it is one row.
// - Fit wrap: rows that read left to right and wrap like lines of text.
//   The row's width is chosen so the drawing's shape matches the room
//   it is shown in (the largest zoom at which it fits), again whenever
//   the room changes. A step with branches or a repeat is never split.
//   `serpentine` runs every other row right to left instead, so a wrap
//   is a short turn rather than a return across the whole width.
// - Structure down: the main path runs left to right; what is nested
//   hangs below its step as a column, read top to bottom: a condition's
//   branches side by side under it, a repeat's body under its step. A
//   branch rejoins the main path just before the next step.
// - Phase columns: each phase is a column read top to bottom, the
//   columns left to right; a condition's branches side by side under it.
//   Without phases the steps are split into columns of even height, as
//   many as fit the room's shape best.
// - Auto: places it the two ways made for 100% (Fill and Phase rows,
//   below) and keeps the one with no collisions that is the least to
//   scroll and leaves the fewest holes beside its rows. The five above
//   stay behind the lab's address only (`?l=`), judged by how small they
//   fit, which a workflow opening at 100% no longer asks.

/** A side of a card a line leaves or enters by. */
export type Side = "left" | "right" | "top" | "bottom";

/** The way a card is read: the line comes in and goes out along it. */
export type Flow = "right" | "left" | "down";

export type LayoutName =
  | "fill"
  | "phases"
  | "spine"
  | "rows"
  | "wrap"
  | "down"
  | "columns";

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

/** What a placement gives the drawing. */
export interface Placement {
  /** Each card's slot, by its key: a step's id, `start` or `end`. */
  slots: Map<string, Slot>;
  /** A repeat's bracket, by `group:<id>`, and how its body reads. */
  groups: Map<string, LabBox & { body: "across" | "down" }>;
  /** Where a step with branches sends them. */
  branchOut: Map<string, Side>;
  /** A phase's name: where it stands, at a row's start (`middle`, on the row's middle) or a column's top. */
  names: { id: string; x: number; y: number; middle: boolean }[];
  /** Ways for lines between rows or columns, by `from>to`. */
  hints: Map<string, Hint>;
  width: number;
  height: number;
  /** The width its cards were placed at. */
  slotW: number;
  /** At 100%: each row's width and height, for what it leaves empty. */
  rows?: { w: number; h: number }[];
}

/** A placement before `place` says the card width it used. */
type Laid = Omit<Placement, "slotW">;

/** Where a line that turns back must run: along a gap, not through cards. */
export interface Hint {
  viaX?: number;
  viaY?: number;
}

/** A slot: a card's width and the tallest card's height, as the earlier layouts place them. */
export const SLOT_W = 256;
export const SLOT_H = 104;
/** Between two steps along a line; more where a label and a + share it. */
const GAP = 64;

/**
 * The card's width and the room between two steps that the placing in
 * hand uses. The earlier layouts keep SLOT_W and GAP; Fill and Phase rows
 * choose theirs for the room (`cardFor`), so a row of cards runs the
 * width. Held here while `place` runs, synchronously, rather than passed
 * through every function that places a part: a concept's shortcut, which
 * a real canvas would pass as an argument.
 */
const card = { w: SLOT_W, gap: GAP };

/** The card widths Fill and Phase rows choose from (14rem, 15rem, 16rem), and the least room between two steps (48px). */
const CARD_WIDTHS = [256, 240, 224] as const;
const GAP_LEAST = 48;
const GAP_WIDE = 176;
/** Under a step whose branches hang below it, and under its branches where they rejoin. */
const DROP = 160;
const REJOIN = 112;
/** How soon after its card a fork's line splits into its branches. */
const SPLIT = 28;
/** Between rows, and between branches stacked one above the other. */
const ROW_GAP = 128;
const STACK_GAP = 32;
/** Round a repeat's steps, and under them for the arc back. */
const PAD = 24;
const ARC_ROOM = 40;
/** Room for a phase's name at a row's start, or over a column. */
const NAME_H = 56;

/** One thing along the main path: a step, a step with branches, or a repeat. */
type Part =
  | { kind: "step"; key: string }
  | { kind: "fork"; key: string; branches: string[][] }
  | { kind: "loop"; key: string; body: string[] };

/** The main path as parts, from where it starts to where it ends. */
export const partsOf = (tasks: readonly DiagramTask[]): Part[] => [
  { kind: "step", key: "start" },
  ...tasks.map((task): Part => {
    if (task.kind === "forEach") {
      return {
        kind: "loop",
        key: task.id,
        body: (task.scopes[0]?.tasks ?? []).map(({ id }) => id),
      };
    }
    if (task.scopes.length > 0) {
      return {
        kind: "fork",
        key: task.id,
        branches: task.scopes.map((scope) => scope.tasks.map(({ id }) => id)),
      };
    }
    return { kind: "step", key: task.id };
  }),
  { kind: "step", key: "end" },
];

/** A run of cards along a line: its length. */
const runLength = (count: number): number =>
  count === 0 ? 0 : count * card.w + (count - 1) * card.gap;

/** A part's size laid across: its width and height. */
const sizeAcross = (part: Part): { w: number; h: number } => {
  if (part.kind === "fork") {
    const widest = Math.max(
      0,
      ...part.branches.map((b) => runLength(b.length))
    );
    const count = part.branches.length;
    return {
      w: card.w + GAP_WIDE + widest,
      h: Math.max(SLOT_H, count * SLOT_H + (count - 1) * STACK_GAP),
    };
  }
  if (part.kind === "loop") {
    return {
      w: PAD * 2 + card.w + GAP_WIDE + runLength(part.body.length),
      h: PAD * 2 + SLOT_H + ARC_ROOM,
    };
  }
  return { w: card.w, h: SLOT_H };
};

/** The room before a part along a row: wider after a fork, for its rejoining lines. */
const gapBefore = (parts: readonly Part[], at: number): number => {
  const before = parts[at - 1];
  if (before === undefined) {
    return 0;
  }
  return before.kind === "fork" ? GAP_WIDE : card.gap;
};

interface Placed {
  slots: Map<string, Slot>;
  groups: Placement["groups"];
  branchOut: Map<string, Side>;
}

const emptyPlaced = (): Placed => ({
  slots: new Map(),
  groups: new Map(),
  branchOut: new Map(),
});

/** A row of parts read left to right from (x, y), each centred on the row: its width and height. */
const rowSize = (parts: readonly Part[]): { w: number; h: number } => {
  let w = 0;
  let h = 0;
  for (const [at, part] of parts.entries()) {
    const size = sizeAcross(part);
    w += gapBefore(parts, at) + size.w;
    h = Math.max(h, size.h);
  }
  return { w, h };
};

/** Places a row of parts read left to right, its top left at (x, y). */
const placeRow = (
  parts: readonly Part[],
  x: number,
  y: number,
  into: Placed,
  hints: Map<string, Hint>
): { w: number; h: number } => {
  const { w, h } = rowSize(parts);
  let at = x;
  for (const [index, part] of parts.entries()) {
    at += gapBefore(parts, index);
    const size = sizeAcross(part);
    const top = y + (h - size.h) / 2;
    if (part.kind === "fork") {
      into.slots.set(part.key, {
        x: at,
        y: top + (size.h - SLOT_H) / 2,
        flow: "right",
      });
      into.branchOut.set(part.key, "right");
      for (const [b, branch] of part.branches.entries()) {
        const [first] = branch;
        if (first !== undefined) {
          // Each branch splits off just after the card: its own long way in.
          hints.set(`${part.key}>${first}`, { viaX: at + card.w + SPLIT });
        }
        for (const [i, key] of branch.entries()) {
          into.slots.set(key, {
            x: at + card.w + GAP_WIDE + i * (card.w + card.gap),
            y: top + b * (SLOT_H + STACK_GAP),
            flow: "right",
          });
        }
      }
    } else if (part.kind === "loop") {
      into.groups.set(`group:${part.key}`, {
        left: at,
        top,
        width: size.w,
        height: size.h,
        body: "across",
      });
      into.slots.set(part.key, { x: at + PAD, y: top + PAD, flow: "right" });
      into.branchOut.set(part.key, "right");
      for (const [i, key] of part.body.entries()) {
        into.slots.set(key, {
          x: at + PAD + card.w + GAP_WIDE + i * (card.w + card.gap),
          y: top + PAD,
          flow: "right",
        });
      }
    } else {
      into.slots.set(part.key, { x: at, y: top, flow: "right" });
    }
    at += size.w;
  }
  return { w, h };
};

/** Turns a placed row round within [x, x + w]: read right to left. */
const mirrorRow = (
  keys: readonly string[],
  groupKeys: readonly string[],
  x: number,
  w: number,
  into: Placed
): void => {
  for (const key of keys) {
    const slot = into.slots.get(key);
    if (slot !== undefined) {
      into.slots.set(key, {
        x: x + w - (slot.x - x) - card.w,
        y: slot.y,
        flow: "left",
      });
    }
    if (into.branchOut.has(key)) {
      into.branchOut.set(key, "left");
    }
  }
  for (const key of groupKeys) {
    const group = into.groups.get(key);
    if (group !== undefined) {
      into.groups.set(key, {
        ...group,
        left: x + w - (group.left - x) - group.width,
      });
    }
  }
};

/** Every card key of a part. */
const keysOf = (part: Part): string[] => {
  if (part.kind === "fork") {
    return [part.key, ...part.branches.flat()];
  }
  if (part.kind === "loop") {
    return [part.key, ...part.body];
  }
  return [part.key];
};

/** The first and last card a line comes into and leaves a part by. */
const ends = (part: Part): { first: string; last: string } => ({
  first: part.key,
  last: part.kind === "loop" ? `group:${part.key}` : part.key,
});

/** The parts grouped by phase, the start in the first and the end in the last. */
const byPhase = (
  parts: readonly Part[],
  phases: readonly LabPhase[]
): { phase: LabPhase | null; parts: Part[] }[] => {
  if (phases.length === 0) {
    return [{ phase: null, parts: [...parts] }];
  }
  const groups: { phase: LabPhase | null; parts: Part[] }[] = phases.map(
    (phase) => ({
      phase,
      parts: parts.filter((part) => phase.steps.includes(part.key)),
    })
  );
  const [first] = groups;
  const last = groups.at(-1);
  const [start] = parts;
  const end = parts.at(-1);
  if (first !== undefined && start !== undefined) {
    first.parts.unshift(start);
  }
  if (last !== undefined && end !== undefined) {
    last.parts.push(end);
  }
  // Steps no phase holds go with the phase before them.
  return groups.filter((group) => group.parts.length > 0);
};

/** The line from a row's last card to the next row's first: along the gap between them. */
const wrapHint = (
  from: Part | undefined,
  to: Part | undefined,
  hint: Hint,
  hints: Map<string, Hint>
): void => {
  if (from === undefined || to === undefined) {
    return;
  }
  // A step with branches is left by each branch's last step.
  const lasts =
    from.kind === "fork"
      ? from.branches.flatMap((branch) => branch.slice(-1))
      : [ends(from).last];
  for (const last of lasts) {
    hints.set(`${last}>${ends(to).first}`, hint);
  }
};

/** Where the branches of a step with branches meet, beside their stack, read the way the row runs; none for any other step. */
const joinOf = (part: Part | undefined, placed: Placed): number | undefined => {
  if (part?.kind !== "fork") {
    return undefined;
  }
  const lasts = part.branches.flatMap((branch) => {
    const slot = placed.slots.get(branch.at(-1) ?? "");
    return slot === undefined ? [] : [slot];
  });
  if (lasts.some((slot) => slot.flow === "left")) {
    return Math.min(...lasts.map((slot) => slot.x)) - GAP_WIDE;
  }
  return Math.max(...lasts.map((slot) => slot.x + card.w)) + GAP_WIDE;
};

/** Rows of parts, each read left to right (or, `serpentine`, every other right to left). */
const placeRows = (
  rows: readonly { phase: LabPhase | null; parts: Part[] }[],
  serpentine: boolean
): Laid => {
  const placed = emptyPlaced();
  const hints = new Map<string, Hint>();
  const names: Placement["names"] = [];
  // A phase's name stands on its lane (lanesOf), not in a column of its own.
  const x0 = 0;
  let y = 0;
  let width = 0;
  // Where a row's last step's branches meet before the line turns down.
  let joinX: number | undefined;
  for (const [index, row] of rows.entries()) {
    const { w, h } = placeRow(row.parts, x0, y, placed, hints);
    if (serpentine && index % 2 === 1) {
      for (const part of row.parts) {
        if (part.kind === "fork") {
          for (const branch of part.branches) {
            const key = `${part.key}>${branch[0] ?? ""}`;
            const hint = hints.get(key);
            if (hint?.viaX !== undefined) {
              hints.set(key, { viaX: x0 + w - (hint.viaX - x0) });
            }
          }
        }
      }
      mirrorRow(
        row.parts.flatMap(keysOf),
        row.parts.flatMap((part) =>
          part.kind === "loop" ? [`group:${part.key}`] : []
        ),
        x0,
        w,
        placed
      );
    }
    wrapHint(
      rows[index - 1]?.parts.at(-1),
      row.parts[0],
      { viaY: y - ROW_GAP / 2, viaX: joinX },
      hints
    );
    joinX = joinOf(row.parts.at(-1), placed);
    width = Math.max(width, x0 + w, (joinX ?? 0) + card.gap);
    y += h + ROW_GAP;
  }
  return {
    ...placed,
    names,
    hints,
    width,
    height: Math.max(0, y - ROW_GAP),
  };
};

/** Splits parts into rows no wider than `limit`, never splitting a part. */
const wrapInto = (parts: readonly Part[], limit: number): Part[][] => {
  const rows: Part[][] = [[]];
  for (const part of parts) {
    const row = rows.at(-1) ?? [];
    const next = [...row, part];
    if (row.length > 0 && rowSize(next).w > limit) {
      // A row never ends on a step with branches: its branches would
      // rejoin on the next row along one shared way, with no room of
      // their own. It goes down with the step after it.
      const last = row.at(-1);
      if (last?.kind === "fork" && row.length > 1) {
        row.pop();
        rows.push([last, part]);
      } else {
        rows.push([part]);
      }
    } else {
      row.splice(0, row.length, ...next);
    }
  }
  return rows;
};

/** The zoom at which a drawing of `w` by `h` fits a room, at most 100%. */
export const fitZoom = (
  w: number,
  h: number,
  room: { width: number; height: number }
): number =>
  Math.min(
    1,
    (room.width - 96) / Math.max(w, 1),
    (room.height - 96) / Math.max(h, 1)
  );

/** Every width a row could wrap at: each part's end along one long row. */
const wrapWidths = (parts: readonly Part[]): number[] => {
  const widths: number[] = [];
  for (let count = 1; count <= parts.length; count += 1) {
    widths.push(rowSize(parts.slice(0, count)).w);
  }
  return widths;
};

/** Rows wrapped to the width at which the whole fits the room at the largest zoom. */
const placeWrap = (
  parts: readonly Part[],
  room: { width: number; height: number },
  serpentine: boolean
): Laid => {
  let best: Laid | undefined;
  let bestZoom = -1;
  for (const limit of wrapWidths(parts)) {
    const rows = wrapInto(parts, limit).map((each) => ({
      phase: null,
      parts: each,
    }));
    const placement = placeRows(rows, serpentine);
    const zoom = fitZoom(placement.width, placement.height, room);
    if (zoom > bestZoom + 0.001) {
      best = placement;
      bestZoom = zoom;
    }
  }
  return best ?? placeRows([{ phase: null, parts: [...parts] }], serpentine);
};

/** A part's size laid down a column: its width and height. */
const sizeDown = (part: Part): { w: number; h: number } => {
  const columnLength = (count: number): number =>
    count === 0 ? 0 : count * SLOT_H + (count - 1) * STACK_GAP;
  if (part.kind === "fork") {
    const count = part.branches.length;
    const tallest = Math.max(
      0,
      ...part.branches.map((b) => columnLength(b.length))
    );
    return {
      w: Math.max(card.w, count * card.w + (count - 1) * card.gap),
      h: SLOT_H + DROP + tallest,
    };
  }
  if (part.kind === "loop") {
    return {
      w: PAD * 2 + card.w + ARC_ROOM,
      h: PAD * 2 + SLOT_H + DROP + columnLength(part.body.length),
    };
  }
  return { w: card.w, h: SLOT_H };
};

/** Places a part's nested steps down from its card at (x, y): branches side by side, a body under it. */
const placeHanging = (
  part: Part,
  x: number,
  y: number,
  placed: Placed,
  spineFlow: Flow,
  hints: Map<string, Hint>
): void => {
  if (part.kind === "fork") {
    placed.slots.set(part.key, { x, y, flow: spineFlow });
    placed.branchOut.set(part.key, "bottom");
    for (const [b, branch] of part.branches.entries()) {
      const [first] = branch;
      if (first !== undefined) {
        // Each branch splits off just under the card: its own long way down.
        hints.set(`${part.key}>${first}`, { viaY: y + SLOT_H + SPLIT });
      }
      for (const [i, key] of branch.entries()) {
        placed.slots.set(key, {
          x: x + b * (card.w + card.gap),
          y: y + SLOT_H + DROP + i * (SLOT_H + STACK_GAP),
          flow: "down",
        });
      }
    }
  } else if (part.kind === "loop") {
    const size = sizeDown(part);
    placed.groups.set(`group:${part.key}`, {
      left: x,
      top: y,
      width: size.w,
      height: size.h,
      body: "down",
    });
    placed.slots.set(part.key, { x: x + PAD, y: y + PAD, flow: spineFlow });
    placed.branchOut.set(part.key, "bottom");
    for (const [i, key] of part.body.entries()) {
      placed.slots.set(key, {
        x: x + PAD,
        y: y + PAD + SLOT_H + DROP + i * (SLOT_H + STACK_GAP),
        flow: "down",
      });
    }
  } else {
    placed.slots.set(part.key, { x, y, flow: spineFlow });
  }
};

/** The main path across, what is nested hanging down under its step. */
const placeDown = (parts: readonly Part[]): Laid => {
  const placed = emptyPlaced();
  const hints = new Map<string, Hint>();
  let x = 0;
  let height = 0;
  for (const [index, part] of parts.entries()) {
    x += gapBefore(parts, index);
    const size = sizeDown(part);
    placeHanging(part, x, 0, placed, "right", hints);
    if (part.kind === "fork") {
      // Its branches rejoin under them all, then up the gap to the next step.
      const next = parts[index + 1];
      for (const branch of part.branches) {
        const last = branch.at(-1);
        if (last !== undefined && next !== undefined) {
          hints.set(`${last}>${ends(next).first}`, {
            viaY: size.h + REJOIN,
            viaX: x + size.w + GAP_WIDE / 2,
          });
        }
      }
    }
    x += size.w;
    height = Math.max(height, size.h);
  }
  return {
    ...placed,
    names: [],
    hints,
    width: x,
    height: height + REJOIN + card.gap,
  };
};

/** Columns of parts read top to bottom, the columns left to right, each under its phase's name. */
const placeColumnsOf = (
  columns: readonly { phase: LabPhase | null; parts: Part[] }[]
): Laid => {
  const placed = emptyPlaced();
  const hints = new Map<string, Hint>();
  const names: Placement["names"] = [];
  const named = columns.some((column) => column.phase !== null);
  const y0 = named ? NAME_H : 0;
  let x = 0;
  let height = 0;
  for (const [index, column] of columns.entries()) {
    const width = Math.max(...column.parts.map((part) => sizeDown(part).w));
    let y = y0;
    for (const [at, part] of column.parts.entries()) {
      const size = sizeDown(part);
      placeHanging(part, x, y, placed, "down", hints);
      const next = column.parts[at + 1];
      if (part.kind === "fork" && next !== undefined) {
        for (const branch of part.branches) {
          const last = branch.at(-1);
          if (last !== undefined) {
            hints.set(`${last}>${ends(next).first}`, {
              viaY: y + size.h + REJOIN,
            });
          }
        }
      }
      y += size.h + (part.kind === "fork" ? DROP : card.gap);
    }
    wrapHint(
      columns[index - 1]?.parts.at(-1),
      column.parts[0],
      { viaX: x - GAP_WIDE / 2 },
      hints
    );
    height = Math.max(height, y - card.gap);
    x += width + GAP_WIDE;
  }
  return { ...placed, names, hints, width: x - GAP_WIDE, height };
};

/** Splits parts into `count` columns of about even height, in order. */
const balance = (parts: readonly Part[], count: number): Part[][] => {
  const heights = parts.map((part) => sizeDown(part).h + card.gap);
  const total = heights.reduce((sum, h) => sum + h, 0);
  const target = total / count;
  const columns: Part[][] = [[]];
  let run = 0;
  for (const [at, part] of parts.entries()) {
    const h = heights[at] ?? 0;
    const column = columns.at(-1) ?? [];
    if (column.length > 0 && run + h / 2 > target && columns.length < count) {
      columns.push([part]);
      run = h;
    } else {
      column.push(part);
      run += h;
    }
  }
  return columns;
};

/** Phase columns, or columns of even height that fit the room best. */
const placeColumns = (
  parts: readonly Part[],
  phases: readonly LabPhase[],
  room: { width: number; height: number }
): Laid => {
  if (phases.length > 0) {
    return placeColumnsOf(byPhase(parts, phases));
  }
  let best: Laid | undefined;
  let bestZoom = -1;
  for (let count = 1; count <= Math.max(1, parts.length); count += 1) {
    const placement = placeColumnsOf(
      balance(parts, count).map((each) => ({ phase: null, parts: each }))
    );
    const zoom = fitZoom(placement.width, placement.height, room);
    if (zoom > bestZoom + 0.001) {
      best = placement;
      bestZoom = zoom;
    }
  }
  return best ?? placeColumnsOf([{ phase: null, parts: [...parts] }]);
};

// ---- At 100% -------------------------------------------------------------------
//
// A workflow opens at 100%, so the two layouts the lab keeps are made for
// it: rows as wide as the canvas is at 100%, the rest going on downward,
// to scroll down to. Every card of a row stands on one line, the row's
// spine, so the main path reads as one straight line per row; a step's
// branches stand beside it across while they fit the width, and hang
// below it (Structure down's way) when they would not.
//
// - Fill: the steps in order, a row broken only where the width ends.
// - Phase rows: each phase starts a row, and wraps within the width.

/** The room the drawing keeps either side of its rows (flow-lab.tsx's edge), and a lane's own. */
export const EDGE_ROOM = 48;
const LANE_ROOM = 10;

/** How wide a row may be in a canvas `width` wide at 100%. */
export const rowLimit = (width: number): number =>
  width - (EDGE_ROOM + LANE_ROOM) * 2;

/**
 * After branches across that end their row: room for their lines to meet
 * and turn down to the next row, less than a join between two steps
 * (GAP_WIDE), which also holds a + and a label.
 */
const FORK_END = 72;

/** After branches hung below their step: room for their rejoining line, less than across. */
const GAP_HUNG = 128;

/** A part as a row holds it: its width, and how far it reaches above and below its card on the spine. */
interface Seat {
  w: number;
  above: number;
  below: number;
  hung: boolean;
}

/** The parts made to hang although they fit across: a step with branches that would end its row. */
type Hung = ReadonlySet<string>;

/** Whether a part goes below its step: it does not fit the width across, or it is made to. */
const hangs = (part: Part, limit: number, hung: Hung): boolean =>
  part.kind !== "step" && (hung.has(part.key) || sizeAcross(part).w > limit);

const seatOf = (part: Part, limit: number, hung: Hung): Seat => {
  if (hangs(part, limit, hung)) {
    const size = sizeDown(part);
    if (part.kind === "loop") {
      return {
        w: size.w,
        above: PAD,
        below: size.h - PAD - SLOT_H,
        hung: true,
      };
    }
    // Under the branches, room for their lines to rejoin, and for the lane round them.
    return {
      w: size.w,
      above: 0,
      below: size.h - SLOT_H + REJOIN + LANE_ROOM * 2,
      hung: true,
    };
  }
  const size = sizeAcross(part);
  if (part.kind === "loop") {
    return { w: size.w, above: PAD, below: size.h - PAD - SLOT_H, hung: false };
  }
  const half = (size.h - SLOT_H) / 2;
  return { w: size.w, above: half, below: half, hung: false };
};

/** The room before a part in a row at 100%: less after branches hung below their step. */
const seatedGap = (
  parts: readonly Part[],
  at: number,
  limit: number,
  hung: Hung
): number => {
  const before = parts[at - 1];
  return before?.kind === "fork" && hangs(before, limit, hung)
    ? GAP_HUNG
    : gapBefore(parts, at);
};

/** A row's width, as `seats` stand along it. */
const seatedWidth = (
  parts: readonly Part[],
  limit: number,
  hung: Hung
): number =>
  parts.reduce(
    (sum, part, at) =>
      sum + seatedGap(parts, at, limit, hung) + seatOf(part, limit, hung).w,
    0
  );

/** Whether `parts` fit the width at 100%. */
const fits = (parts: readonly Part[], limit: number, hung: Hung): boolean =>
  seatedWidth(parts, limit, hung) <= limit;

/** Hangs `key` when that makes `parts` fit, and says whether they fit. */
const fitsHung = (
  parts: readonly Part[],
  key: string,
  limit: number,
  hung: Set<string>
): boolean => {
  if (hung.has(key)) {
    return fits(parts, limit, hung);
  }
  hung.add(key);
  if (fits(parts, limit, hung)) {
    return true;
  }
  hung.delete(key);
  return false;
};

/**
 * The rows `part` makes of `row`: one, with it at the end, or `row` and a
 * new row. A step whose branches hang below it ends its row: nothing
 * stands beside its branches, which would leave a hole under the row and
 * long lines down past them. The flow goes on at the next row's start.
 */
const placeNext = (
  row: readonly Part[],
  part: Part,
  limit: number,
  hung: Set<string>
): Part[][] => {
  const last = row.at(-1);
  if (last?.kind === "fork" && hangs(last, limit, hung)) {
    return [[...row], [part]];
  }
  const next = [...row, part];
  // A step with branches, or a repeat, that does not fit across beside the row may fit hung, at its end.
  if (
    fits(next, limit, hung) ||
    (part.kind !== "step" && fitsHung(next, part.key, limit, hung))
  ) {
    return [next];
  }
  if (last?.kind !== "fork") {
    return [[...row], [part]];
  }
  // Branches across, each a lane of its own beside their step, may end the
  // row where their lines have room to meet before the width ends.
  if (seatedWidth(row, limit, hung) + FORK_END <= limit) {
    return [[...row], [part]];
  }
  if (row.length > 1 && fits([last, part], limit, hung)) {
    return [row.slice(0, -1), [last, part]];
  }
  // Alone on its row and too wide across: its branches hang, and it ends the row.
  hung.add(last.key);
  return [[...row], [part]];
};

/** Ending its rows (a phase's last step), branches across would rejoin past the width with no room for their join: they hang. */
const hangEnd = (
  rows: readonly Part[][],
  limit: number,
  hung: Set<string>
): void => {
  const last = rows.at(-1);
  const end = last?.at(-1);
  if (
    last !== undefined &&
    end?.kind === "fork" &&
    !hangs(end, limit, hung) &&
    seatedWidth(last, limit, hung) + FORK_END > limit
  ) {
    hung.add(end.key);
  }
};

/**
 * Splits parts into rows no wider than `limit`. A row never ends on a
 * step whose branches stand across: their lines would rejoin past the
 * width. It goes down to the next row with the step after it, or, alone
 * on its row, hangs its branches below it, which is narrower, so the next
 * step fits beside it. `hung` gathers the steps made to hang.
 */
const breakInto = (
  parts: readonly Part[],
  limit: number,
  hung: Set<string>
): Part[][] => {
  const rows: Part[][] = [];
  for (const part of parts) {
    const row = rows.pop();
    rows.push(
      ...(row === undefined ? [[part]] : placeNext(row, part, limit, hung))
    );
  }
  hangEnd(rows, limit, hung);
  return rows;
};

/** Places one row from its top left (x, y), every card on its spine: its height. */
const placeSeated = (
  parts: readonly Part[],
  x: number,
  y: number,
  limit: number,
  hung: Hung,
  into: Placed,
  hints: Map<string, Hint>,
  /** Added to every gap between its parts, so the row runs the width. */
  extra = 0
): number => {
  const seats = parts.map((part) => seatOf(part, limit, hung));
  const above = Math.max(0, ...seats.map((seat) => seat.above));
  const below = Math.max(0, ...seats.map((seat) => seat.below));
  const spine = y + above;
  let at = x;
  for (const [index, part] of parts.entries()) {
    const gap =
      seatedGap(parts, index, limit, hung) + (index === 0 ? 0 : extra);
    at += gap;
    const seat = seats[index] ?? seatOf(part, limit, hung);
    const next = parts[index + 1];
    if (seat.hung) {
      if (part.kind === "loop") {
        placeHanging(part, at, spine - PAD, into, "right", hints);
      } else {
        placeHanging(part, at, spine, into, "right", hints);
        if (part.kind === "fork" && next !== undefined) {
          // The branches rejoin under them all, then up the gap to the next step.
          for (const branch of part.branches) {
            const last = branch.at(-1);
            if (last !== undefined) {
              hints.set(`${last}>${ends(next).first}`, {
                viaY: spine + sizeDown(part).h + REJOIN,
                viaX: at + seat.w + (GAP_HUNG + extra) / 2,
              });
            }
          }
        }
      }
    } else {
      placeRow([part], at, spine - seat.above, into, hints);
    }
    at += seat.w;
  }
  return above + SLOT_H + below;
};

/**
 * What each gap of a row gains so the row runs the width, as a justified
 * line of text does: none for the last row, nor where the gaps would grow
 * past twice the least, which would read as a break, not a row.
 */
const justified = (
  row: readonly Part[],
  limit: number,
  hung: Hung,
  last: boolean
): number => {
  const gaps = row.length - 1;
  if (last || gaps === 0) {
    return 0;
  }
  const each = (limit - seatedWidth(row, limit, hung)) / gaps;
  return each > 0 && each <= card.gap ? each : 0;
};

/** Rows placed one under the other from the left, each a row of `rows`, the lines between them along the gaps. */
const placeSeatedRows = (
  rows: readonly Part[][],
  limit: number,
  hung: Hung
): Laid => {
  const placed = emptyPlaced();
  const hints = new Map<string, Hint>();
  const sizes: { w: number; h: number }[] = [];
  let y = 0;
  let width = 0;
  for (const [index, row] of rows.entries()) {
    const extra = justified(row, limit, hung, index === rows.length - 1);
    const h = placeSeated(row, 0, y, limit, hung, placed, hints, extra);
    const w =
      seatedWidth(row, limit, hung) + extra * Math.max(0, row.length - 1);
    sizes.push({ w, h });
    width = Math.max(width, w);
    const from = rows[index - 1]?.at(-1);
    const [to] = row;
    if (from !== undefined && to !== undefined) {
      const gap = y - ROW_GAP / 2;
      if (from.kind === "fork" && hangs(from, limit, hung)) {
        // Hung branches ending a row: down past them, then left round the next row's start.
        wrapHint(from, to, { viaY: gap, viaX: -28 }, hints);
      } else {
        const join = joinOf(from, placed);
        if (from.kind === "fork" && join !== undefined) {
          // Branches across ending a row: each turns down just past its
          // lane, the lower one further out, so each line keeps a stretch
          // of its own for its + before they meet in the gap under the row.
          for (const [b, branch] of from.branches.entries()) {
            const last = branch.at(-1);
            if (last !== undefined) {
              hints.set(`${last}>${ends(to).first}`, {
                viaY: gap,
                viaX: join - GAP_WIDE + 24 * (b + 1),
              });
            }
          }
        } else {
          wrapHint(from, to, { viaY: gap, viaX: undefined }, hints);
        }
      }
    }
    y += h + ROW_GAP;
  }
  return {
    ...placed,
    names: [],
    hints,
    width,
    height: Math.max(0, y - ROW_GAP),
    rows: sizes,
  };
};

/** Fill: rows as wide as the canvas at 100%. */
const placeFill = (parts: readonly Part[], limit: number): Laid => {
  const hung = new Set<string>();
  return placeSeatedRows(breakInto(parts, limit, hung), limit, hung);
};

/** Phase rows at 100%: each phase from a new row, wrapped within the width. */
const placePhaseRows = (
  parts: readonly Part[],
  phases: readonly LabPhase[],
  limit: number
): Laid => {
  const hung = new Set<string>();
  return placeSeatedRows(
    byPhase(parts, phases).flatMap((group) =>
      breakInto(group.parts, limit, hung)
    ),
    limit,
    hung
  );
};

/**
 * The card width and least gap for rows `limit` wide: the most cards a
 * row holds, the widest card that holds as many. At 1440 that is four of
 * 224 (14rem), at 1280 three of 256 (16rem).
 */
export const cardFor = (limit: number): { w: number; gap: number } => {
  const many = (w: number): number =>
    Math.floor((limit + GAP_LEAST) / (w + GAP_LEAST));
  let best: number = SLOT_W;
  for (const w of CARD_WIDTHS) {
    if (many(w) > many(best)) {
      best = w;
    }
  }
  return { w: best, gap: GAP_LEAST };
};

/** Places the workflow one way, with `w` and `gap` held while it does. */
const placeWith = (w: number, gap: number, laying: () => Laid): Placement => {
  card.w = w;
  card.gap = gap;
  try {
    return { ...laying(), slotW: w };
  } finally {
    card.w = SLOT_W;
    card.gap = GAP;
  }
};

/** Places the workflow one way, for a room of the given size. */
export const place = (
  name: LayoutName,
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[],
  room: { width: number; height: number },
  serpentine: boolean
): Placement => {
  const parts = partsOf(tasks);
  const limit = rowLimit(room.width);
  if (name === "fill" || name === "phases") {
    const chosen = cardFor(limit);
    return placeWith(chosen.w, chosen.gap, () =>
      name === "fill"
        ? placeFill(parts, limit)
        : placePhaseRows(parts, phases, limit)
    );
  }
  return placeWith(SLOT_W, GAP, () => {
    if (name === "rows") {
      return placeRows(byPhase(parts, phases), serpentine);
    }
    if (name === "wrap") {
      return placeWrap(parts, room, serpentine);
    }
    if (name === "down") {
      return placeDown(parts);
    }
    if (name === "columns") {
      return placeColumns(parts, phases, room);
    }
    return placeRows([{ phase: null, parts }], false);
  });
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

/** A repeat's way back, from its last step to its first, round the outside of its body. */
export const loopRoute = (
  last: RouteBox,
  head: RouteBox,
  body: "across" | "down"
): Point[] => {
  if (body === "across") {
    const y = Math.max(last.bottom, head.bottom) + 28;
    const lx = (last.left + last.right) / 2;
    const hx = (head.left + head.right) / 2;
    return [
      { x: lx, y: last.bottom },
      { x: lx, y },
      { x: hx, y },
      { x: hx, y: head.bottom },
    ];
  }
  const x = Math.max(last.right, head.right) + 20;
  const ly = (last.top + last.bottom) / 2;
  const hy = (head.top + head.bottom) / 2;
  return [
    { x: last.right, y: ly },
    { x, y: ly },
    { x, y: hy },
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

/** How a placement reads in a room: the figures Auto weighs, in order. */
export interface Score {
  /** Labels, +'s or lines that collide (flow-check.ts): none is the first thing asked. */
  collisions: number;
  zoom: number;
  /** At 100%: how far it reaches past the canvas's width, and how tall it stands. */
  overflow: number;
  height: number;
  /** At 100%: the area its rows leave empty beside them, as a height of the full width. */
  empty: number;
  /** At 100%: what it costs to read, in pixels to scroll (lower reads better). */
  cost: number;
  crossings: number;
  length: number;
  turns: number;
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

/** Scores a placement's lines, drawn between its slots, for a room. */
export const scoreOf = (
  placement: Placement,
  lines: readonly (readonly Point[])[],
  turns: number,
  collisions: number,
  room: { width: number; height: number }
): Score => {
  const stretches = lines.map((points) =>
    points
      .slice(1)
      .map((point, at): [Point, Point] => [points[at] ?? point, point])
  );
  let crossings = 0;
  let length = 0;
  for (const [i, line] of stretches.entries()) {
    for (const [p, q] of line) {
      length += Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    }
    for (const other of stretches.slice(i + 1)) {
      for (const s of line) {
        for (const o of other) {
          const sh = Math.abs(s[0].y - s[1].y) < 0.5;
          const oh = Math.abs(o[0].y - o[1].y) < 0.5;
          if (sh && !oh && crosses(s, o)) {
            crossings += 1;
          } else if (!sh && oh && crosses(o, s)) {
            crossings += 1;
          }
        }
      }
    }
  }
  const limit = rowLimit(room.width);
  const overflow = Math.max(0, placement.width - limit);
  const rows = placement.rows ?? [{ w: placement.width, h: placement.height }];
  // A short last row is how text ends; a short row in the middle is a hole.
  const empty = rows.reduce(
    (sum, row, at) =>
      sum +
      ((limit - Math.min(row.w, limit)) *
        row.h *
        (at === rows.length - 1 ? 0.3 : 1)) /
        Math.max(limit, 1),
    0
  );
  return {
    collisions,
    zoom: fitZoom(placement.width, placement.height, room),
    overflow,
    height: placement.height,
    empty: Math.round(empty),
    cost: Math.round(
      placement.height +
        empty * 0.6 +
        overflow * 4 +
        crossings * 200 +
        turns * 40
    ),
    crossings,
    length: Math.round(length),
    turns,
  };
};

/** Whether `a` reads better than `b` at 100%: no collisions, then the least to scroll and the fewest holes. */
export const betterAt100 = (a: Score, b: Score): boolean => {
  if ((a.collisions === 0) !== (b.collisions === 0)) {
    return a.collisions === 0;
  }
  return a.cost < b.cost;
};

/** Whether `a` reads better than `b`: no collisions, then zoom to a 5% step, crossings, length, turns. */
export const better = (a: Score, b: Score): boolean => {
  if ((a.collisions === 0) !== (b.collisions === 0)) {
    return a.collisions === 0;
  }
  const za = Math.floor(a.zoom * 20);
  const zb = Math.floor(b.zoom * 20);
  if (za !== zb) {
    return za > zb;
  }
  if (a.crossings !== b.crossings) {
    return a.crossings < b.crossings;
  }
  if (Math.abs(a.length - b.length) > 200) {
    return a.length < b.length;
  }
  return a.turns < b.turns;
};

// ---- Lanes ---------------------------------------------------------------------

/** A phase's lane behind its steps: on the first of its rows it carries the phase's name. */
export interface Lane {
  phase: string;
  first: boolean;
  box: LabBox;
}

/** Room round a lane's steps, and over them for its name. */
// Less than a line's stub (20), so a line into a row's first step runs
// outside its lane, never along its edge.
const LANE_PAD = 10;
export const LANE_HEAD = 44;

/** A part's box: every card and bracket it holds. */
const extentOf = (part: Part, placement: Placement): LabBox | undefined => {
  const boxes = [
    ...keysOf(part).flatMap((key) => {
      const slot = placement.slots.get(key);
      return slot === undefined
        ? []
        : [
            {
              left: slot.x,
              top: slot.y,
              right: slot.x + placement.slotW,
              bottom: slot.y + SLOT_H,
            },
          ];
    }),
    ...(part.kind === "loop"
      ? [placement.groups.get(`group:${part.key}`)].flatMap((group) =>
          group === undefined
            ? []
            : [
                {
                  left: group.left,
                  top: group.top,
                  right: group.left + group.width,
                  bottom: group.top + group.height,
                },
              ]
        )
      : []),
  ];
  if (boxes.length === 0) {
    return undefined;
  }
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  return {
    left,
    top,
    width: Math.max(...boxes.map((box) => box.right)) - left,
    height: Math.max(...boxes.map((box) => box.bottom)) - top,
  };
};

/**
 * The lanes of a placement: each phase's steps, row by row, with one lane
 * a row (a phase that wraps has a lane on each row it stands on, its name
 * on the first), as tall as the row; in Phase columns, one a column.
 */
export const lanesOf = (
  placement: Placement,
  tasks: readonly DiagramTask[],
  phases: readonly LabPhase[],
  layout: LayoutName
): Lane[] => {
  if (phases.length === 0) {
    return [];
  }
  const parts = partsOf(tasks);
  const last = phases.at(-1)?.id;
  const phaseOf = (key: string): string | undefined => {
    if (key === "start") {
      return phases[0]?.id;
    }
    if (key === "end") {
      return last;
    }
    return phases.find((phase) => phase.steps.includes(key))?.id;
  };
  const placed = parts.flatMap((part) => {
    const box = extentOf(part, placement);
    const phase = phaseOf(part.key);
    return box === undefined || phase === undefined ? [] : [{ phase, box }];
  });
  // Rows: parts in order, a new row where one no longer stands beside
  // the one before (in columns, where it no longer stands under it).
  const rows: { phase: string; box: LabBox }[][] = [];
  for (const each of placed) {
    const row = rows.at(-1);
    const prev = row?.at(-1);
    const together =
      prev !== undefined &&
      (layout === "columns"
        ? each.box.left < prev.box.left + prev.box.width &&
          prev.box.left < each.box.left + each.box.width
        : each.box.top < prev.box.top + prev.box.height &&
          prev.box.top < each.box.top + each.box.height);
    if (row !== undefined && together) {
      row.push(each);
    } else {
      rows.push([each]);
    }
  }
  const lanes: Lane[] = [];
  const named = new Set<string>();
  for (const row of rows) {
    const top = Math.min(...row.map(({ box }) => box.top));
    // Every lane of a row starts at one top: room for a name when one of them carries it.
    const rowHead = row.some(({ phase }) => !named.has(phase))
      ? LANE_HEAD
      : LANE_PAD;
    let run: { phase: string; box: LabBox }[] = [];
    const close = (): void => {
      const [first] = run;
      if (first === undefined) {
        return;
      }
      const left = Math.min(...run.map(({ box }) => box.left));
      const right = Math.max(...run.map(({ box }) => box.left + box.width));
      const lowest = Math.max(...run.map(({ box }) => box.top + box.height));
      const highest = Math.min(...run.map(({ box }) => box.top));
      // A lane ends under its own steps, not the row's tallest.
      const t = layout === "columns" ? highest : top;
      const b = lowest;
      // A phase's name stands on its first lane only: a row with no name keeps no room for one.
      const head =
        layout === "columns" && named.has(first.phase) ? LANE_PAD : rowHead;
      lanes.push({
        phase: first.phase,
        first: !named.has(first.phase),
        box: {
          left: left - LANE_PAD,
          top: t - head,
          width: right - left + LANE_PAD * 2,
          height: b - t + head + LANE_PAD,
        },
      });
      named.add(first.phase);
      run = [];
    };
    for (const each of row) {
      if (run[0] !== undefined && run[0].phase !== each.phase) {
        close();
      }
      run.push(each);
    }
    close();
  }
  return lanes;
};

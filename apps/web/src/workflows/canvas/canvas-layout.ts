import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { loopRoot } from "@grasp-os/workflow-schema/format";

import { firstPathOf } from "../choice-paths.ts";
import { scopePaths, topSteps } from "../draft-document.ts";
import type { InsertAt, StepListAt } from "../draft-document.ts";
import { isNamed } from "./step-words.ts";

// Where everything on a workflow's canvas stands, worked out from core's
// diagram alone (the definition is never read here). It reads left to
// right: what starts it, a card of its own as its End is, at the far left;
// then the steps of a list in blocks, a card each, a few to a block
// (`blocksOf`): a block ends at a step that branches, and at `BLOCK_ROWS`
// cards.
//
// A step that branches holds its ways as rows on its own card, each with a
// port on the block's right edge: those it has, and the one the run takes
// when it has no steps for it (an `if` with no `else`, a loop once it is
// done), so every way on shows where it leaves. A loop's steps end in a mark
// of their own that goes on to the next item, never in what follows it. A way's steps stand in blocks to the right of it,
// the ways stacked one under the other; the steps after the branching step
// start a new block to the right of all its ways, and every way that goes
// on is joined into it. A way that stops the run (its last step raises,
// unguarded: `endsRun`) goes on to nothing. A branching step whose every way
// does, but which its own condition may skip, has one more line on, from its
// card over its ways: how the run goes on when it is skipped.
//
// Every list stands in a box of its own, so no two blocks overlap, and a
// line runs only through empty ground: one sweep from its port across the
// gap beside its block, and where it passes other ways, level through a
// lane or a row of its own to their far edge, and one sweep on. Lines that
// meet share one climb, then a short level run into the block they enter.
//
// Pure: every size is fixed here, and the canvas draws what this returns.

/** A block's width: three of them stand side by side on a laptop at full size. */
const STAGE_W = 288;
/** The header of a way's first block, over its cards: it names the way. A block on no way's name (the first of all, one that goes on after a branch) has none. */
export const STAGE_HEAD = 36;
/** Round a block's cards. */
const STAGE_PAD = 8;
/** A card: a step's name and a line under it. */
export const ROW_H = 52;
/** A card with two lines under its name. */
const TALL_ROW_H = 72;
/** What a card grows by for the pill that says it runs only if its condition holds. */
const GUARD_H = 24;
/** Between two cards of a block. */
const ROW_GAP = 8;
/** The most cards a block holds. */
const BLOCK_ROWS = 5;
/** A way's row on its branching step's card. */
const WAY_H = 40;
/** Between two outcomes, each level with the rule that leads to it. */
const OUTCOME_GAP = 8;
/** The row of a rule, a named path's or the Yes of a branch: a way's, with the rule under its name, as far from the next as their outcomes stand. */
const PATH_H = ROW_H + OUTCOME_GAP;
/** A rule's own control on its row: past the line that joins it to its step's mark, and its height, with room over and under its two lines (a path's name, its rule) as a card has round its own. */
export const PATH_IN = 44;
const PATH_CONTROL_H = 52;
/** Where a rule's words start in its control, its 1px border and its padding: where the way none of them leads to (Otherwise) starts its own, under them. */
export const PATH_WORDS = 19;
/** What a rule on two lines adds to its control and its row. */
const RULE_LINE_H = TALL_ROW_H - ROW_H;
/** What of the row its line on to its port has to itself. */
export const PATH_LEAD = 28;
/** The row that adds a path. */
const ADD_PATH_H = 44;
/** How wide an outcome's card is, beside the rule that leads to it. */
const OUTCOME_W = 240;
/** Between a choice and outcomes level with its rules: their lines run straight. */
const DIRECT_GAP = 40;
/** The row that adds a step, at the foot of a block, while the canvas edits. */
const ADD_H = 32;
/** How wide a line's sweep from one level to another is: a steep one wider, so it turns as gently. */
const SWEEP_LEAST = 64;
const SWEEP_MOST = 96;
const SWEEP_PER_CLIMB = 0.6;
/** The gap with no steps yet, with room for what adds the first. */
const FIRST_GAP_X = 248;
/** Room past a way that ends in a branch, for the `+` that adds a step after it. */
const AFTER_ROOM = 40;
/** The mark a loop's steps end in, which goes on to the next item. */
const LOOP_W = 112;
const LOOP_H = 28;
/** Between two ways, one under the other. */
const GAP_Y = 32;
/** How far before its block a lone line stands level, and lines that meet. */
const LEAD = 14;
const MEET_LEAD = 44;
/** Between a block and the one it goes on to, nothing steep between them. */
const GAP_X = SWEEP_LEAST + LEAD;
/** Between a block and a line that passes under it. */
const CLEAR = 16;
/** The least a line goes down by to pass under a block: less would look like a sag. */
const DIP = 40;
/** Between the climbs of two ways that leave the same block. */
const CLIMB_GAP = 32;
/**
 * Where a line stops short of the block's edge: its arrowhead (the
 * canvas's marker) reaches on from there to just outside the edge.
 */
export const ARROW_STOP = 8;

type Point = [number, number];

/** A box, in canvas units. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A block on the canvas: its frame, its header at its top. */
export interface PlacedStage extends Box {
  /** Its first step's. */
  id: string;
  /** The way its steps are on: the step that branches and its list. */
  way: { step: string; scope: DiagramScope } | null;
  /** The step before it in its list, if any. */
  before: DiagramTask | null;
  /** Its last step. */
  last: string | null;
  /** Its one card stands for itself, with no frame or header round it. */
  isBare: boolean;
}

/** A step's place: where in which list. */
export type { InsertAt, StepListAt } from "../draft-document.ts";

/** A step's card where it stands, its top left corner at `x`, `y`. */
export interface PlacedCard extends Box {
  task: DiagramTask;
  /** Whether it has room for two lines under its name. */
  tall: boolean;
  /** The block it stands on, by its ID. */
  stage: string;
  /** Whether it is the outcome of a named path: that it ends the run shows by where it stands. */
  isOutcome: boolean;
}

/** A rule on the row of its path, or of its Yes: what that opens it by (`ruleKey`). */
export interface PlacedRule extends PlacedCard {
  key: string;
}

/** A branching step's card with its ways on it, under its own row. */
export interface PlacedGroup extends Box {
  step: string;
}

/**
 * A way of a branching step, as a row: its port on the block's right edge.
 * `step` is the one whose card holds it: of a choice between named paths, the
 * first of the steps that make it.
 */
export interface PlacedBranch extends Box {
  id: string;
  step: string;
  /** The step whose rule leads to it, on a row for a named path or a Yes. */
  rule: DiagramTask | null;
  /** Its list; null for the way on from a loop once it is done. */
  scope: DiagramScope | null;
  port: { x: number; y: number };
  /** Where its first step goes, while it has none. */
  add: InsertAt | null;
}

/** A row that adds a step, at the foot of a block that doesn't branch: where in which list. */
export interface PlacedAdd extends Box {
  /** The step it adds after. */
  after: string;
  at: InsertAt;
}

/** Where a loop's steps end, each time: the next item. */
export interface PlacedLoop extends Box {
  /** What its lines enter, as their `to`. */
  id: string;
  /** The loop. */
  step: string;
}

/** Where the run ends, at the far right: every way that goes on joins it. */
export interface PlacedEnd extends Box {
  port: { x: number; y: number };
}

/** A line between two blocks, as an SVG path from a port to the left edge of a block. */
export interface PlacedLine {
  id: string;
  d: string;
  /** From a way with no steps: drawn quieter. */
  bypass: boolean;
  /** The block it leaves and what it enters: a block (its first step's ID), or a card of its own (`START_ID`, `END_ID`) or a loop's end (`PlacedLoop`). */
  from: string;
  to: string;
  /** The way it leaves by, as its row's ID; null from a block that doesn't branch, or past a step its own condition skips. */
  way: string | null;
}

/**
 * A place on a line where a step can go: a `+` at `x`, `y`, shown while
 * one of `lines` is pointed at, or while it has focus.
 */
export interface PlacedInsert {
  id: string;
  x: number;
  y: number;
  at: InsertAt;
  lines: string[];
}

/** The gap between two cards of a block, where a step can go between them. */
export interface PlacedGap extends Box {
  id: string;
  at: InsertAt;
}

/** What the canvas draws, in canvas units. */
export interface CanvasLayout {
  /** What starts it, at the far left, a card as the End is. */
  start: Box & { id: string };
  /** Where it ends, at the far right; none where every way stops before it (each at a Finish step, which says what it returns). */
  end: PlacedEnd | undefined;
  /** Every block of steps, in reading order. */
  stages: PlacedStage[];
  /** Every step's card, in reading order. */
  cards: PlacedCard[];
  /** The rule of each branch, on its Yes, and those of a choice between named paths, each on its path's row. */
  rules: PlacedRule[];
  groups: PlacedGroup[];
  branches: PlacedBranch[];
  adds: PlacedAdd[];
  /** The row that adds a path to each step that goes by a rule, by that step: before the way none of its paths leads to. */
  addPaths: PlacedGroup[];
  loops: PlacedLoop[];
  inserts: PlacedInsert[];
  gaps: PlacedGap[];
  lines: PlacedLine[];
  /** Where a line leaves a block. */
  ports: { id: string; x: number; y: number }[];
  /** The box everything stands in. */
  bounds: { left: number; top: number; right: number; bottom: number };
}

/** How the canvas is laid out. */
export interface LayoutOptions {
  /** Whether its blocks keep room for a row that adds a step. */
  adding?: boolean;
  /** Whether a step that goes by a rule keeps room for a row that adds a path. */
  pathing?: boolean;
  /** The steps whose cards say two lines, by ID, and the rules that take two, by what opens them (`ruleKey`). */
  tall?: ReadonlySet<string>;
}

/** Whether a step branches: it holds lists of steps. */
const branches = (task: DiagramTask): boolean => task.scopes.length > 0;

/** A list's steps, a few to a block. */
const blocksOf = (tasks: readonly DiagramTask[]): DiagramTask[][] => {
  const blocks: DiagramTask[][] = [];
  let block: DiagramTask[] = [];
  for (const [index, task] of tasks.entries()) {
    block.push(task);
    const next = tasks[index + 1];
    if (next === undefined || branches(task) || block.length === BLOCK_ROWS) {
      blocks.push(block);
      block = [];
    }
  }
  return blocks;
};

/** The list of steps `kind` of `task` is. */
const listOf = (task: DiagramTask, kind: DiagramScope["kind"]): StepListAt => ({
  step: task.pointer,
  path: scopePaths[kind],
});

/** A way of a branching step, as its card shows it. */
interface Way {
  id: string;
  /** The step whose rule leads to it, for a named path or a Yes. */
  rule: DiagramTask | null;
  scope: DiagramScope | null;
  tasks: readonly DiagramTask[];
  list: StepListAt | null;
  /** It passes the step, which its own condition skips: no row of the card shows it. */
  skips?: boolean;
}

/** The way a step may take that it need hold no list for, by its kind. */
const otherWay = (kind: string): "else" | "catch" | undefined => {
  switch (kind) {
    case "if": {
      return "else";
    }
    case "try": {
      return "catch";
    }
    default: {
      return undefined;
    }
  }
};

/** What the row of `rule` opens it by, on the card of step `holder`: the first path is that step's own. */
export const ruleKey = ({ id }: DiagramTask, holder: string): string =>
  id === holder ? firstPathOf(id) : id;

/** The list `kind` of `task`, if it holds one. */
const scopeOf = (
  task: DiagramTask,
  kind: DiagramScope["kind"]
): DiagramScope | undefined => task.scopes.find((scope) => scope.kind === kind);

/**
 * The steps that make one choice between named paths, from its first,
 * `task`: each next one stands alone in the `else` of the one before it, and
 * nothing but that decides whether it runs. Only `task` for any other step,
 * and none that holds more in its `else`, so nothing goes undrawn.
 */
export const choiceOf = (task: DiagramTask): DiagramTask[] => {
  const [next, ...more] = scopeOf(task, "else")?.tasks ?? [];
  return next !== undefined &&
    more.length === 0 &&
    isNamed(task) &&
    isNamed(next) &&
    !next.guarded
    ? [task, ...choiceOf(next)]
    : [task];
};

/** The ways on from `task` itself. */
const ownWaysOf = (task: DiagramTask): Way[] => {
  const other = otherWay(task.kind);
  const scopes: (DiagramScope | null)[] = [...task.scopes];
  if (loopRoot(task.kind) !== undefined) {
    scopes.push(null);
  } else if (
    other !== undefined &&
    !task.scopes.some(({ kind }) => kind === other)
  ) {
    scopes.push({ kind: other, name: null, guarded: false, tasks: [] });
  }
  return scopes.map((scope, index) => ({
    id: `${task.id}/${String(index)}`,
    rule: scope?.kind === "then" ? task : null,
    scope,
    tasks: scope?.tasks ?? [],
    list: scope === null ? null : listOf(task, scope.kind),
  }));
};

/**
 * The ways on from a branching step: its lists, and the way the run takes
 * past it that none of them is: an `if` with no `else` when its condition
 * fails, a `try` with no steps for when it fails once its catch takes the
 * failure, a loop once it is done with every item. Those of a choice between
 * named paths are each path in turn, then the last one's `else`.
 */
const waysOf = (task: DiagramTask): Way[] => {
  const choice = choiceOf(task);
  return choice.flatMap((each, index) =>
    ownWaysOf(each).filter(
      // The `else` of all but the last holds the next.
      ({ scope }) => scope?.kind !== "else" || index === choice.length - 1
    )
  );
};

/** Whether `task` branches and every way of it ends the run. */
const endsEveryWay = (task: DiagramTask): boolean =>
  branches(task) &&
  waysOf(task).every(
    ({ scope, tasks }) =>
      // oxlint-disable-next-line no-use-before-define -- steps nest in ways
      scope?.kind !== "each" && tasks.some(endsRun)
  );

/**
 * Whether a step ends the run where it stands: it raises or finishes it, or branches and
 * every way of it ends the run, and nothing decides at run time whether it
 * runs (one with its own `if`, false, is skipped, and the run goes on after
 * it). Whatever follows it in its list never runs.
 */
export const endsRun = (task: DiagramTask): boolean =>
  !task.guarded &&
  (task.kind === "raise" || task.kind === "end" || endsEveryWay(task));

/** The way past `task`, for a step its own condition may skip and none of whose ways goes on. */
const skipOf = (task: DiagramTask): Way[] =>
  task.guarded && endsEveryWay(task)
    ? [
        {
          id: `${task.id}/skip`,
          rule: null,
          scope: null,
          tasks: [],
          list: null,
          skips: true,
        },
      ]
    : [];

/** How tall a step's card stands, without its ways. */
const rowHeight = (task: DiagramTask, tall: boolean): number =>
  (tall ? TALL_ROW_H : ROW_H) + (task.guarded ? GUARD_H : 0);

/** Whether `tasks`, on a way of `holder`, are one step that ends the run: the outcome of a named path, whose row names it already. */
export const isOutcome = (
  holder: DiagramTask,
  tasks: readonly DiagramTask[]
): boolean => {
  const [only, ...more] = tasks;
  return (
    isNamed(holder) &&
    only !== undefined &&
    more.length === 0 &&
    !branches(only) &&
    endsRun(only)
  );
};

/** Whether each of `ways` of `task` leads to an outcome: those stand level with the rows, so every line runs straight. */
const isDirect = (task: DiagramTask, ways: readonly Way[]): boolean =>
  ways.every(({ tasks }) => isOutcome(task, tasks));

/** A way out still to be joined into the block it goes on to. */
interface Exit {
  /** The port it leaves by. */
  port: Point;
  /** Where it stands level after its first sweep, in a lane past other ways. */
  lane?: Point;
  /** How far beside the middle of its first sweep it climbs, clear of the other ways of its block. */
  shift?: number;
  /** The block it leaves, and the way it leaves by. */
  from: string;
  way: string | null;
  /** From a way with no steps. */
  bypass?: boolean;
  /** Where a step can go on its own level part, before it meets others. */
  own: { x: number; at: InsertAt }[];
}

const say = ([x, y]: Point) => `${String(x)} ${String(y)}`;

/** The sweep from `from` to `to`, climbing `beside` the middle: half way along it, and how round its turns are; steep once two quarter turns fit in its height. */
const sweepOf = (
  from: Point,
  to: Point,
  beside: number
): { middle: Point; round: number; isSteep: boolean } => {
  const across = to[0] - from[0];
  const climb = Math.abs(to[1] - from[1]);
  const middle: Point = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  const round = across / 2 - Math.abs(beside);
  return climb >= round * 2
    ? { middle: [middle[0] + beside, middle[1]], round, isSteep: true }
    : {
        middle,
        round: (across ** 2 + climb ** 2) / (climb * 4),
        isSteep: false,
      };
};

/**
 * On from `from` to `to`: straight where they stand level, else round two
 * circles of one size, each running on into what it meets. A steep one takes
 * two quarter turns with a straight climb between them, so lines to the same
 * place from one side share that climb; one less high than wide goes from
 * the one circle on to the other half way.
 */
const sweepTo = (from: Point, to: Point, beside = 0): string => {
  if (from[1] === to[1]) {
    return ` L ${say(to)}`;
  }
  const isUp = to[1] < from[1];
  const { middle, round, isSteep } = sweepOf(from, to, beside);
  const turn = (isFirst: boolean, end: Point) =>
    ` A ${say([round, round])} 0 0 ${isUp === isFirst ? "0" : "1"} ${say(end)}`;
  if (!isSteep) {
    return `${turn(true, middle)}${turn(false, to)}`;
  }
  const [x] = middle;
  const way = isUp ? -round : round;
  return [
    ` L ${say([x - round, from[1]])}`,
    turn(true, [x, from[1] + way]),
    ` L ${say([x, to[1] - way])}`,
    turn(false, [x + round, to[1]]),
    ` L ${say(to)}`,
  ].join("");
};

/**
 * Where a line on from `from` is level with `to`, which others enter too: a
 * low one before they are, so it doesn't run close along them on the way.
 */
const levelBefore = (from: Point, to: Point): Point => {
  const early = ((to[0] - from[0]) * 2) / 3;
  return Math.abs(to[1] - from[1]) < early ? [from[0] + early, to[1]] : to;
};

/** How wide the sweeps are of lines that climb by `climbs`, across one gap. */
const sweepFor = (climbs: readonly number[]): number =>
  Math.round(
    Math.min(
      Math.max(
        SWEEP_LEAST,
        ...climbs.map((climb) => Math.abs(climb) * SWEEP_PER_CLIMB)
      ),
      SWEEP_MOST
    )
  );

/** The room a block at `entry` keeps for the lines that enter it from `levels`. */
const gapFor = (levels: readonly number[], entry: number): number =>
  sweepFor(levels.map((level) => level - entry)) +
  (levels.length > 1 ? MEET_LEAD : LEAD);

/**
 * How the ways of a block fan out, by how far each goes down (up below 0):
 * how wide, and how far beside the middle each climbs. Those that climb
 * steeply the same way stand apart, a lower one outside on the way up and
 * inside on the way down, so none crosses another; each still turns widely.
 */
const fanOf = (
  climbs: readonly number[]
): { across: number; besides: number[] } => {
  const besides = climbs.map(() => 0);
  let most = 0;
  for (const way of [-1, 1]) {
    const steep = [...climbs.entries()].filter(
      ([, climb]) => climb * way >= SWEEP_LEAST
    );
    const reach = ((steep.length - 1) / 2) * CLIMB_GAP;
    most = Math.max(most, reach);
    for (const [at, [index]] of steep.entries()) {
      besides[index] = (reach - at * CLIMB_GAP) * way;
    }
  }
  return {
    across: Math.max(sweepFor(climbs), SWEEP_LEAST + most * 2),
    besides,
  };
};

/** Where each of `exits` stands level, before it goes on. */
const levelsOf = (exits: readonly Exit[]): number[] =>
  exits.map(({ port, lane }) => (lane ?? port)[1]);

/** The IDs of what starts it and of the End, as the canvas selects them: no step's, which holds only letters and digits. */
export const START_ID = "__start__";
export const END_ID = "__end__";
/** The card of what starts it, and the End's: as wide as the longest way a workflow starts takes, in any language. */
const EDGE_W = 256;
const EDGE_H = ROW_H;
/** The strip between two cards that takes a step between them. */
const GAP_H = 12;

/**
 * Where the line into a block of steps from `first` enters it, down from
 * its place: the first block of a way (`headed`) by its header, which
 * names the way; any other level with the middle of its first card, a
 * branching one's own row, not its ways'. Cards stand under a header's room
 * either way, so a block's ways stand level with them, header or none: a
 * block with none has only the room round its cards over them.
 */
const entryOf = (
  first: DiagramTask,
  headed: boolean,
  tall: ReadonlySet<string> | undefined
): number =>
  headed
    ? STAGE_HEAD / 2
    : STAGE_HEAD + rowHeight(first, tall?.has(first.id) === true) / 2;

/** What starts it: level with the card of the `first` step beside it. */
const startOf = (
  first: DiagramTask | undefined,
  tall: ReadonlySet<string> | undefined
): CanvasLayout["start"] => {
  const size = { id: START_ID, width: EDGE_W, height: EDGE_H };
  const middle = first === undefined ? EDGE_H / 2 : entryOf(first, false, tall);
  return { ...size, x: 0, y: middle - EDGE_H / 2 };
};

/** The End: past everything (`edge`) with its middle at `level`. */
const endOf = ({
  blank,
  adding,
  edge,
  level,
  gap,
}: {
  blank: boolean;
  adding: boolean;
  edge: number;
  level: number;
  /** The room for the lines that enter it. */
  gap: number;
}): PlacedEnd => {
  const size = { width: EDGE_W, height: EDGE_H };
  const x = edge + (blank && adding ? FIRST_GAP_X : gap);
  return { ...size, x, y: level - EDGE_H / 2, port: { x, y: level } };
};

/**
 * `diagram` laid out, left to right, what starts it at the top left, with
 * room for its ways to fan out to `levels`: it sets there the level each way
 * enters at, by its ID, which how wide anything is doesn't change.
 */
const laidOut = (
  diagram: WorkflowDiagram,
  { adding = false, pathing = false, tall }: LayoutOptions,
  levels: Map<string, number>
): CanvasLayout => {
  const [first] = diagram.tasks;
  const start = startOf(first, tall);
  const startLevel = start.y + EDGE_H / 2;
  const stages: PlacedStage[] = [];
  const cards: PlacedCard[] = [];
  const rules: PlacedRule[] = [];
  const groups: PlacedGroup[] = [];
  const branchRows: PlacedBranch[] = [];
  const adds: PlacedAdd[] = [];
  const addPaths: PlacedGroup[] = [];
  const loops: PlacedLoop[] = [];
  const inserts: PlacedInsert[] = [];
  const gaps: PlacedGap[] = [];
  const lines: PlacedLine[] = [];
  const ports: CanvasLayout["ports"] = [];

  /**
   * Every way in `exits` joined into the left edge of the block `to` at
   * `entry`: level to `edge` (the far edge of the ways it leaves), then
   * one sweep across the gap. A step added where they enter goes `at`.
   */
  const join = (
    exits: readonly Exit[],
    entry: Point,
    edge: number,
    { at, to }: { at: InsertAt; to: string }
  ) => {
    const meets = exits.length > 1;
    const meet: Point = [entry[0] - (meets ? MEET_LEAD : LEAD), entry[1]];
    // A steep one among them: a low one keeps clear of its climb.
    const isSteep =
      meets &&
      levelsOf(exits).some((level) => level - meet[1] >= meet[0] - edge);
    const joined: string[] = [];
    let turn: Point = entry;
    let shifted = 0;
    for (const {
      port,
      lane,
      shift = 0,
      from,
      way,
      bypass = false,
      own,
    } of exits) {
      const id = `${say(port)}>${to}`;
      const level = lane ?? port;
      turn = [Math.max(edge, level[0]), level[1]];
      shifted = lane === undefined ? shift : 0;
      lines.push({
        id,
        d: [
          `M ${say(port)}`,
          lane === undefined ? "" : sweepTo(port, lane, shift),
          turn[0] === level[0] ? "" : ` L ${say(turn)}`,
          sweepTo(turn, isSteep ? levelBefore(turn, meet) : meet, shifted),
          ` L ${say([entry[0] - ARROW_STOP, entry[1]])}`,
        ].join(""),
        bypass,
        from,
        to,
        way,
      });
      ports.push({ id, x: port[0], y: port[1] });
      joined.push(id);
      for (const { x, at: place } of own) {
        inserts.push({
          id: `${id}#${String(x)}`,
          x,
          y: level[1],
          at: place,
          lines: [id],
        });
      }
    }
    if (joined.length > 0) {
      // On the run they share, else half way along the one sweep.
      const [x, y] = meets
        ? [(meet[0] + entry[0] - ARROW_STOP) / 2 - 2, entry[1]]
        : sweepOf(turn, meet, shifted).middle;
      inserts.push({ id: `>${to}`, x, y, at, lines: joined });
    }
  };

  /** `task`'s ways as rows on its card from `top` down, in the block `stage` at `x`: their ports, and the card's foot. */
  const placeWays = (
    task: DiagramTask,
    ways: readonly Way[],
    x: number,
    top: number,
    { id: stage, pad }: { id: string; pad: number }
  ): { ports: Point[]; bottom: number } => {
    const rowX = x + pad;
    const isChoice = isNamed(task);
    let next = top;
    const addPath = () => {
      addPaths.push({
        step: task.id,
        x: rowX + PATH_IN,
        y: next,
        width: STAGE_W - pad * 2 - PATH_IN,
        height: ADD_PATH_H,
      });
      next += ADD_PATH_H;
    };
    const isAdding = pathing && task.kind === "if";
    const wayPorts = ways.map(({ id, rule, scope, list, tasks }): Point => {
      const isRule = rule !== null;
      if (isAdding && !isRule) {
        addPath();
      }
      const isTall = isRule && tall?.has(ruleKey(rule, task.id)) === true;
      const more = isTall ? RULE_LINE_H : 0;
      // The way no rule leads to stands as any other, but level with its
      // outcome where a choice adds no path over it.
      const height = isRule || (isChoice && !isAdding) ? PATH_H + more : WAY_H;
      const y = next;
      next += height;
      const port: Point = [x + STAGE_W, y + height / 2];
      branchRows.push({
        id,
        step: task.id,
        rule,
        scope,
        x: rowX,
        y,
        // Its line runs on to the port on the block's edge.
        width: x + STAGE_W - rowX,
        height,
        port: { x: port[0], y: port[1] },
        add: list === null || tasks.length > 0 ? null : { ...list, index: 0 },
      });
      if (isRule) {
        rules.push({
          key: ruleKey(rule, task.id),
          task: rule,
          x: rowX + PATH_IN,
          y: y + (height - PATH_CONTROL_H - more) / 2,
          width: port[0] - PATH_LEAD - rowX - PATH_IN,
          height: PATH_CONTROL_H + more,
          tall: isTall,
          stage,
          isOutcome: false,
        });
      }
      return port;
    });
    return { ports: wayPorts, bottom: next + STAGE_PAD };
  };

  /**
   * One block of `tasks` (from `from` in list `owner`, the last perhaps
   * one that branches) with its top left corner at `x`, `y`: its foot,
   * where it goes on from, and its last step's ways with their ports.
   */
  const stageOf = (
    tasks: readonly [DiagramTask, ...DiagramTask[]],
    x: number,
    y: number,
    owner: StepListAt,
    from: number,
    {
      way,
      before,
      isBare,
      past,
    }: Pick<PlacedStage, "way" | "before" | "isBare"> & {
      /** Whether a step before it in its list ends the run. */
      past: boolean;
    }
  ): {
    bottom: number;
    right: number;
    tail: Point;
    ways: { way: Way; port: Point }[];
  } => {
    const [{ id }] = tasks;
    const last = tasks.at(-1) ?? tasks[0];
    const pad = isBare ? 0 : STAGE_PAD;
    const width = isBare ? OUTCOME_W : STAGE_W;
    const right = x + width;
    const rowX = x + pad;
    const rowW = width - pad * 2;
    let cursor = y + (isBare ? 0 : STAGE_HEAD);
    // No header where no way is named: its frame starts the room round its
    // cards over the first.
    const frameTop =
      isBare || (way !== null && before === null)
        ? y
        : y + STAGE_HEAD - STAGE_PAD;
    let tail: Point = [right, cursor];
    // Nothing is added past one that ends the run: it would never run.
    const end = tasks.findIndex(endsRun);
    const isPast = (index: number) => past || (end !== -1 && index > end);
    for (const [index, task] of tasks.entries()) {
      if (index > 0) {
        if (adding && !isPast(index)) {
          gaps.push({
            id: `${task.id}:gap`,
            at: { ...owner, index: from + index },
            x: rowX,
            y: cursor + (ROW_GAP - GAP_H) / 2,
            width: rowW,
            height: GAP_H,
          });
        }
        cursor += ROW_GAP;
      }
      const isTall = tall?.has(task.id) === true;
      const height = rowHeight(task, isTall);
      cards.push({
        task,
        x: rowX,
        y: cursor,
        width: rowW,
        height,
        tall: isTall,
        stage: id,
        isOutcome: isBare,
      });
      tail = [right, cursor + height / 2];
      cursor += height;
    }
    let ways: { way: Way; port: Point }[] = [];
    if (branches(last)) {
      const top = cursor - rowHeight(last, tall?.has(last.id) === true);
      const all = waysOf(last);
      const placed = placeWays(last, all, x, cursor, { id, pad });
      ways = placed.ports.flatMap((port, index) => {
        const each = all[index];
        return each === undefined ? [] : [{ way: each, port }];
      });
      cursor = placed.bottom;
      groups.push({
        step: last.id,
        x: rowX,
        y: top,
        width: rowW,
        height: cursor - top,
      });
    } else if (adding && !isPast(tasks.length)) {
      cursor += ROW_GAP / 2;
      adds.push({
        after: last.id,
        at: { ...owner, index: from + tasks.length },
        x: rowX,
        y: cursor,
        width: rowW,
        height: ADD_H,
      });
      cursor += ADD_H;
    }
    const bottom = cursor + pad;
    stages.push({
      id,
      way,
      before,
      x,
      y: frameTop,
      width,
      height: bottom - frameTop,
      last: last.id,
      isBare,
    });
    return { bottom, right, tail, ways };
  };

  /**
   * The ways of the block `from`, whose right edge is `edge`, stacked from
   * `y` down: those that go on, and how far they reach right and down.
   */
  const stack = (
    last: DiagramTask,
    ways: readonly { way: Way; port: Point }[],
    edge: number,
    y: number,
    from: string
  ): { exits: Exit[]; right: number; bottom: number } => {
    /** Whether it goes on by a way with no steps: not back to a loop's next item. */
    const goesOn = ({ scope }: Way) => scope?.kind !== "each";
    if (ways.every(({ way }) => way.tasks.length === 0)) {
      // Nothing to pass: each straight on from its port.
      return {
        exits: ways
          .filter(({ way }) => goesOn(way))
          .map(({ way, port }) => ({
            port,
            from,
            way: way.id,
            bypass: true,
            own: [],
          })),
        right: edge,
        bottom: y,
      };
    }
    const exits: Exit[] = [];
    const fan = fanOf(
      ways.map(({ way, port }) => (levels.get(way.id) ?? port[1]) - port[1])
    );
    const { besides } = fan;
    const isLevel = isDirect(
      last,
      ways.flatMap(({ way }) => (way.skips === true ? [] : way))
    );
    const across = isLevel ? DIRECT_GAP - LEAD : fan.across;
    const x = edge + across + LEAD;
    let right = x;
    let top = y;
    for (const [index, { way, port }] of ways.entries()) {
      const { id, scope, list: owner, tasks } = way;
      const middle = isOutcome(last, tasks) ? ROW_H / 2 : undefined;
      if (isLevel && middle !== undefined) {
        top = port[1] - middle;
      }
      const shift = besides[index];
      if (scope === null || owner === null || tasks.length === 0) {
        if (!goesOn(way)) {
          continue;
        }
        // Through a lane of its own, level with a block's header there; the
        // last under the others, straight on from its port if that is. Past
        // outcomes level with their rows, one over them is straight on too.
        let level = isLevel ? port[1] : top + STAGE_HEAD / 2;
        if (index > 0 && index === ways.length - 1) {
          const least = top - GAP_Y + CLEAR;
          level = port[1] >= least ? port[1] : Math.max(least, port[1] + DIP);
        }
        levels.set(id, level);
        exits.push({
          port,
          // Level as soon as those beside it are.
          lane: [x - LEAD, level],
          shift,
          from,
          way: way.skips === true ? null : id,
          bypass: true,
          own: [],
        });
        top = level + STAGE_HEAD / 2 + GAP_Y;
        continue;
      }
      levels.set(id, top + (middle ?? STAGE_HEAD / 2));
      // oxlint-disable-next-line no-use-before-define -- lists nest in ways
      const laid = list(
        tasks,
        x,
        top,
        [{ port, shift, from, way: id, own: [] }],
        owner,
        { way: { step: last.id, scope }, middle }
      );
      if (scope.kind === "each" && laid.exits.length > 0) {
        // Back to the next item: on to a mark that says so.
        const loop: PlacedLoop = {
          id: `${last.id}/next`,
          step: last.id,
          x: laid.right + gapFor(levelsOf(laid.exits), top + STAGE_HEAD / 2),
          y: top + (STAGE_HEAD - LOOP_H) / 2,
          width: LOOP_W,
          height: LOOP_H,
        };
        loops.push(loop);
        join(laid.exits, [loop.x, top + STAGE_HEAD / 2], laid.right, {
          at: { ...owner, index: tasks.length },
          to: loop.id,
        });
        right = Math.max(right, loop.x + LOOP_W);
      } else {
        exits.push(...laid.exits);
      }
      right = Math.max(right, laid.right);
      top = laid.bottom + GAP_Y;
    }
    return { exits, right, bottom: top - GAP_Y };
  };

  /**
   * List `owner` of steps from its top left corner at `x`, `y`, joined
   * from `into`: the ways out of its end still to be joined, and how far
   * it reaches right and down.
   */
  const list = (
    tasks: readonly DiagramTask[],
    x: number,
    y: number,
    into: readonly Exit[],
    owner: StepListAt,
    {
      way,
      middle,
    }: Pick<PlacedStage, "way"> & {
      /** How far down its one card, with no block round it, a line enters; none for a list in blocks. */
      middle: number | undefined;
    }
  ): { exits: Exit[]; right: number; bottom: number } => {
    let left = x;
    // Each line in leaves from its own port.
    let edge = 0;
    let exits = [...into];
    let bottom = y;
    let index = 0;
    // Once a step ends the run, nothing in the list goes on from there: what
    // follows stays drawn, to put right, with no line to it or from it.
    let past = false;
    const blocks = blocksOf(tasks);
    /** Where the line into the block from `index` in the list enters it, `head` its first step. */
    const enters = (head: DiagramTask, at: number): number =>
      middle ?? entryOf(head, way !== null && at === 0, tall);
    for (const [order, block] of blocks.entries()) {
      const [head, ...rest] = block;
      if (head === undefined) {
        continue;
      }
      // A way's first block is entered by its header, which says whose way
      // it is on; any other by the middle of its first card.
      join(exits, [left, y + enters(head, index)], edge, {
        at: { ...owner, index },
        to: head.id,
      });
      const placed = stageOf([head, ...rest], left, y, owner, index, {
        way,
        before: tasks[index - 1] ?? null,
        isBare: middle !== undefined,
        past,
      });
      past ||= block.some(endsRun);
      index += block.length;
      bottom = Math.max(bottom, placed.bottom);
      edge = placed.right;
      const last = rest.at(-1) ?? head;
      if (branches(last)) {
        // Over its ways, as its card's own port is over theirs.
        const skip = past
          ? []
          : skipOf(last).map((each) => ({ way: each, port: placed.tail }));
        const laid = stack(last, [...skip, ...placed.ways], edge, y, head.id);
        exits = past ? [] : laid.exits;
        edge = Math.max(edge, laid.right);
        bottom = Math.max(bottom, laid.bottom);
        if (
          way !== null &&
          way.scope.kind !== "each" &&
          index === tasks.length &&
          exits.length > 0
        ) {
          // The way goes on from a branch: a step after it goes here.
          for (const exit of exits) {
            exit.own.push({
              x: edge + AFTER_ROOM / 2,
              at: { ...owner, index },
            });
          }
          edge += AFTER_ROOM;
        }
      } else {
        exits = past
          ? []
          : [{ port: placed.tail, from: head.id, way: null, own: [] }];
      }
      const next = blocks[order + 1]?.[0];
      if (next !== undefined) {
        left = edge + gapFor(levelsOf(exits), y + enters(next, index));
      }
    }
    return { exits, right: edge, bottom };
  };

  const blank = first === undefined;
  const laid = list(
    diagram.tasks,
    EDGE_W + GAP_X,
    0,
    [{ port: [EDGE_W, startLevel], from: START_ID, way: null, own: [] }],
    topSteps,
    { way: null, middle: undefined }
  );
  const edge = Math.max(EDGE_W, laid.right);
  // Level with the first way into it, which goes straight on: the others join
  // that from under it. A block's header where every way stops before it.
  const entering = levelsOf(laid.exits);
  const level = entering.length === 0 ? STAGE_HEAD / 2 : Math.min(...entering);
  // None where every way stops before it.
  const end =
    !blank && laid.exits.length === 0
      ? undefined
      : endOf({
          blank,
          adding,
          edge,
          level,
          gap: gapFor(entering, level),
        });
  const ends = [end].filter((each) => each !== undefined);
  if (end !== undefined) {
    join(laid.exits, [end.port.x, end.port.y], edge, {
      at: { ...topSteps, index: diagram.tasks.length },
      to: END_ID,
    });
  }
  return {
    start,
    end,
    stages,
    cards,
    rules,
    groups,
    branches: branchRows,
    adds,
    addPaths,
    loops,
    inserts,
    gaps,
    lines,
    ports,
    bounds: {
      left: 0,
      top: Math.min(0, ...ends.map(({ y }) => y)),
      right: Math.max(
        STAGE_W,
        laid.right,
        ...ends.map(({ x, width }) => x + width)
      ),
      bottom: Math.max(
        start.y + EDGE_H,
        laid.bottom,
        ...ends.map(({ y, height }) => y + height)
      ),
    },
  };
};

/** `diagram` laid out: once for how far its ways climb, then with room for that. */
export const layoutOf = (
  diagram: WorkflowDiagram,
  options: LayoutOptions = {}
): CanvasLayout => {
  const levels = new Map<string, number>();
  laidOut(diagram, options, levels);
  return laidOut(diagram, options, levels);
};

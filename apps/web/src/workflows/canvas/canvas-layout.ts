import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";

import { scopePaths, stepListPaths, topSteps } from "../workflow-edit.ts";
import type { InsertAt, StepListAt } from "../workflow-edit.ts";

// Where everything on a workflow's canvas stands, worked out from core's
// diagram alone (the definition is never read here). It reads left to
// right, in stages: what starts it on a stage of its own at the far left;
// then each run of steps in a list stacked in one stage, down to the first
// step that branches (an `if`, a loop, a `try`), whose ways close that
// stage as rows of their own, each with a port on the stage's right edge.
// A way's steps stand in stages to the right of it, the ways stacked one
// under the other; the steps after the branching step start a new stage to
// the right of all its ways, and every way that goes on is joined into it.
// A way with no steps keeps a thin band of its own in the stack, so its
// line runs on through empty ground. A way that stops the run (its last
// step raises, unguarded: `endsRun`) goes on to nothing.
//
// Every list stands in a box of its own: its ways' boxes stacked under one
// another, what follows them to the right of all of them. So no two stages
// overlap, and a line runs only through empty ground: out of a port to the
// right, across the gap beside its stage, and from the far edge of the
// ways it leaves into the left edge of the stage it goes on to.
//
// Pure: every size is fixed here, and the canvas draws what this returns.

/** A stage's width. */
export const STAGE_W = 304;
/** A stage's header, over its panel. */
export const STAGE_HEAD = 36;
/** The stage's frame round its panel, at its sides and foot. */
export const STAGE_INSET = 6;
/** Inside the panel, round its rows. */
export const PANEL_PAD = 8;
/** A step's row. */
export const ROW_H = 52;
/** An Ask AI step's row: its summary under it. */
export const AI_ROW_H = 100;
/** What a row grows by for the pill that says it runs only if its condition holds. */
export const GUARD_H = 24;
const ROW_GAP = 4;
/** The "Branches" caption over a branching step's ways. */
export const BRANCHES_HEAD = 32;
/** A way's row in the branches block. */
export const BRANCH_H = 36;
const BRANCH_GAP = 4;
/** The row that adds a step, at the foot of a stage, while the canvas edits. */
export const ADD_H = 36;
/** The trigger's panel, with its description and pills, or with its name alone. */
const START_PANEL_H = { detailed: 132, plain: 64 } as const;
/** Where the line leaves the trigger: level with its name. */
const START_PORT_Y = STAGE_HEAD + 12 + 18;
/** Between a stage and what it goes on to. */
const GAP_X = 96;
/** Between two ways, one under the other. */
const GAP_Y = 40;
/** The band a way with no steps keeps in the stack. */
const EMPTY_BAND = 16;

type Point = [number, number];

/** A box, in canvas units. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A stage on the canvas: its frame, and the panel its rows stand on. */
export interface PlacedStage extends Box {
  /** The trigger's ID ("start"), else its first step's. */
  id: string;
  kind: "start" | "steps";
  /** The way it is the first stage of, when it is: the step and its list. */
  way: { step: string; scope: DiagramScope } | null;
  panel: Box;
  /** Its last step, where a row that adds a step goes after. */
  last: string | null;
}

/** A step's place: where in which list. */
export type { InsertAt, StepListAt } from "../workflow-edit.ts";

/** A step's row where it stands, its top left corner at `x`, `y`. */
export interface PlacedCard extends Box {
  task: DiagramTask;
  /** An Ask AI step stands out from the rest. */
  look: "step" | "ai";
  /** The stage it stands on, by its ID. */
  stage: string;
  /** Where it stands: its list and index. */
  at: InsertAt;
}

/** The "Branches" caption over a branching step's ways. */
export interface PlacedHeading extends Box {
  step: string;
  /** What branches: its ways' kind, which the caption names. */
  kind: string;
}

/** A way of a branching step, as a row: its port on the stage's right edge. */
export interface PlacedBranch extends Box {
  id: string;
  step: string;
  scope: DiagramScope;
  /** Its place among the step's lists. */
  index: number;
  /** Its last row among them, where the rail stops. */
  last: boolean;
  /** Whether it has no steps. */
  empty: boolean;
  port: { x: number; y: number };
  /** Its list of steps. */
  list: StepListAt;
}

/** A row that adds a step, at the foot of a stage that doesn't branch: where in which list. */
export interface PlacedAdd extends Box {
  id: string;
  at: InsertAt;
}

/** A row that adds a way to a branching step: the list it may hold but doesn't yet. */
export interface PlacedAddBranch extends Box {
  step: string;
  at: InsertAt;
}

/** The foot of a stage whose last step stops the run, saying so. */
export interface PlacedStop extends Box {
  step: string;
  /** The error it raises, as its source says it. */
  code: string | null;
}

/** Where the run ends, at the far right: every way that goes on joins it. */
export interface PlacedEnd extends Box {
  port: { x: number; y: number };
}

/** A line between two stages, as an SVG path from a port to the left edge of a stage. */
export interface PlacedLine {
  id: string;
  d: string;
  /** A way with no steps, run on past them: drawn quieter. */
  bypass: boolean;
  /** What it joins: the stages it leaves and enters (`start`, a first step's ID, `end`) and the way it leaves by. */
  keys: string[];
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

/** The gap between two rows of a stage, where a step can go between them. */
export interface PlacedGap extends Box {
  id: string;
  at: InsertAt;
  stage: string;
}

/** What the canvas draws, in canvas units. */
export interface CanvasLayout {
  /** What starts it, on its own stage at the far left. */
  start: PlacedStage;
  /** Where it ends, at the far right. */
  end: PlacedEnd;
  /** Every stage of steps, in reading order. */
  stages: PlacedStage[];
  /** Every step's row, in reading order. */
  cards: PlacedCard[];
  headings: PlacedHeading[];
  branches: PlacedBranch[];
  stops: PlacedStop[];
  adds: PlacedAdd[];
  addBranches: PlacedAddBranch[];
  inserts: PlacedInsert[];
  gaps: PlacedGap[];
  lines: PlacedLine[];
  /** Where a line leaves (`out`) or enters (`in`) a stage. */
  ports: { id: string; x: number; y: number; side: "out" | "in" }[];
  /** The box everything stands in. */
  bounds: { left: number; top: number; right: number; bottom: number };
}

/** How the canvas is laid out. */
export interface LayoutOptions {
  /** Whether its stages keep room for a row that adds a step. */
  adding?: boolean;
  /** Whether the trigger's stage says what starts it in full, or names it alone. */
  start?: keyof typeof START_PANEL_H;
}

/**
 * Whether a step ends the run where it stands: it raises, and nothing
 * decides at run time whether it runs (a raise with its own `if`, false,
 * is skipped, and the run goes on after it). Core draws every step's way
 * on as the next in its list, so a raise is the one step that ends it.
 */
export const endsRun = (task: DiagramTask): boolean =>
  task.kind === "raise" && !task.guarded;

/** Whether a list stops the run at its end: its last step ends it. */
const stops = (tasks: readonly DiagramTask[]): boolean => {
  const last = tasks.at(-1);
  return last !== undefined && endsRun(last);
};

/**
 * Whether the run goes on past a branching step by no way of its own: an
 * `if` with no `else` when its condition fails, a `try` with no steps for
 * when it fails once its catch takes the failure, a loop whose steps
 * always stop the run when it has no items.
 */
const goesOnPast = (task: DiagramTask): boolean => {
  const has = (kind: string) =>
    task.scopes.some((scope) => scope.kind === kind);
  switch (task.kind) {
    case "if": {
      return !has("else");
    }
    case "try": {
      return !has("catch");
    }
    case "forEach": {
      return task.scopes.every((scope) => stops(scope.tasks));
    }
    default: {
      return false;
    }
  }
};

/** Whether a step branches: it holds lists of steps. */
const branches = (task: DiagramTask): boolean => task.scopes.length > 0;

/** How tall a step's row stands. */
export const rowHeight = (task: DiagramTask): number =>
  (task.kind === "generate" ? AI_ROW_H : ROW_H) + (task.guarded ? GUARD_H : 0);

/**
 * A way out still to be joined: the points its line runs through so far,
 * from its port; where a step added on it goes; what it leaves.
 */
interface Exit {
  points: Point[];
  /** Where a step added on its own part goes: the end of the list it leaves. */
  at: InsertAt;
  /** The stage it leaves, and the way it leaves by. */
  keys: string[];
  /** A way with no steps, run on past them. */
  bypass?: boolean;
}

const say = ([x, y]: Point) => `${String(x)} ${String(y)}`;

/**
 * The path through `points`: straight where two stand level, else a
 * curve that leaves the one and enters the other level, half way across.
 */
const pathOf = (points: readonly Point[]): string => {
  const [first, ...rest] = points;
  if (first === undefined) {
    return "";
  }
  let d = `M ${say(first)}`;
  let from = first;
  for (const to of rest) {
    if (to[1] === from[1]) {
      d += ` L ${say(to)}`;
    } else {
      const middle = from[0] + (to[0] - from[0]) / 2;
      d += ` C ${say([middle, from[1]])}, ${say([middle, to[1]])}, ${say(to)}`;
    }
    from = to;
  }
  return d;
};

/** Where the path through `points` (`pathOf`) stands at `x`. */
/** Where a cubic curve through `a` to `e` with handles `b`, `c` stands at `t`. */
const along = (t: number, a: number, b: number, c: number, e: number) =>
  (1 - t) ** 3 * a +
  3 * (1 - t) ** 2 * t * b +
  3 * (1 - t) * t ** 2 * c +
  t ** 3 * e;

const pointOn = (points: readonly Point[], x: number): Point => {
  for (const [index, to] of points.entries()) {
    const from = points[index - 1];
    if (from === undefined || x > to[0]) {
      continue;
    }
    if (x <= from[0] || to[1] === from[1]) {
      return [x, from[1]];
    }
    // The curve's handles stand half way across: its x only grows, so
    // halving finds the point.
    const middle = from[0] + (to[0] - from[0]) / 2;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const t = (low + high) / 2;
      if (along(t, from[0], middle, middle, to[0]) < x) {
        low = t;
      } else {
        high = t;
      }
    }
    const t = (low + high) / 2;
    return [x, Math.round(along(t, from[1], from[1], to[1], to[1]) * 10) / 10];
  }
  const last = points.at(-1) ?? [x, 0];
  return [x, last[1]];
};

/** Whether two places are one. */
const same = (one: InsertAt, other: InsertAt): boolean =>
  one.step === other.step &&
  one.path === other.path &&
  one.index === other.index;

/** The list of steps `scope` of `task` is. */
const listOf = (task: DiagramTask, scope: DiagramScope): StepListAt => ({
  step: task.pointer,
  path: scopePaths[scope.kind],
});

/** The ID of the End, as the canvas selects it. */
export const END_ID = "__end__";
/** The End's capsule. */
export const END_W = 216;
export const END_H = 48;
/** The foot of a stage that stops the run. */
export const STOP_H = 36;
/** How far into a line its own `+` stands, from where it leaves. */
const INSERT_IN = 24;
/** How far before the stage it enters a line's `+` stands. */
const INSERT_BEFORE = 36;
/** The strip between two rows that takes a step between them. */
export const GAP_H = 12;

/** How round a trunk's corners are, at most. */
const CORNER = 12;
/**
 * Every line comes in level for this far before the stage it enters, so
 * its arrowhead sits on a straight run, never on a curve still turning.
 */
export const ARROW_LEAD = 16;
/**
 * Where a line stops short of the stage's edge: its arrowhead (the
 * canvas's marker) reaches on from there to just outside the entry port.
 */
export const ARROW_STOP = 8.5;

/**
 * The rest of a path from `from` into `entry` by the trunk at `x`: level
 * to it, round the corner, along it, round again, and level into the stage.
 */
const trunkOf = (from: Point, x: number, entry: Point): string => {
  const way = Math.sign(entry[1] - from[1]);
  const round = Math.min(CORNER, Math.abs(entry[1] - from[1]) / 2);
  const turn = (corner: Point, to: Point) =>
    ` C ${say(corner)}, ${say(corner)}, ${say(to)}`;
  return [
    ` L ${say([x - round, from[1]])}`,
    turn([x, from[1]], [x, from[1] + way * round]),
    ` L ${say([x, entry[1] - way * round])}`,
    turn([x, entry[1]], [x + round, entry[1]]),
    ` L ${say([entry[0] - ARROW_STOP, entry[1]])}`,
  ].join("");
};

/**
 * A way's own route on to a stage at `entry`, with no trunk: on, level, to
 * `merge`, level well before the stage, then straight on to the arrowhead.
 */
const directRoute = (
  points: readonly Point[],
  end: Point,
  entry: Point,
  merge: number
): Point[] => {
  const route = [...points];
  if (end[0] < merge) {
    route.push([merge, end[1]]);
  }
  if (end[1] !== entry[1]) {
    route.push([entry[0] - ARROW_LEAD, entry[1]]);
  }
  route.push([entry[0] - ARROW_STOP, entry[1]]);
  return route;
};

/** `diagram` laid out, left to right, what starts it at the top left. */
export const layoutOf = (
  diagram: WorkflowDiagram,
  { adding = false, start: startLook = "detailed" }: LayoutOptions = {}
): CanvasLayout => {
  const stages: PlacedStage[] = [];
  const cards: PlacedCard[] = [];
  const headings: PlacedHeading[] = [];
  const branchRows: PlacedBranch[] = [];
  const stopRows: PlacedStop[] = [];
  const adds: PlacedAdd[] = [];
  const addBranches: PlacedAddBranch[] = [];
  const inserts: PlacedInsert[] = [];
  const gaps: PlacedGap[] = [];
  const lines: PlacedLine[] = [];
  const ports = new Map<string, CanvasLayout["ports"][number]>();
  const port = ([x, y]: Point, side: "out" | "in") => {
    const id = `${side}:${String(x)}:${String(y)}`;
    ports.set(id, { id, x, y, side });
  };

  /**
   * Every way in `exits` joined into the left edge of a stage at `entry`:
   * on, level, to `merge` (the far edge of the ways it leaves), then across
   * the gap to the stage. A step added where they meet goes `at`; one
   * added on a way's own part, at the end of its list.
   */
  const join = (
    exits: readonly Exit[],
    entry: Point,
    merge: number,
    into: { at: InsertAt; key: string }
  ) => {
    // Two ways or more into one stage run on one trunk, half way across
    // the gap, and turn into it with round corners: one line, not a sheaf.
    const trunk = exits.length > 1 ? merge + GAP_X / 2 : undefined;
    const joined: string[] = [];
    let entryInsert = trunk !== undefined;
    // The one way's route, with no trunk: its `+` stands on it.
    let alone: Point[] | undefined;
    for (const exit of exits) {
      const { points } = exit;
      const [first] = points;
      const end = points.at(-1);
      if (first === undefined || end === undefined) {
        continue;
      }
      const id = `${String(first[0])}:${String(first[1])}>${String(entry[0])}:${String(entry[1])}`;
      let d: string;
      let route: Point[] | undefined;
      if (trunk === undefined || end[1] === entry[1]) {
        route = directRoute(points, end, entry, merge);
        d = pathOf(route);
      } else {
        d = `${pathOf(points)}${trunkOf(end, trunk, entry)}`;
      }
      lines.push({
        id,
        d,
        bypass: exit.bypass === true,
        keys: [...exit.keys, into.key],
      });
      joined.push(id);
      port(first, "out");
      port(entry, "in");
      const own = exit.bypass !== true && !same(exit.at, into.at);
      if (route !== undefined && !own && trunk === undefined) {
        // One place on it: half way along.
        const [x, y] = pointOn(route, (first[0] + entry[0] - ARROW_STOP) / 2);
        inserts.push({ id: `${id}#on`, x, y, at: into.at, lines: [id] });
        continue;
      }
      if (own) {
        const [x, y] =
          route === undefined
            ? [first[0] + INSERT_IN, first[1]]
            : pointOn(route, first[0] + INSERT_IN);
        inserts.push({ id: `${id}#own`, x, y, at: exit.at, lines: [id] });
      }
      if (route !== undefined && trunk === undefined) {
        entryInsert = true;
        alone = route;
      }
    }
    if (entryInsert && joined.length > 0) {
      // Where the ways meet: the steps after them.
      const x =
        trunk === undefined
          ? entry[0] - INSERT_BEFORE
          : trunk + (entry[0] - ARROW_STOP - trunk) / 2 - 2;
      inserts.push({
        id: `${joined.join("+")}#in`,
        x,
        // On the curve where it still bends, level on the trunk.
        y: alone === undefined ? entry[1] : pointOn(alone, x)[1],
        at: into.at,
        lines: joined,
      });
    }
  };

  /**
   * The heading and the rows of `last`'s ways, from `cursor` down in the
   * stage at `x`; where the rows end and the ports they leave by.
   */
  const waysOf = (
    last: DiagramTask,
    x: number,
    top: number
  ): { cursor: number; wayPorts: Point[]; headPort: Point } => {
    const rowX = x + STAGE_INSET + PANEL_PAD;
    const rowW = STAGE_W - STAGE_INSET * 2 - PANEL_PAD * 2;
    let cursor = top;
    const wayPorts: Point[] = [];
    // Where the run goes on past it, when no way of its own does.
    const headPort: Point = [x + STAGE_W, cursor + BRANCHES_HEAD / 2];

    headings.push({
      step: last.id,
      kind: last.kind,
      x: rowX,
      y: cursor,
      width: rowW,
      height: BRANCHES_HEAD,
    });
    cursor += BRANCHES_HEAD;
    const held = new Set<string>(
      last.scopes.map((scope) => scopePaths[scope.kind])
    );
    const missing = (stepListPaths[last.kind] ?? []).find(
      (path) => !held.has(path)
    );
    const addsWay = adding && missing !== undefined;
    for (const [index, scope] of last.scopes.entries()) {
      if (index > 0) {
        cursor += BRANCH_GAP;
      }
      const portAt: Point = [x + STAGE_W, cursor + BRANCH_H / 2];
      branchRows.push({
        id: `${last.id}/${String(index)}`,
        step: last.id,
        scope,
        index,
        last: index === last.scopes.length - 1 && !addsWay,
        empty: scope.tasks.length === 0,
        x: rowX,
        y: cursor,
        // Its line runs on to the port on the stage's edge.
        width: x + STAGE_W - rowX,
        height: BRANCH_H,
        port: { x: portAt[0], y: portAt[1] },
        list: listOf(last, scope),
      });
      port(portAt, "out");
      wayPorts.push(portAt);
      cursor += BRANCH_H;
    }
    if (addsWay && missing !== undefined) {
      cursor += BRANCH_GAP;
      addBranches.push({
        step: last.id,
        at: { step: last.pointer, path: missing, index: 0 },
        x: rowX,
        y: cursor,
        width: rowW,
        height: BRANCH_H,
      });
      cursor += BRANCH_H;
    }
    return { cursor, wayPorts, headPort };
  };

  /**
   * One stage of `tasks` (a run of steps from `from` in list `owner`, the
   * last perhaps one that branches) with its top left corner at `x`, `y`;
   * its foot, and where each of its last step's ways leaves its right edge.
   */
  const stageOf = (
    tasks: readonly DiagramTask[],
    x: number,
    y: number,
    way: PlacedStage["way"],
    owner: StepListAt,
    from: number
  ): {
    bottom: number;
    tail: Point | undefined;
    wayPorts: Point[];
    headPort: Point | undefined;
  } => {
    const id = tasks[0]?.id ?? `${String(x)}:${String(y)}`;
    const panelX = x + STAGE_INSET;
    const panelW = STAGE_W - STAGE_INSET * 2;
    const rowX = panelX + PANEL_PAD;
    const rowW = panelW - PANEL_PAD * 2;
    const panelY = y + STAGE_HEAD;
    let cursor = panelY + PANEL_PAD;
    let tail: Point | undefined;
    for (const [index, task] of tasks.entries()) {
      const height = rowHeight(task);
      if (index > 0) {
        cursor += ROW_GAP;
        if (adding) {
          gaps.push({
            id: `${task.id}:gap`,
            at: { ...owner, index: from + index },
            stage: id,
            x: rowX,
            y: cursor - ROW_GAP / 2 - GAP_H / 2,
            width: rowW,
            height: GAP_H,
          });
        }
      }
      cards.push({
        task,
        x: rowX,
        y: cursor,
        width: rowW,
        height,
        look: task.kind === "generate" ? "ai" : "step",
        stage: id,
        at: { ...owner, index: from + index },
      });
      tail = [x + STAGE_W, cursor + Math.min(height, ROW_H) / 2];
      cursor += height;
    }
    const last = tasks.at(-1);
    let wayPorts: Point[] = [];
    let headPort: Point | undefined;
    if (last !== undefined && branches(last)) {
      cursor += ROW_GAP;
      ({ cursor, wayPorts, headPort } = waysOf(last, x, cursor));
      // A branching step's ways go on from their own ports, not the stage's foot.
      tail = undefined;
    } else if (last !== undefined && endsRun(last)) {
      // Nothing goes on: its foot says the run stops here.
      cursor += ROW_GAP;
      stopRows.push({
        step: last.id,
        code: last.detail,
        x: rowX,
        y: cursor,
        width: rowW,
        height: STOP_H,
      });
      cursor += STOP_H;
      tail = undefined;
    } else if (adding && last !== undefined) {
      cursor += ROW_GAP * 2;
      adds.push({
        id: `after:${last.id}`,
        at: { ...owner, index: from + tasks.length },
        x: rowX,
        y: cursor,
        width: rowW,
        height: ADD_H,
      });
      cursor += ADD_H;
    }
    const panelH = cursor + PANEL_PAD - panelY;
    const height = STAGE_HEAD + panelH + STAGE_INSET;
    stages.push({
      id,
      kind: "steps",
      way,
      x,
      y,
      width: STAGE_W,
      height,
      panel: { x: panelX, y: panelY, width: panelW, height: panelH },
      last: last?.id ?? null,
    });
    return { bottom: y + height, tail, wayPorts, headPort };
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
    way: PlacedStage["way"],
    owner: StepListAt
  ): { exits: Exit[]; right: number; bottom: number } => {
    let left = x;
    let exits: readonly Exit[] = into;
    let right = x;
    let bottom = y;
    let index = 0;
    let first = way;
    while (index < tasks.length) {
      const from = index;
      const run: DiagramTask[] = [];
      while (index < tasks.length) {
        const task = tasks[index];
        index += 1;
        if (task === undefined) {
          break;
        }
        run.push(task);
        if (branches(task)) {
          break;
        }
      }
      const stageId = run[0]?.id ?? "";
      join(exits, [left, y + STAGE_HEAD / 2], left - GAP_X, {
        at: { ...owner, index: from },
        key: stageId,
      });
      const placed = stageOf(run, left, y, first, owner, from);
      first = null;
      right = Math.max(right, left + STAGE_W);
      bottom = Math.max(bottom, placed.bottom);
      const last = run.at(-1);
      if (last === undefined || !branches(last)) {
        exits =
          placed.tail === undefined
            ? []
            : [
                {
                  points: [placed.tail],
                  at: { ...owner, index },
                  keys: [stageId],
                },
              ];
        continue;
      }
      // Its ways, stacked one under the other to the right of the stage.
      const wayX = left + STAGE_W + GAP_X;
      let wayY = y;
      let waysRight = left + STAGE_W;
      const next: Exit[] = [];
      for (const [at, scope] of last.scopes.entries()) {
        const portAt = placed.wayPorts[at];
        if (portAt === undefined) {
          continue;
        }
        const scopeList = listOf(last, scope);
        const keys = [stageId, `${last.id}/${String(at)}`];
        if (scope.tasks.length === 0) {
          // Straight on, through a band of its own.
          const band: Point = [wayX, wayY + EMPTY_BAND / 2];
          next.push({
            points: [portAt, band],
            at: { ...scopeList, index: 0 },
            keys,
            bypass: true,
          });
          waysRight = Math.max(waysRight, wayX);
          wayY += EMPTY_BAND + GAP_Y;
          continue;
        }
        const laid = list(
          scope.tasks,
          wayX,
          wayY,
          [{ points: [portAt], at: { ...scopeList, index: 0 }, keys }],
          { step: last.id, scope },
          scopeList
        );
        if (!stops(scope.tasks)) {
          next.push(...laid.exits);
        }
        waysRight = Math.max(waysRight, laid.right);
        wayY = laid.bottom + GAP_Y;
      }
      if (placed.headPort !== undefined && goesOnPast(last)) {
        // The run goes on past it with no way of its own (an `if` with no
        // `else`, a `try` whose catch holds no steps, a loop over no
        // items): a quiet line from its heading, through a band of its own.
        const band: Point = [wayX, wayY + EMPTY_BAND / 2];
        port(placed.headPort, "out");
        next.push({
          points: [placed.headPort, band],
          at: { ...owner, index },
          keys: [stageId, `${last.id}/past`],
          bypass: true,
        });
        waysRight = Math.max(waysRight, wayX);
        wayY += EMPTY_BAND + GAP_Y;
      }
      bottom = Math.max(bottom, wayY - GAP_Y);
      right = Math.max(right, waysRight);
      exits = next;
      left = waysRight + GAP_X;
    }
    return { exits: [...exits], right, bottom };
  };

  const startH = STAGE_HEAD + START_PANEL_H[startLook] + STAGE_INSET;
  const start: PlacedStage = {
    id: "start",
    kind: "start",
    way: null,
    x: 0,
    y: 0,
    width: STAGE_W,
    height: startH,
    panel: {
      x: STAGE_INSET,
      y: STAGE_HEAD,
      width: STAGE_W - STAGE_INSET * 2,
      height: START_PANEL_H[startLook],
    },
    last: null,
  };
  const laid = list(
    diagram.tasks,
    STAGE_W + GAP_X,
    0,
    [
      {
        points: [[STAGE_W, START_PORT_Y]],
        at: { ...topSteps, index: 0 },
        keys: ["start"],
      },
    ],
    null,
    topSteps
  );
  // The End: level with the stages' headers, past everything.
  const endX = Math.max(STAGE_W, laid.right) + GAP_X;
  const endPort: Point = [endX, STAGE_HEAD / 2];
  const end: PlacedEnd = {
    x: endX,
    y: STAGE_HEAD / 2 - END_H / 2,
    width: END_W,
    height: END_H,
    port: { x: endPort[0], y: endPort[1] },
  };
  join(laid.exits, endPort, endX - GAP_X, {
    at: { ...topSteps, index: diagram.tasks.length },
    key: END_ID,
  });
  return {
    start,
    end,
    stages,
    cards,
    headings,
    branches: branchRows,
    stops: stopRows,
    adds,
    addBranches,
    inserts,
    gaps,
    lines,
    ports: [...ports.values()],
    bounds: {
      left: 0,
      top: Math.min(0, end.y),
      right: endX + END_W,
      bottom: Math.max(startH, laid.bottom, end.y + END_H),
    },
  };
};

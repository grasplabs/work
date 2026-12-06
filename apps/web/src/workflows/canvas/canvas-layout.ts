import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";

// Where everything on a workflow's canvas stands, worked out from core's
// diagram alone (the definition is never read here): each list of steps a
// column on its own axis, read top to bottom; a step's lists (an `if`'s
// ways, a loop's steps) side by side under it, their lines meeting again
// at a join under the longest; a `try`'s "if it fails" steps in a lane
// beside it, from the card's side across and down. Lines only run between
// a card's foot and the next card's top, down a lane's own column, or
// across the band between two rows, so no line crosses a card. The rules
// are the concept canvas's (its build layout), read from the diagram.
//
// Pure: every card is one size, and the canvas draws what this returns.

export const CARD_W = 256;
export const CARD_H = 56;
const GAP = 40;
// Between two lanes side by side.
const LANE_GAP = 32;
// From a branching step's foot to its lanes: room for the lane's name on its line.
const DROP = 72;
// A lane's port on the branching step's foot, from its centre.
const LANE_PORT = 56;
// The bend of an "if it fails" line, from the card's side down to its lane.
const BEND = 16;

type Point = [number, number];

/** A step and the lists it holds, as the canvas lays them out. */
interface Node {
  task: DiagramTask;
  /** Its lists under it, side by side: an `if`'s ways, a loop's steps, a `try`'s steps. */
  lanes: Lane[];
  /** A `try`'s steps when it fails, in a lane beside it. */
  fail: Lane | undefined;
}

/** A list of steps, and which list of its step it is. */
interface Lane {
  scope: DiagramScope;
  nodes: Node[];
}

/** A step's card where it stands: its centre on x, its top. */
export interface PlacedCard {
  task: DiagramTask;
  x: number;
  y: number;
}

/** A lane's name on its line: which list of its step it is, and where. */
export interface LaneLabel {
  id: string;
  /** The step whose list it is. */
  step: string;
  scope: DiagramScope;
  x: number;
  y: number;
}

/** What the canvas draws, in canvas units. */
export interface CanvasLayout {
  /** Where it starts, above the first step. */
  start: { x: number; y: number };
  /** Where it ends, under the last step of the workflow's own list. */
  end: { x: number; y: number };
  /** Every step's card, in reading order. */
  cards: PlacedCard[];
  /** Every line, as an SVG path. */
  lines: { id: string; d: string }[];
  labels: LaneLabel[];
  /** The box everything stands in. */
  bounds: { left: number; top: number; right: number; bottom: number };
}

const nodesOf = (tasks: readonly DiagramTask[]): Node[] =>
  tasks.map((task) => {
    const fail = task.scopes.find(({ kind }) => kind === "catch");
    return {
      task,
      lanes: task.scopes
        .filter(({ kind }) => kind !== "catch")
        .map((scope) => ({ scope, nodes: nodesOf(scope.tasks) })),
      fail:
        fail === undefined
          ? undefined
          : { scope: fail, nodes: nodesOf(fail.tasks) },
    };
  });

/** Whether a lane stops the run at its end: its last step raises, ends or leaves. */
const stops = ({ nodes }: Lane): boolean => {
  const last = nodes.at(-1)?.task;
  return (
    last !== undefined &&
    (last.kind === "raise" ||
      last.next.kind === "end" ||
      last.next.kind === "exit")
  );
};

/** A path from one point down to another: straight, or an S between them. */
const down = ([x1, y1]: Point, [x2, y2]: Point): string => {
  if (x1 === x2) {
    return `M ${String(x1)} ${String(y1)} L ${String(x2)} ${String(y2)}`;
  }
  const mid = (y1 + y2) / 2;
  return `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(mid)}, ${String(x2)} ${String(mid)}, ${String(x2)} ${String(y2)}`;
};

/** Down a lane's own column, then an S into the join. */
const into = ([x1, y1]: Point, [x2, y2]: Point): string => {
  const bend = y2 - GAP / 2;
  if (x1 === x2) {
    return down([x1, y1], [x2, y2]);
  }
  return `M ${String(x1)} ${String(y1)} L ${String(x1)} ${String(bend)} ${down([x1, bend], [x2, y2]).replace(/^M \S+ \S+ /u, "")}`;
};

/** From a card's side across, then down into its "if it fails" lane. */
const aside = ([x1, y1]: Point, [x2, y2]: Point): string =>
  `M ${String(x1)} ${String(y1)} L ${String(x2 - BEND)} ${String(y1)} Q ${String(x2)} ${String(y1)} ${String(x2)} ${String(y1 + BEND)} L ${String(x2)} ${String(y2)}`;

// The widths and each lane's axis lean on each other: a step is as wide as
// its lanes stand, and a lane stands by the widths of its steps.
const measure = {
  /** How wide a list stands: its widest step; of its first `rows` steps alone, when given. */
  list: (nodes: Node[], rows = nodes.length): number =>
    Math.max(CARD_W, ...nodes.slice(0, rows).map((node) => measure.node(node))),
  /**
   * Each lane's axis, from the step's own at 0. Lanes stand side by side,
   * centred under the step; but a guard, one short lane that stops beside
   * one that goes on, keeps the lane that goes on under the step, straight,
   * and stands the short one just clear of it.
   */
  axes: (lanes: Lane[]): number[] => {
    const [first, second] = lanes;
    const guard = (short: Lane | undefined, long: Lane | undefined) =>
      lanes.length === 2 &&
      short !== undefined &&
      long !== undefined &&
      stops(short) &&
      !stops(long) &&
      short.nodes.length <= long.nodes.length;
    const beside = (short: Lane, long: Lane): number =>
      measure.list(long.nodes, short.nodes.length) / 2 +
      LANE_GAP +
      measure.list(short.nodes) / 2;
    if (guard(first, second) && first !== undefined && second !== undefined) {
      return [-beside(first, second), 0];
    }
    if (guard(second, first) && first !== undefined && second !== undefined) {
      return [0, beside(second, first)];
    }
    const widths = lanes.map(({ nodes }) => measure.list(nodes));
    const total =
      widths.reduce((all, width) => all + width, 0) +
      LANE_GAP * (widths.length - 1);
    let left = -total / 2;
    return widths.map((width) => {
      const axis = left + width / 2;
      left += width + LANE_GAP;
      return axis;
    });
  },
  /** How wide a step stands about its own axis with its lanes under it: its card, or as far as they reach, twice. */
  inner: (node: Node): number => {
    if (node.lanes.length === 0) {
      return CARD_W;
    }
    const axes = measure.axes(node.lanes);
    let reach = CARD_W / 2;
    for (const [index, lane] of node.lanes.entries()) {
      reach = Math.max(
        reach,
        Math.abs(axes[index] ?? 0) + measure.list(lane.nodes) / 2
      );
    }
    return reach * 2;
  },
  /** How wide a step stands about its own axis, its "if it fails" lane beside it included. */
  node: (node: Node): number => {
    const inner = measure.inner(node);
    return node.fail === undefined
      ? inner
      : (inner / 2 + LANE_GAP + measure.list(node.fail.nodes)) * 2;
  },
};

/** Where a branching step's lane ports stand on its foot. */
const portX = (x: number, lane: number, count: number): number => {
  if (count === 1) {
    return x;
  }
  return x + (lane - (count - 1) / 2) * ((LANE_PORT * 2) / (count - 1));
};

/** `diagram` laid out, its start at the top of the axis at 0. */
export const layoutOf = (diagram: WorkflowDiagram): CanvasLayout => {
  const cards: PlacedCard[] = [];
  const lines: CanvasLayout["lines"] = [];
  const labels: LaneLabel[] = [];
  let right = CARD_W / 2;
  let left = -CARD_W / 2;
  const reach = (x: number, half: number) => {
    left = Math.min(left, x - half);
    right = Math.max(right, x + half);
  };

  /** A list from `y`, on the axis at `x`, the line into it from `from`; where its last line leaves, and its foot. */
  const list = (
    nodes: Node[],
    x: number,
    y: number,
    from: Point
  ): { exit: Point; bottom: number } => {
    let top = y;
    let exit = from;
    for (const node of nodes) {
      const { id } = node.task;
      cards.push({ task: node.task, x, y: top });
      reach(x, CARD_W / 2);
      // The line in, but for a lane whose own line already reaches its top.
      if (exit[0] !== x || exit[1] !== top) {
        lines.push({ id: `${id}:in`, d: down(exit, [x, top]) });
      }
      const foot = top + CARD_H;
      // Its "if it fails" lane, beside it: the column goes on under the
      // step, so nothing crosses the lane.
      let failBottom = foot;
      // Where its "if it fails" lane goes on from, back to the join; none where it stops.
      let failExit: Point | null = null;
      if (node.fail !== undefined) {
        const side: Point = [x + CARD_W / 2, top + CARD_H / 2];
        const failX =
          x +
          measure.inner(node) / 2 +
          LANE_GAP +
          measure.list(node.fail.nodes) / 2;
        const failTop = foot + GAP;
        labels.push({
          id: `${id}/catch`,
          step: id,
          scope: node.fail.scope,
          x: (side[0] + failX) / 2,
          y: side[1],
        });
        lines.push({ id: `${id}/catch:in`, d: aside(side, [failX, failTop]) });
        if (node.fail.nodes.length === 0) {
          failBottom = failTop;
          failExit = [failX, failTop];
        } else {
          const laid = list(node.fail.nodes, failX, failTop, [failX, failTop]);
          failBottom = laid.bottom;
          failExit = stops(node.fail) ? null : laid.exit;
        }
      }
      if (node.lanes.length === 0) {
        exit = [x, foot];
        top = Math.max(foot, failBottom) + GAP;
        continue;
      }
      const axes = measure.axes(node.lanes);
      const laneTop = foot + DROP;
      // Where each lane leaves for the join; a lane that stops has no way on.
      const ends: Point[] = [];
      let bottom = laneTop;
      for (const [index, lane] of node.lanes.entries()) {
        const laneX = x + (axes[index] ?? 0);
        const port: Point = [portX(x, index, node.lanes.length), foot];
        labels.push({
          id: `${id}/${String(index)}`,
          step: id,
          scope: lane.scope,
          x: (port[0] + laneX) / 2,
          y: laneTop - DROP / 2,
        });
        if (lane.nodes.length === 0) {
          // A way with no steps: down its own column, on to the join.
          lines.push({
            id: `${id}/${String(index)}:empty`,
            d: down(port, [laneX, laneTop]),
          });
          ends.push([laneX, laneTop]);
          continue;
        }
        const laid = list(lane.nodes, laneX, laneTop, port);
        if (!stops(lane)) {
          ends.push(laid.exit);
        }
        bottom = Math.max(bottom, laid.bottom);
      }
      // Once it has failed and its lane is done, the run goes on after it too.
      if (failExit !== null) {
        ends.push(failExit);
      }
      const join: Point = [x, Math.max(bottom, failBottom) + GAP];
      for (const [index, end] of ends.entries()) {
        lines.push({ id: `${id}/join:${String(index)}`, d: into(end, join) });
      }
      exit = join;
      top = Math.max(join[1], failBottom) + GAP;
    }
    return { exit, bottom: Math.max(top - GAP, exit[1]) };
  };

  const start = { x: 0, y: 0 };
  const main = list(nodesOf(diagram.tasks), 0, CARD_H + GAP, [0, CARD_H]);
  const end = { x: 0, y: main.exit[1] + GAP };
  lines.push({ id: "end:in", d: down(main.exit, [end.x, end.y]) });
  return {
    start,
    end,
    cards,
    lines,
    labels,
    bounds: {
      left,
      top: 0,
      right,
      bottom: Math.max(main.bottom, end.y + CARD_H),
    },
  };
};

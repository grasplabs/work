import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";

// Where everything on a workflow's canvas stands, worked out from core's
// diagram alone (the definition is never read here), by the concept
// canvas's rules (its build layout and its lines): each list of steps a
// column on its own axis, read top to bottom; a step's lists (an `if`'s
// Yes and No, a loop's steps) side by side under it, each leaving from a
// port of its own on the step's foot; a `try`'s "when it fails" steps in
// a lane beside it, from the card's side. Every line is a curve from the
// port a way leaves by into the top port of the step it goes on to: a
// way's last step, or a way with no steps, goes straight on to the step
// after the one it leaves from. A lane that stops the run (its last step
// raises, unguarded: `endsRun`) goes on to nothing.
//
// Pure: every card is one size, and the canvas draws what this returns.

export const CARD_W = 256;
export const CARD_H = 56;
const GAP = 40;
// Between two lanes side by side.
const LANE_GAP = 32;
// From a branching step's foot to its lanes: room for the way's name on its line.
const DROP = 72;
// A lane's port on the branching step's foot, from its centre.
const LANE_PORT = 56;
// How far along its line from where it leaves a way's name sits.
const NAME_AT = 48;

type Point = [number, number];

/** A side of a card a line leaves or enters by. */
type Side = "top" | "bottom" | "right";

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

/** A way out still to be joined to the step it goes on to. */
interface Exit {
  at: Point;
  side: Side;
  /** The step and the list it is the way into, when it is named. */
  named?: { step: string; scope: DiagramScope };
}

/** A step's card where it stands: its centre on x, its top. */
export interface PlacedCard {
  task: DiagramTask;
  x: number;
  y: number;
}

/** A way's name on its line: which list of which step it is, and where. */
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
  /** Where it starts, above the first step: the card of what starts it. */
  start: { x: number; y: number };
  /** Every step's card, in reading order. */
  cards: PlacedCard[];
  /** Every line, as an SVG path. */
  lines: { id: string; d: string }[];
  /** Where a line meets a card: a port on its edge. */
  ports: { id: string; x: number; y: number }[];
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

/**
 * Whether a step ends the run where it stands: it raises, and nothing
 * decides at run time whether it runs (a raise with its own `if`, false,
 * is skipped, and the run goes on after it). Core draws every step's way
 * on as the next in its list, so a raise is the one step that ends it.
 */
export const endsRun = (task: DiagramTask): boolean =>
  task.kind === "raise" && !task.guarded;

/** Whether a lane stops the run at its end: its last step ends it. */
const stops = ({ nodes }: Lane): boolean => {
  const last = nodes.at(-1)?.task;
  return last !== undefined && endsRun(last);
};

/** The way out from a side, as a unit step. */
const normals: Record<Side, Point> = {
  top: [0, -1],
  bottom: [0, 1],
  right: [1, 0],
};

/** A line from one side to another: out of the first side, into the second, curving between. */
const curveOf = (
  a: Point,
  from: Side,
  b: Point,
  to: Side
): [Point, Point, Point, Point] => {
  const pull = Math.max(40, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2.5);
  const [ax, ay] = normals[from];
  const [bx, by] = normals[to];
  return [
    a,
    [a[0] + ax * pull, a[1] + ay * pull],
    [b[0] + bx * pull, b[1] + by * pull],
    b,
  ];
};

/** A curve as a path. */
const pathOf = ([p0, p1, p2, p3]: [Point, Point, Point, Point]): string =>
  `M ${String(p0[0])} ${String(p0[1])} C ${String(p1[0])} ${String(p1[1])}, ${String(p2[0])} ${String(p2[1])}, ${String(p3[0])} ${String(p3[1])}`;

/** The point `reach` along a curve from its start, or its middle on a short one. */
const pointAlong = (
  [p0, p1, p2, p3]: [Point, Point, Point, Point],
  reach: number
): Point => {
  const at = (t: number): Point => {
    const u = 1 - t;
    const mix = (k: 0 | 1) =>
      u * u * u * p0[k] +
      3 * u * u * t * p1[k] +
      3 * u * t * t * p2[k] +
      t * t * t * p3[k];
    return [mix(0), mix(1)];
  };
  let last = p0;
  let gone = 0;
  for (let step = 1; step <= 50; step += 1) {
    const here = at(step / 100);
    gone += Math.hypot(here[0] - last[0], here[1] - last[1]);
    if (gone >= reach) {
      return here;
    }
    last = here;
  }
  return at(0.5);
};

/** Each step's width with its lanes, once measured: a step is measured once, however deep it nests. */
const inners = new WeakMap<Node, number>();
/** Each step's width with its "when it fails" lane too, once measured. */
const nodeWidths = new WeakMap<Node, number>();

// The widths and each lane's axis lean on each other: a step is as wide as
// its lanes stand, and a lane stands by the widths of its steps.
const measure = {
  /** How wide a list stands: its widest step. */
  list: (nodes: Node[]): number =>
    Math.max(CARD_W, ...nodes.map((node) => measure.node(node))),
  /**
   * Each lane's axis, from the step's own at 0. Lanes stand side by side,
   * centred under the step; but a guard, one short lane that stops beside
   * one that goes on, keeps the lane that goes on under the step, straight,
   * and stands the short one clear of all of it, its widest step too.
   */
  axes: (lanes: Lane[]): number[] => {
    const [first, second] = lanes;
    const guard = (short: Lane | undefined, long: Lane | undefined) =>
      lanes.length === 2 &&
      short !== undefined &&
      long !== undefined &&
      short.nodes.length > 0 &&
      stops(short) &&
      !stops(long) &&
      short.nodes.length <= long.nodes.length;
    const beside = (short: Lane, long: Lane): number =>
      measure.list(long.nodes) / 2 + LANE_GAP + measure.list(short.nodes) / 2;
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
    const known = inners.get(node);
    if (known !== undefined) {
      return known;
    }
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
    inners.set(node, reach * 2);
    return reach * 2;
  },
  /** How wide a step stands about its own axis, its "when it fails" lane beside it included. */
  node: (node: Node): number => {
    const known = nodeWidths.get(node);
    if (known !== undefined) {
      return known;
    }
    const inner = measure.inner(node);
    const width =
      node.fail === undefined
        ? inner
        : (inner / 2 + LANE_GAP + measure.list(node.fail.nodes)) * 2;
    nodeWidths.set(node, width);
    return width;
  },
};

/** Where a branching step's lane ports stand on its foot. */
const portX = (x: number, lane: number, count: number): number => {
  if (count === 1) {
    return x;
  }
  return x + (lane - (count - 1) / 2) * ((LANE_PORT * 2) / (count - 1));
};

/** A box a lane beside a step takes, which a later step of the same list stands clear of. */
interface Taken {
  left: number;
  right: number;
  bottom: number;
}

/** `diagram` laid out, what starts it at the top of the axis at 0. */
export const layoutOf = (diagram: WorkflowDiagram): CanvasLayout => {
  const cards: PlacedCard[] = [];
  const lines: CanvasLayout["lines"] = [];
  const ports = new Map<string, { id: string; x: number; y: number }>();
  const labels: LaneLabel[] = [];
  const box = {
    left: -CARD_W / 2,
    right: CARD_W / 2,
    bottom: CARD_H,
  };
  const reach = (x: number, y: number) => {
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.bottom = Math.max(box.bottom, y);
  };
  const port = ([x, y]: Point) => {
    const id = `${String(x)}:${String(y)}`;
    ports.set(id, { id, x, y });
  };

  /** Every way in `exits` joined into the top of a card at `[x, top]`. */
  const join = (exits: Exit[], x: number, top: number) => {
    for (const exit of exits) {
      const curve = curveOf(exit.at, exit.side, [x, top], "top");
      lines.push({
        id: `${String(exit.at[0])}:${String(exit.at[1])}>${String(x)}:${String(top)}`,
        d: pathOf(curve),
      });
      port(exit.at);
      port([x, top]);
      if (exit.named !== undefined) {
        const [lx, ly] = pointAlong(curve, NAME_AT);
        labels.push({
          id: `${exit.named.step}/${exit.named.scope.kind}/${String(exit.at[0])}`,
          step: exit.named.step,
          scope: exit.named.scope,
          x: lx,
          y: ly,
        });
      }
    }
  };

  /** A list from `y` on the axis at `x`, joined from `into`; the ways out of its end still to join, and its foot. */
  const list = (
    nodes: Node[],
    x: number,
    y: number,
    into: Exit[]
  ): { exits: Exit[]; bottom: number } => {
    let top = y;
    let exits = into;
    let bottom = y;
    const taken: Taken[] = [];
    for (const node of nodes) {
      const { id } = node.task;
      // Clear of a lane an earlier step of this list has beside it: its
      // own lanes under it, and its own "when it fails" lane to the right.
      const half = measure.inner(node) / 2;
      const right =
        node.fail === undefined
          ? half
          : half + LANE_GAP + measure.list(node.fail.nodes);
      for (const lane of taken) {
        if (x - half < lane.right && x + right > lane.left) {
          top = Math.max(top, lane.bottom + GAP);
        }
      }
      cards.push({ task: node.task, x, y: top });
      reach(x - CARD_W / 2, top);
      reach(x + CARD_W / 2, top + CARD_H);
      join(exits, x, top);
      const foot = top + CARD_H;
      const next: Exit[] = [];
      let failBottom = foot;
      if (node.fail !== undefined) {
        const side: Point = [x + CARD_W / 2, top + CARD_H / 2];
        const failX =
          x +
          measure.inner(node) / 2 +
          LANE_GAP +
          measure.list(node.fail.nodes) / 2;
        const failTop = foot + GAP;
        const way: Exit = {
          at: side,
          side: "right",
          named: { step: id, scope: node.fail.scope },
        };
        if (node.fail.nodes.length === 0) {
          next.push(way);
        } else {
          const laid = list(node.fail.nodes, failX, failTop, [way]);
          failBottom = laid.bottom;
          taken.push({
            left: failX - measure.list(node.fail.nodes) / 2,
            right: failX + measure.list(node.fail.nodes) / 2,
            bottom: laid.bottom,
          });
          if (!stops(node.fail)) {
            next.push(...laid.exits);
          }
        }
      }
      if (node.lanes.length === 0) {
        next.push({ at: [x, foot], side: "bottom" });
        exits = next;
        bottom = Math.max(bottom, foot);
        top = foot + GAP;
        continue;
      }
      const axes = measure.axes(node.lanes);
      const laneTop = foot + DROP;
      let lanesBottom = foot;
      for (const [index, lane] of node.lanes.entries()) {
        const way: Exit = {
          at: [portX(x, index, node.lanes.length), foot],
          side: "bottom",
          // A `try`'s own steps are what it does: their way has no name.
          ...(lane.scope.kind === "try"
            ? {}
            : { named: { step: id, scope: lane.scope } }),
        };
        if (lane.nodes.length === 0) {
          // A way with no steps goes straight on to what follows.
          next.push(way);
          continue;
        }
        const laid = list(lane.nodes, x + (axes[index] ?? 0), laneTop, [way]);
        if (!stops(lane)) {
          next.push(...laid.exits);
        }
        lanesBottom = Math.max(lanesBottom, laid.bottom);
      }
      // Under the longest lane, and under the lane beside it when that
      // goes on to the same step.
      const after =
        next.some(({ side }) => side === "right") ||
        next.some(({ at }) => at[1] > lanesBottom)
          ? Math.max(lanesBottom, failBottom)
          : lanesBottom;
      exits = next;
      bottom = Math.max(bottom, after);
      top = after + GAP * 2;
    }
    for (const lane of taken) {
      bottom = Math.max(bottom, lane.bottom);
    }
    return { exits, bottom };
  };

  const start = { x: 0, y: 0 };
  list(nodesOf(diagram.tasks), 0, CARD_H + GAP, [
    { at: [0, CARD_H], side: "bottom" },
  ]);
  for (const { x, y } of labels) {
    reach(x, y);
  }
  return {
    start,
    cards,
    lines,
    ports: [...ports.values()],
    labels,
    bounds: {
      left: box.left,
      top: 0,
      right: box.right,
      bottom: box.bottom,
    },
  };
};

import { MAIN } from "./build-model.ts";
import type { BuildNode, Drawing, Spot } from "./build-model.ts";

// Where everything on the build canvas stands, worked out from the drawing
// alone: each list a column on its own axis, a step's lanes side by side
// under it, their lines meeting again at a join under the longest lane.
// Lines only run between a card's foot and the next card's top, down a
// lane's own column, or across the band between two rows, so no line ever
// crosses a card.

export const CARD_W = 256;
export const CARD_H = 56;
const GAP = 40;
// Between two lanes side by side.
const LANE_GAP = 32;
// From a branching step's foot to its lanes: room for the lane's name on its line.
const DROP = 72;
// A lane's port on the branching step's foot, from its centre.
const LANE_PORT = 56;
// The world's axis and where the trigger stands.
export const AXIS_X = 1200;
export const TOP_Y = 48;

// The bend of a "when it fails" line, from the card's side down to its lane.
const BEND = 16;

/** From a card's side across, then down into its "when it fails" lane. */
const aside = (
  [x1, y1]: [number, number],
  [x2, y2]: [number, number]
): string =>
  `M ${String(x1)} ${String(y1)} L ${String(x2 - BEND)} ${String(y1)} Q ${String(x2)} ${String(y1)} ${String(x2)} ${String(y1 + BEND)} L ${String(x2)} ${String(y2)}`;

/** A card where it stands: its centre on x, its top. */
export interface Placed {
  id: string;
  offer: string;
  x: number;
  y: number;
  /** The first card of a chain no line leads to. */
  chain?: string;
}

/** A line: its path, and where a step let go on it goes. */
export interface Line {
  id: string;
  d: string;
  /** The step it leads into, when it leads into one: deleting the line lifts that step out. */
  to?: string;
  drop?: Spot;
  /** Where a carried step is over it. */
  mid: [number, number];
}

/** A lane's name, on its line. */
export interface LaneLabel {
  id: string;
  offer: string;
  /** Its place among the step's lanes, or "fail" for its "when it fails" lane. */
  lane: number | "fail";
  x: number;
  y: number;
}

/** A port: where a line may start (out) or end (in). */
export interface Port {
  id: string;
  x: number;
  y: number;
  side: "top" | "bottom";
  step: string;
  /** An out port's spot: where a step joined from it goes. */
  spot?: Spot;
  joined: boolean;
}

/** An empty lane, a place to put its first step. */
export interface Slot {
  id: string;
  x: number;
  y: number;
  spot: Spot;
}

/** A place a carried step can go at a list's end, under its last card. */
export interface Tail {
  x: number;
  y: number;
  spot: Spot;
}

export interface Layout {
  cards: Placed[];
  lines: Line[];
  labels: LaneLabel[];
  ports: Port[];
  slots: Slot[];
  tails: Tail[];
  joins: [number, number][];
  height: number;
}

/** A path from one point down to another: straight, or an S between them. */
const s = ([x1, y1]: [number, number], [x2, y2]: [number, number]): string => {
  if (x1 === x2) {
    return `M ${String(x1)} ${String(y1)} L ${String(x2)} ${String(y2)}`;
  }
  const mid = (y1 + y2) / 2;
  return `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(mid)}, ${String(x2)} ${String(mid)}, ${String(x2)} ${String(y2)}`;
};

/** Down a lane's own column, then an S into the join. */
const into = (
  [x1, y1]: [number, number],
  [x2, y2]: [number, number]
): string => {
  const bend = y2 - GAP / 2;
  if (x1 === x2) {
    return s([x1, y1], [x2, y2]);
  }
  return `M ${String(x1)} ${String(y1)} L ${String(x1)} ${String(bend)} ${s([x1, bend], [x2, y2]).replace(/^M \S+ \S+ /u, "")}`;
};

/** The widths together. */
const sum = (widths: number[]): number => {
  let all = 0;
  for (const width of widths) {
    all += width;
  }
  return all;
};

/** Whether a lane stops the run at its end: its last step is an End. */
const stops = (lane: BuildNode[]): boolean => lane.at(-1)?.offer === "end";

// The widths and each lane's axis lean on each other: a step is as wide as
// its lanes stand, and a lane stands by the widths of its steps.
const measure = {
  /** How wide a list stands: its widest step; of its first `rows` steps alone, when given. */
  list: (steps: BuildNode[], rows = steps.length): number =>
    Math.max(CARD_W, ...steps.slice(0, rows).map(measure.node)),
  /**
   * Each lane's axis, from the step's own at 0. Lanes stand side by side,
   * centred under the step; but a guard, one short lane that stops beside
   * one that goes on, keeps the lane that goes on under the step, straight,
   * and stands the short one just clear of it: only as far out as the rows
   * beside it are wide, as nothing lies under a lane that stops.
   */
  axes: (lanes: BuildNode[][]): number[] => {
    const widths = lanes.map((lane) => measure.list(lane));
    const [first = [], second = []] = lanes;
    // A lane that stops beside one that goes on. Not an empty lane: its
    // line runs straight into the join, which would cross the other's cards.
    const guard = (short: BuildNode[], long: BuildNode[]) =>
      lanes.length === 2 &&
      stops(short) &&
      !stops(long) &&
      short.length <= long.length;
    const beside = (short: BuildNode[], long: BuildNode[]): number =>
      measure.list(long, short.length) / 2 + LANE_GAP + measure.list(short) / 2;
    if (guard(first, second)) {
      return [-beside(first, second), 0];
    }
    if (guard(second, first)) {
      return [0, beside(second, first)];
    }
    const total = sum(widths) + LANE_GAP * (widths.length - 1);
    let left = -total / 2;
    return widths.map((width) => {
      const axis = left + width / 2;
      left += width + LANE_GAP;
      return axis;
    });
  },
  /** How wide a step stands, about its own axis: its card, or as far as its lanes reach either way, twice. */
  node: (node: BuildNode): number => {
    if (node.lanes === undefined) {
      return CARD_W;
    }
    const axes = measure.axes(node.lanes);
    let reach = CARD_W / 2;
    for (const [lane, inner] of node.lanes.entries()) {
      const half = measure.list(inner) / 2;
      reach = Math.max(reach, Math.abs(axes[lane] ?? 0) + half);
    }
    return reach * 2;
  },
};

const nodeWidth = measure.node;

/** Where a branching step's lane ports stand on its foot. */
const portX = (x: number, lane: number, count: number) =>
  count === 1 ? x : x + (lane === 0 ? -LANE_PORT : LANE_PORT);

/** The drawing laid out. */
export const layoutOf = (drawing: Drawing): Layout => {
  const out: Layout = {
    cards: [],
    lines: [],
    labels: [],
    ports: [],
    slots: [],
    tails: [],
    joins: [],
    height: 0,
  };

  /**
   * A step's "when it fails" lane, beside it: from the card's side across
   * and down into its first step, or into a slot while it has none. Where
   * its foot is.
   */
  const failLane = (
    node: BuildNode,
    fail: BuildNode[],
    x: number,
    top: number,
    lay: (
      steps: BuildNode[],
      key: string,
      x: number,
      y: number,
      from: null
    ) => { bottom: number }
  ): number => {
    const failKey = `${node.id}/fail`;
    const side: [number, number] = [x + CARD_W / 2, top + CARD_H / 2];
    const failX = x + nodeWidth(node) / 2 + LANE_GAP + CARD_W / 2;
    const failTop = top + CARD_H + GAP;
    out.ports.push({
      id: `${node.id}:fail`,
      x: side[0],
      y: side[1],
      side: "bottom",
      step: node.id,
      spot: { list: failKey, index: 0 },
      joined: true,
    });
    out.labels.push({
      id: failKey,
      offer: node.offer,
      lane: "fail",
      x: (side[0] + failX) / 2,
      y: side[1],
    });
    const [first] = fail;
    out.lines.push({
      id: `${failKey}:in`,
      d: aside(side, [failX, failTop]),
      ...(first === undefined ? {} : { to: first.id }),
      drop: { list: failKey, index: 0 },
      mid: [failX, (side[1] + failTop) / 2],
    });
    if (first === undefined) {
      out.slots.push({
        id: failKey,
        x: failX,
        y: failTop,
        spot: { list: failKey, index: 0 },
      });
      return failTop + CARD_H;
    }
    const { bottom } = lay(fail, failKey, failX, failTop, null);
    const port = out.ports.find((each) => each.id === `${first.id}:in`);
    if (port !== undefined) {
      port.joined = true;
    }
    return bottom;
  };

  /** A list from `y`, its axis at `x`, the line into it from `from`; where its last line leaves. */
  const list = (
    steps: BuildNode[],
    key: string,
    x: number,
    y: number,
    from: [number, number] | null,
    chain?: string
  ): { exit: [number, number]; bottom: number } => {
    let top = y;
    let exit = from;
    for (const [index, node] of steps.entries()) {
      out.cards.push({
        id: node.id,
        offer: node.offer,
        x,
        y: top,
        ...(index === 0 && chain !== undefined ? { chain } : {}),
      });
      if (exit !== null) {
        out.lines.push({
          id: `${node.id}:in`,
          d: s(exit, [x, top]),
          to: node.id,
          drop: { list: key, index },
          mid: [x, (exit[1] + top) / 2],
        });
      }
      out.ports.push({
        id: `${node.id}:in`,
        x,
        y: top,
        side: "top",
        step: node.id,
        joined: exit !== null,
      });
      const foot = top + CARD_H;
      // The "when it fails" lane, beside the step: the main column goes on
      // under it, so nothing crosses it.
      const failBottom =
        node.fail === undefined
          ? foot
          : failLane(node, node.fail, x, top, list);
      if (node.lanes === undefined) {
        const last = index === steps.length - 1;
        out.ports.push({
          id: `${node.id}:out`,
          x,
          y: foot,
          side: "bottom",
          step: node.id,
          spot: { list: key, index: index + 1 },
          joined: !last,
        });
        exit = [x, foot];
        top = Math.max(foot, failBottom) + GAP;
        continue;
      }
      const axes = measure.axes(node.lanes);
      const laneTop = foot + DROP;
      // Where each lane leaves for the join, by lane; a lane that stops
      // has no way on, so no line down past what stands under it.
      const ends: [number, [number, number]][] = [];
      let bottom = laneTop;
      for (const [lane, inner] of node.lanes.entries()) {
        const laneX = x + (axes[lane] ?? 0);
        const laneKey = `${node.id}/${String(lane)}`;
        const port: [number, number] = [
          portX(x, lane, node.lanes.length),
          foot,
        ];
        out.ports.push({
          id: `${node.id}:lane:${String(lane)}`,
          x: port[0],
          y: foot,
          side: "bottom",
          step: node.id,
          spot: { list: laneKey, index: 0 },
          joined: true,
        });
        // On its line, halfway along the bend from the port to the lane.
        out.labels.push({
          id: laneKey,
          offer: node.offer,
          lane,
          x: (port[0] + laneX) / 2,
          y: laneTop - DROP / 2,
        });
        if (inner.length === 0) {
          out.slots.push({
            id: laneKey,
            x: laneX,
            y: laneTop,
            spot: { list: laneKey, index: 0 },
          });
          out.lines.push({
            id: `${laneKey}:empty`,
            d: s(port, [laneX, laneTop]),
            mid: [laneX, laneTop - DROP / 2],
          });
          ends.push([lane, [laneX, laneTop + CARD_H]]);
          bottom = Math.max(bottom, laneTop + CARD_H);
          continue;
        }
        const laid = list(inner, laneKey, laneX, laneTop, port);
        if (!stops(inner)) {
          ends.push([lane, laid.exit]);
        }
        bottom = Math.max(bottom, laid.bottom);
        out.lines.push({
          id: `${laneKey}:end`,
          d: "",
          drop: { list: laneKey, index: inner.length },
          mid: [laneX, laid.exit[1] + GAP / 2],
        });
      }
      const join: [number, number] = [x, bottom + GAP];
      out.joins.push(join);
      for (const [lane, end] of ends) {
        const line = out.lines.find(
          (each) => each.id === `${node.id}/${String(lane)}:end`
        );
        if (line === undefined) {
          out.lines.push({
            id: `${node.id}/${String(lane)}:join`,
            d: into(end, join),
            mid: [end[0], (end[1] + join[1]) / 2],
          });
        } else {
          line.d = into(end, join);
        }
      }
      exit = join;
      top = Math.max(join[1], failBottom) + GAP;
    }
    if (exit !== null && !key.startsWith("loose:")) {
      out.tails.push({
        x,
        y: exit[1] + GAP / 2,
        spot: { list: key, index: steps.length },
      });
    }
    return {
      exit: exit ?? [x, y],
      bottom: Math.max(top - GAP, exit?.[1] ?? y),
    };
  };

  // The trigger, on the axis at the top, its line out to the first step.
  out.cards.push({
    id: "trigger",
    offer: drawing.trigger,
    x: AXIS_X,
    y: TOP_Y,
  });
  out.ports.push({
    id: "trigger:out",
    x: AXIS_X,
    y: TOP_Y + CARD_H,
    side: "bottom",
    step: "trigger",
    spot: { list: MAIN, index: 0 },
    joined: drawing.steps.length > 0,
  });
  const main = list(drawing.steps, MAIN, AXIS_X, TOP_Y + CARD_H + GAP, [
    AXIS_X,
    TOP_Y + CARD_H,
  ]);
  if (drawing.steps.length === 0) {
    // No steps yet: a slot for the first, under the trigger.
    const first = TOP_Y + CARD_H + GAP;
    out.slots.push({
      id: MAIN,
      x: AXIS_X,
      y: first,
      spot: { list: MAIN, index: 0 },
    });
    out.lines.push({
      id: "main:empty",
      d: s([AXIS_X, TOP_Y + CARD_H], [AXIS_X, first]),
      mid: [AXIS_X, first - GAP / 2],
    });
  }
  let height = Math.max(main.bottom, TOP_Y + CARD_H * 2 + GAP);
  for (const chain of drawing.loose) {
    const laid = list(
      chain.steps,
      `loose:${chain.id}`,
      chain.x,
      chain.y,
      null,
      chain.id
    );
    height = Math.max(height, laid.bottom);
  }
  out.height = height + GAP * 4;
  return out;
};

/** Every axis a list stands on: where a card let go loose snaps to. */
export const axesOf = (layout: Layout): number[] => [
  ...new Set(layout.cards.map((card) => card.x)),
];

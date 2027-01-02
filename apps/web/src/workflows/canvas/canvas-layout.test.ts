import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { describe, expect, it } from "vite-plus/test";

import { ARROW_STOP, END_ID, STAGE_HEAD, layoutOf } from "./canvas-layout.ts";
import type {
  Box,
  CanvasLayout,
  LayoutOptions,
  PlacedEnd,
  PlacedStage,
} from "./canvas-layout.ts";

// Where a workflow's steps stand on its canvas, from core's diagram, left
// to right in blocks: every step drawn once, a few to a block; no two
// blocks overlapping, however the ways nest (an `if`'s ways, a guard whose
// short way stops beside a long one, a loop, a `try`'s recovery steps,
// inside a way too, a way with no steps); every card inside its block and
// every block inside the box the canvas fits; no line running through a
// block, turning back or bending at a corner; each way's port level with
// its row; a line into each block from what comes before it; and a way
// that stops goes on to nothing.

/** The End `layout` draws, which a test of one that goes on to it expects. */
const placedEnd = (layout: CanvasLayout): PlacedEnd => {
  if (layout.end === undefined) {
    throw new Error("No End is drawn.");
  }
  return layout.end;
};

const step = (
  id: string,
  kind = "wait",
  scopes: DiagramScope[] = []
): DiagramTask => ({
  id,
  pointer: `/steps/${id}`,
  kind,
  label: null,
  detail: null,
  guarded: false,
  app: null,
  scopes,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[],
  name: string | null = null
): DiagramScope => ({ kind, name, guarded: false, tasks });

const each = (id: string, tasks: DiagramTask[]) =>
  step(id, "forEach", [scope("each", tasks)]);

const ifElse = (id: string, yes: DiagramTask[], no: DiagramTask[]) =>
  step(id, "if", [scope("then", yes), scope("else", no)]);

const recovery = (id: string, tries: DiagramTask[], fails: DiagramTask[]) =>
  step(id, "try", [scope("try", tries), scope("catch", fails)]);

/** Every step of `tasks`, nested ones too, by ID. */
const idsOf = (tasks: readonly DiagramTask[]): string[] =>
  tasks.flatMap((task) => [
    task.id,
    ...task.scopes.flatMap(({ tasks: inner }) => idsOf(inner)),
  ]);

/** Whether `inner` stands wholly inside `outer`. */
const within = (inner: Box, outer: Box): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/** Whether `point` stands strictly inside `box`, off its edges. */
const inside = ([x, y]: [number, number], box: Box): boolean =>
  x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;

/** The numbers in `text`, in order. */
const numbers = (text: string) =>
  [...text.matchAll(/-?[\d.]+/gu)].map(([n]) => Number(n));

type Point = [number, number];

/** A stretch of a line: straight, or round a circle's `radius` about `centre`. */
interface Stretch {
  from: Point;
  to: Point;
  arc?: { centre: Point; radius: number; sweep: number };
}

/** The circle of `radius` an arc from `from` to `to` runs round, clockwise if `sweep` (its short way). */
const arcOf = (from: Point, to: Point, radius: number, sweep: number) => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const chord = Math.hypot(dx, dy);
  const off = Math.sqrt(Math.max(0, radius ** 2 - chord ** 2 / 4)) / chord;
  const side = sweep === 1 ? 1 : -1;
  const centre: Point = [
    (from[0] + to[0]) / 2 - dy * off * side,
    (from[1] + to[1]) / 2 + dx * off * side,
  ];
  return { centre, radius, sweep };
};

/** A path's stretches, those with some length: only straight lines and circles are known. */
const stretchesOf = (d: string): Stretch[] => {
  const stretches: Stretch[] = [];
  let from: Point = [0, 0];
  for (const match of d.matchAll(/(?<kind>[A-Z])(?<values>[^A-Z]*)/gu)) {
    const { kind = "", values = "" } = match.groups ?? {};
    const all = numbers(values);
    const to: Point = [all.at(-2) ?? 0, all.at(-1) ?? 0];
    if (!["M", "L", "A"].includes(kind)) {
      throw new Error(`${kind} is no line or circle`);
    }
    if (kind !== "M" && Math.hypot(to[0] - from[0], to[1] - from[1]) > 0.01) {
      stretches.push({
        from,
        to,
        ...(kind === "A"
          ? { arc: arcOf(from, to, all[0] ?? 0, all[4] ?? 0) }
          : {}),
      });
    }
    from = to;
  }
  return stretches;
};

/** Which way a stretch runs at `point` on it, as a unit step. */
const headingAt = ({ from, to, arc }: Stretch, point: Point): Point => {
  if (arc === undefined) {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    return [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
  }
  const side = arc.sweep === 1 ? 1 : -1;
  return [
    (-(point[1] - arc.centre[1]) / arc.radius) * side,
    ((point[0] - arc.centre[0]) / arc.radius) * side,
  ];
};

/** Points along a path, fifty to a stretch. */
const along = (d: string): Point[] =>
  stretchesOf(d).flatMap(({ from, to, arc }) =>
    Array.from({ length: 51 }, (_, index): Point => {
      const t = index / 50;
      const point: Point = [
        from[0] + (to[0] - from[0]) * t,
        from[1] + (to[1] - from[1]) * t,
      ];
      if (arc === undefined) {
        return point;
      }
      // Out from the middle of its circle, on to it.
      const { centre, radius } = arc;
      const [x, y] = [point[0] - centre[0], point[1] - centre[1]];
      const out = radius / Math.hypot(x, y);
      return [centre[0] + x * out, centre[1] + y * out];
    })
  );

/** How tall a block's header is: a way's first block has one, naming the way; no other block does. */
const headOf = ({ way, before, isBare }: PlacedStage): number =>
  !isBare && way !== null && before === null ? STAGE_HEAD : 0;

/** What's wrong with a layout, if anything, as words to compare. */
const faultsOf = (
  diagram: WorkflowDiagram,
  options?: LayoutOptions
): string[] => {
  const layout: CanvasLayout = layoutOf(diagram, options);
  const faults: string[] = [];
  const all = [
    layout.start,
    ...layout.stages,
    ...layout.loops,
    ...(layout.end === undefined ? [] : [{ id: END_ID, ...layout.end }]),
  ];
  const drawn = layout.cards.map(({ task }) => task.id).toSorted();
  if (drawn.join(",") !== idsOf(diagram.tasks).toSorted().join(",")) {
    faults.push(`drawn ${drawn.join(",")}`);
  }
  for (const [index, one] of all.entries()) {
    for (const other of all.slice(index + 1)) {
      if (
        one.x < other.x + other.width &&
        other.x < one.x + one.width &&
        one.y < other.y + other.height &&
        other.y < one.y + one.height
      ) {
        faults.push(`${one.id} overlaps ${other.id}`);
      }
    }
  }
  const bounds: Box = {
    x: layout.bounds.left,
    y: layout.bounds.top,
    width: layout.bounds.right - layout.bounds.left,
    height: layout.bounds.bottom - layout.bounds.top,
  };
  for (const stage of all) {
    if (!within(stage, bounds)) {
      faults.push(`${stage.id} out of bounds`);
    }
  }
  const drawnOn = [
    ...layout.cards.map(({ task, ...box }) => ({ id: task.id, ...box })),
    ...layout.groups.map(({ step: id, ...box }) => ({ id, ...box })),
    ...layout.adds.map(({ after: id, ...box }) => ({ id, ...box })),
  ];
  for (const box of drawnOn) {
    if (
      !layout.stages.some((stage) =>
        within(box, { ...stage, y: stage.y + headOf(stage) })
      )
    ) {
      faults.push(`${box.id} outside its block`);
    }
  }
  for (const { id, d } of layout.lines) {
    for (const point of along(d)) {
      const through = all.find((stage) => inside(point, stage));
      if (through !== undefined) {
        faults.push(`${id} runs through ${through.id}`);
        break;
      }
    }
  }
  return faults;
};

/** The least a line's turn may measure from its middle. */
const WIDE_TURN = 24;

/** What's wrong with how each line of `diagram` runs, if anything. */
const bends = (diagram: WorkflowDiagram): string[] => {
  const { lines, loops, ports, stages, cards, start, end } = layoutOf(diagram);
  const entries: Point[] = [
    // A way's first block by its header, any other level with the middle
    // of its first card.
    ...stages.flatMap((stage): Point[] => {
      if (headOf(stage) > 0) {
        return [[stage.x, stage.y + STAGE_HEAD / 2]];
      }
      const card = cards.find(({ task }) => task.id === stage.id);
      return card === undefined ? [] : [[stage.x, card.y + card.height / 2]];
    }),
    // What starts it goes on to the first step itself.
    ...stages
      .slice(0, 1)
      .map(({ x }): Point => [x, start.y + start.height / 2]),
    ...loops.map(({ x, y, height }): Point => [x, y + height / 2]),
    ...(end === undefined ? [] : [[end.port.x, end.port.y] satisfies Point]),
  ];
  return lines.flatMap(({ id, d }) => {
    const stretches = stretchesOf(d);
    const [first] = stretches;
    const last = stretches.at(-1);
    if (
      first === undefined ||
      last === undefined ||
      !ports.some(({ x, y }) => x === first.from[0] && y === first.from[1]) ||
      !entries.some(
        ([x, y]) => x - ARROW_STOP === last.to[0] && y === last.to[1]
      )
    ) {
      return [`${id} doesn't join a port to a block`];
    }
    const faults: string[] = [];
    let heading: Point = [1, 0];
    for (const stretch of stretches) {
      const starts = headingAt(stretch, stretch.from);
      if (Math.hypot(starts[0] - heading[0], starts[1] - heading[1]) > 0.01) {
        faults.push(`${id} bends at a corner`);
      }
      if (stretch.to[0] < stretch.from[0] - 0.01) {
        faults.push(`${id} turns back`);
      }
      if (stretch.arc !== undefined && stretch.arc.radius < WIDE_TURN) {
        faults.push(`${id} turns sharply`);
      }
      heading = headingAt(stretch, stretch.to);
    }
    const turns = stretches.flatMap(({ arc }) => arc?.radius ?? []);
    if (turns.some((radius, at) => at % 2 === 1 && radius !== turns[at - 1])) {
      faults.push(`${id} turns out tighter or wider than in`);
    }
    // Its arrowhead sits on a level run.
    if (last.arc !== undefined || last.to[0] - last.from[0] < 6) {
      faults.push(`${id} ends on a curve`);
    }
    return faults;
  });
};

/** The least between two lines that go to different places. */
const CLEAR_OF = 28;

/** Which lines to different places cross or run close beside each other. */
const tangles = (diagram: WorkflowDiagram, options?: LayoutOptions) => {
  const { lines } = layoutOf(diagram, options);
  const points = new Map(lines.map(({ id, d }) => [id, along(d)]));
  return lines.flatMap((one, index) =>
    lines
      .slice(index + 1)
      .filter(
        (other) =>
          other.to !== one.to &&
          (points.get(one.id) ?? []).some(([x, y]) =>
            (points.get(other.id) ?? []).some(
              ([ox, oy]) => Math.hypot(ox - x, oy - y) < CLEAR_OF
            )
          )
      )
      .map((other) => `${one.id} by ${other.id}`)
  );
};

const shapes: Record<string, WorkflowDiagram> = {
  "ways side by side": {
    tasks: [ifElse("route", [step("ada")], [step("other")]), step("finish")],
  },
  // A tall way that stops, beside a long one with a branching step low in it.
  "a guard beside a long way": {
    tasks: [
      ifElse(
        "check",
        [
          each("loop", [step("l1"), step("l2"), step("l3")]),
          step("no", "raise"),
        ],
        [step("w1"), step("w2"), ifElse("inner", [step("i1")], [step("i2")])]
      ),
      step("after"),
    ],
  },
  "nested ways and a loop": {
    tasks: [
      ifElse(
        "outer",
        [ifElse("a", [step("a1")], [step("a2")]), each("each", [step("e1")])],
        [step("b1")]
      ),
      step("done"),
    ],
  },
  "recovery inside a way": {
    tasks: [
      ifElse(
        "route",
        [
          recovery(
            "send",
            [step("post")],
            [step("tell"), step("stop", "raise")]
          ),
        ],
        [step("skip")]
      ),
      step("file"),
    ],
  },
  "two recovery lanes, one after the other": {
    tasks: [
      recovery(
        "try1",
        [step("t1")],
        [step("c1"), step("c2"), step("c3"), step("stop", "raise")]
      ),
      recovery("try2", [step("t2")], [step("c4")]),
      step("after"),
    ],
  },
  "a way with no steps, under a tall way": {
    tasks: [
      step("route", "if", [
        scope("then", [step("one"), step("two"), step("three")], "Tall"),
        scope("then", [], "Short"),
        scope("else", [step("other")]),
      ]),
      step("finish"),
    ],
  },
  "a way that stops, beside one with no steps": {
    tasks: [ifElse("route", [step("stop", "raise")], [])],
  },
  "two ways with no steps, low on a tall block": {
    tasks: [
      step("one"),
      step("two"),
      step("three"),
      ifElse("route", [], []),
      step("finish"),
    ],
  },
  "a way with no steps over a short one, from low on a tall block": {
    tasks: [
      step("one"),
      step("two"),
      step("three"),
      step("four"),
      ifElse("route", [], [step("recall")]),
    ],
  },
  "a short way over one with no steps, from low on a tall block": {
    tasks: [
      step("one"),
      step("two"),
      step("three"),
      step("four"),
      ifElse("route", [step("recall")], []),
    ],
  },
  "five ways up and down, from a tall block": {
    tasks: [
      step("one"),
      step("two"),
      step("three"),
      step("four"),
      step("route", "if", [
        scope("then", [], "Short"),
        scope("then", [step("ada")], "One"),
        scope("then", [step("bo"), step("cy"), step("di")], "Three"),
        scope("then", [step("ed"), step("flo")], "Two"),
        scope("else", [step("gus")]),
      ]),
      step("finish"),
    ],
  },
  "two ways with no steps, straight to the End": {
    tasks: [step("one"), ifElse("route", [], [])],
  },
  "two short ways, from low on a tall block": {
    tasks: [
      step("one"),
      step("two"),
      step("three"),
      step("four"),
      ifElse("route", [step("ada")], [step("bo"), step("cy")]),
      step("finish"),
    ],
  },
  "ways that end the workflow, nested three deep": {
    tasks: [
      ifElse(
        "a",
        [ifElse("b", [ifElse("c", [step("c1")], [step("c2")])], [])],
        [step("a2")]
      ),
    ],
  },
};

/** A branch only its own condition runs, each way of which ends the run. */
const guardedStops: DiagramTask = {
  ...ifElse("route", [step("one", "end")], [step("two", "raise")]),
  guarded: true,
};
const guardedOutcomes: DiagramTask = {
  ...step("route", "if", [
    scope("then", [step("one", "end")], "One"),
    scope("else", [step("two", "end")]),
  ]),
  guarded: true,
};
const threeSteps = [step("a"), step("b"), step("c")];

/** Those, first or low in a block, on a way, straight to the End or on to a step. */
const skippable: Record<string, WorkflowDiagram> = {
  "a skipped branch, to the End": { tasks: [guardedStops] },
  "a skipped branch, to a step": { tasks: [guardedStops, step("last")] },
  "a skipped branch, low in a block": {
    tasks: [...threeSteps, guardedStops, step("last")],
  },
  "a skipped branch, on a way": {
    tasks: [ifElse("outer", [guardedStops], [step("other")]), step("last")],
  },
  "a skipped choice, to the End": { tasks: [guardedOutcomes] },
  "a skipped choice, low in a block": {
    tasks: [...threeSteps, guardedOutcomes, step("last")],
  },
};
Object.assign(shapes, skippable);

/** How far each line into the End climbs, the first way's first. */
const climbs = (tasks: DiagramTask[], options: LayoutOptions) => {
  const layout = layoutOf({ tasks }, options);
  const end = placedEnd(layout);
  return layout.lines
    .filter(({ to }) => to === END_ID)
    .map(({ d }) => {
      const levels = along(d).map(([, y]) => y);
      return [
        Math.max(...levels) - end.port.y,
        end.port.y - Math.min(...levels),
      ];
    });
};

/** What is drawn of `task`: its cards, the rules on rows, and each row by its step and way. */
const rowsOf = (task: DiagramTask) => {
  const { branches, cards, rules } = layoutOf({ tasks: [task] });
  return {
    cards: cards.map(({ task: { id } }) => id),
    rules: rules.map(({ key }) => key),
    rows: branches.map(({ step: on, scope: way }) => [
      on,
      way?.name ?? way?.kind,
    ]),
  };
};

/** Which of `tasks` stand on cards of their own, whether each is level with its way, and what is wrong with how they stand. */
const standsOf = (tasks: DiagramTask[], options: LayoutOptions = {}) => {
  const { stages, branches, cards, lines } = layoutOf({ tasks }, options);
  const middleOf = (id: string) => {
    const card = cards.find(({ task }) => task.id === id);
    return card === undefined ? undefined : card.y + card.height / 2;
  };
  return {
    bare: stages.filter(({ isBare }) => isBare).map(({ id }) => id),
    blocks: stages
      .filter(({ isBare }) => !isBare)
      .map(({ id, last }) => [id, last]),
    level: branches.every(({ port, scope: way }) =>
      (way?.tasks ?? []).every(({ id }) => middleOf(id) === port.y)
    ),
    entered: stages
      .filter(({ isBare, way }) => isBare && way !== null)
      .every(({ id }) =>
        lines.some(
          ({ to, d }) =>
            to === id && d.endsWith(` ${String(middleOf(id) ?? "")}`)
        )
      ),
    overlaps: stages.flatMap((one, index) =>
      stages
        .slice(index + 1)
        .filter(
          (other) =>
            one.x < other.x + other.width &&
            other.x < one.x + one.width &&
            one.y < other.y + other.height &&
            other.y < one.y + one.height
        )
        .map(({ id }) => `${one.id} ${id}`)
    ),
    tangled: tangles({ tasks }, options),
  };
};

/** How tall a branch's own card, the rule on its Yes and that row stand, and whether its line leaves level with it. */
const yesOf = (tall: string[]) => {
  const { cards, rules, branches } = layoutOf(
    { tasks: [ifElse("route", [step("ada")], [step("other")])] },
    { tall: new Set(tall) }
  );
  const [rule] = rules;
  const [yes] = branches;
  return {
    card: cards[0]?.height,
    rule: rule?.height ?? 0,
    row: yes?.height ?? 0,
    level: rule !== undefined && rule.y + rule.height / 2 === yes?.port.y,
  };
};

describe("a workflow's canvas layout", () => {
  it("draws every step once on a block, no two blocks overlapping, no line through a block, all in the box the canvas fits, read or edited", () => {
    expect(
      Object.fromEntries(
        Object.entries(shapes).map(([name, diagram]) => [
          name,
          [...faultsOf(diagram), ...faultsOf(diagram, { adding: true })],
        ])
      )
    ).toStrictEqual(
      Object.fromEntries(Object.keys(shapes).map((name) => [name, []]))
    );
  });

  it("reads left to right: a branching step closes its stage, its ways stand to its right, what follows them to the right of them all", () => {
    const { stages } = layoutOf({
      tasks: [
        step("first"),
        step("second"),
        ifElse("route", [step("ada")], [step("other")]),
        step("finish"),
      ],
    });
    const of = (id: string) => stages.find((stage) => stage.last === id);
    const [first, ada, other, finish] = [
      of("route"),
      of("ada"),
      of("other"),
      of("finish"),
    ];

    expect({
      stages: stages.map(({ id, last }) => `${id}…${last ?? ""}`),
      waysRight:
        first !== undefined &&
        ada !== undefined &&
        other !== undefined &&
        ada.x > first.x + first.width &&
        ada.x === other.x &&
        other.y > ada.y + ada.height,
      finishRight:
        finish !== undefined &&
        ada !== undefined &&
        finish.x > ada.x + ada.width &&
        finish.y === first?.y,
      ways: stages.map(({ way }) => way?.scope.kind ?? null),
    }).toStrictEqual({
      // The steps before the branching step share its stage.
      stages: ["first…route", "ada…ada", "other…other", "finish…finish"],
      waysRight: true,
      finishRight: true,
      ways: [null, "then", "else", null],
    });
  });

  it("groups steps that follow each other a few to a block, a new one past five or once one branches", () => {
    const { stages, cards } = layoutOf({
      tasks: [
        step("a"),
        step("ask", "decide"),
        step("reply", "waitForEvent"),
        step("b"),
        step("c"),
        step("d"),
        ifElse("approved", [step("yes")], []),
        step("e"),
      ],
    });
    expect(
      stages.map(({ id, before }) => [
        before?.id ?? null,
        ...cards.filter(({ stage }) => stage === id).map(({ task }) => task.id),
      ])
    ).toStrictEqual([
      [null, "a", "ask", "reply", "b", "c"],
      ["c", "d", "approved"],
      [null, "yes"],
      ["approved", "e"],
    ]);
  });

  it("ends a loop's steps in its next item, every way they end by, and goes on past the loop by a way of its own", () => {
    const { lines, loops, branches } = layoutOf({
      tasks: [each("loop", [ifElse("odd", [step("flag")], [])]), step("after")],
    });
    expect({
      loops: loops.map(({ step: id }) => id),
      ways: branches
        .filter(({ step: id }) => id === "loop")
        .map(({ scope: way }) => way?.kind ?? null),
      into: lines
        .filter(({ from }) => from !== "__start__")
        .map(({ from, to, way }) => [from, to, way]),
    }).toStrictEqual({
      loops: ["loop"],
      ways: ["each", null],
      into: [
        ["loop", "odd", "loop/0"],
        ["odd", "flag", "odd/0"],
        ["flag", "loop/next", null],
        ["odd", "loop/next", "odd/1"],
        ["loop", "after", "loop/1"],
        ["after", END_ID, null],
      ],
    });
  });

  it("puts each way's port level with its row on the block's right edge", () => {
    const { branches, stages } = layoutOf({
      tasks: [
        step("route", "if", [
          scope("then", [step("billing")], "Billing"),
          scope("then", [step("support")], "Support"),
          scope("else", []),
        ]),
        step("finish"),
      ],
    });
    const [stage] = stages;
    expect(
      branches.map(
        ({ port, y, height, x, width }) =>
          port.y === y + height / 2 &&
          port.x === x + width &&
          port.x === (stage?.x ?? 0) + (stage?.width ?? 0)
      )
    ).toStrictEqual([true, true, true]);
  });

  it("never crosses two lines that go to different places, nor runs one close beside the other", () => {
    expect(
      Object.fromEntries(
        Object.entries(shapes).map(([name, diagram]) => [
          name,
          [...tangles(diagram), ...tangles(diagram, { adding: true })],
        ])
      )
    ).toStrictEqual(
      Object.fromEntries(Object.keys(shapes).map((name) => [name, []]))
    );
  });

  it("runs every line from a port to a block straight or round wide circles, as wide in as out, never back and with no corner, its arrowhead on a level run just short of the block", () => {
    expect(
      Object.fromEntries(
        Object.entries(shapes).map(([name, diagram]) => [name, bends(diagram)])
      )
    ).toStrictEqual(
      Object.fromEntries(Object.keys(shapes).map((name) => [name, []]))
    );
  });

  it("joins each stage from what comes before it, a way with no steps straight on to what follows, and a way that stops to nothing", () => {
    const { stages, lines } = layoutOf({
      tasks: [
        ifElse("route", [step("only")], []),
        recovery("send", [step("post")], [step("stop", "raise")]),
        step("finish"),
      ],
    });
    /** How many lines end on the left edge of the stage that holds `id`. */
    const into = (id: string) => {
      const stage = stages.find(
        ({ id: first, last }) => first === id || last === id
      );
      return stage === undefined
        ? -1
        : lines.filter(({ d }) => {
            const [x, y] = stretchesOf(d).at(-1)?.to ?? [0, 0];
            return (
              x === stage.x - ARROW_STOP &&
              y > stage.y &&
              y < stage.y + stage.height
            );
          }).length;
    };

    expect(
      Object.fromEntries(
        ["route", "only", "send", "post", "stop", "finish"].map((id) => [
          id,
          into(id),
        ])
      )
    ).toStrictEqual({
      // `route` from what starts it; `send` from `only` and from the way
      // with no steps; `finish` from `post` alone, as the recovery stops.
      route: 1,
      only: 1,
      send: 2,
      post: 1,
      stop: 1,
      finish: 1,
    });
  });

  it("goes on after a way whose last step raises only if its condition holds, and stops a way whose raise always runs", () => {
    const guardedRaise = { ...step("maybe", "raise"), guarded: true };
    const { stages, cards, lines } = layoutOf({
      tasks: [
        ifElse("check", [step("note"), guardedRaise], [step("other")]),
        ifElse("again", [step("halt", "raise")], [step("keep")]),
        step("file"),
      ],
    });
    // Level with the middle of its first card: no way names it.
    const into = (id: string) => {
      const stage = stages.find(({ id: first }) => first === id);
      const card = cards.find(({ task }) => task.id === id);
      return lines.filter(({ d }) =>
        d.endsWith(
          ` ${String((stage?.x ?? 0) - ARROW_STOP)} ${String((card?.y ?? 0) + (card?.height ?? 0) / 2)}`
        )
      ).length;
    };

    const early = layoutOf({
      tasks: [
        ifElse("check", [step("enough", "end")], [step("sum", "value")]),
        step("file"),
      ],
    });

    expect({
      again: into("again"),
      file: into("file"),
      early: early.lines
        .filter(({ to }) => to === "file")
        .map(({ from }) => from),
    }).toStrictEqual({
      // From `maybe` (skipped when its condition is false) and from `other`.
      again: 2,
      // From `keep` alone: `halt` always ends the run.
      file: 1,
      // From `sum` alone: `enough` finishes the run.
      early: ["sum"],
    });
  });

  it("ends at the End, past everything, which every way that goes on joins, and joins what starts it straight to the End when there are no steps", () => {
    const layout = layoutOf({
      tasks: [
        ifElse("route", [step("ada")], [step("stop", "raise")]),
        step("finish"),
      ],
    });
    const last = layout.stages.find(({ last: id }) => id === "finish");
    const intoEnd = layout.lines.filter(({ to }) => to === END_ID);
    const empty = layoutOf({ tasks: [] });

    expect({
      right: placedEnd(layout).x > (last?.x ?? 0) + (last?.width ?? 0),
      intoEnd: intoEnd.map(({ from, to }) => [from, to]),
      bounds:
        layout.bounds.right === placedEnd(layout).x + placedEnd(layout).width,
      empty: empty.lines.map(({ from, to }) => [from, to]),
      emptyInsert: empty.inserts.map(({ at }) => at),
      emptyFaults: faultsOf({ tasks: [] }),
    }).toStrictEqual({
      right: true,
      intoEnd: [["finish", END_ID]],
      bounds: true,
      empty: [["__start__", END_ID]],
      emptyInsert: [{ step: null, path: "steps", index: 0 }],
      emptyFaults: [],
    });
  });

  it("stands the End level with the first way into it, which goes straight on, and the others join from under it", () => {
    const five = ["a", "b", "c", "d", "e"].map((id) => step(id));
    const flows: Record<string, DiagramTask[]> = {
      "one step": [step("only")],
      "a block of five": five,
      "a step after a branch": [ifElse("route", [], []), step("last")],
      "a way beside one that stops": [
        ifElse("route", [step("stop", "raise")], []),
      ],
      "a loop": [each("loop", [step("ada")])],
      "two ways, one with no steps": [ifElse("route", [step("ada")], [])],
      "two ways with none, low in a block": [
        ...five.slice(1),
        ifElse("route", [], []),
      ],
      "no steps": [],
    };
    const seen = Object.entries(flows).flatMap(([name, tasks]) =>
      [{}, { adding: true }, { tall: new Set(["only", "e", "last"]) }].map(
        (options) => {
          const [first, ...rest] = climbs(tasks, options);
          return [
            name,
            first,
            rest.every(([under = 0, over]) => under > 0 && over === 0),
          ];
        }
      )
    );

    expect(seen).toStrictEqual(
      Object.keys(flows).flatMap((name) =>
        Array.from({ length: 3 }, () => [name, [0, 0], true])
      )
    );
  });

  it("stands what starts it level with the first step, as large as the End, and goes straight on to it", () => {
    const flows: Record<string, DiagramTask[]> = {
      "a step": [step("only"), step("next")],
      "a branch": [ifElse("only", [step("ada")], [])],
      "one under a condition": [{ ...step("only"), guarded: true }],
      "no steps": [],
    };
    const seen = Object.entries(flows).flatMap(([name, tasks]) =>
      [{}, { adding: true }, { tall: new Set(["only"]) }].map((options) => {
        const layout = layoutOf({ tasks }, options);
        const { start, cards, lines } = layout;
        const end = placedEnd(layout);
        const to = cards[0] ?? end;
        const line = lines.find(({ from }) => from === start.id);
        return [
          name,
          start.width === end.width && start.height === end.height,
          start.y + start.height / 2 - (to.y + to.height / 2),
          stretchesOf(line?.d ?? "").every(
            ({ from, to: on }) => from[1] === on[1]
          ),
        ];
      })
    );

    expect(seen).toStrictEqual(
      Object.keys(flows).flatMap((name) =>
        Array.from({ length: 3 }, () => [name, true, 0, true])
      )
    );
  });

  it("goes on to nothing from a step that always raises", () => {
    const { lines, adds } = layoutOf(
      { tasks: [step("look"), step("halt", "raise")] },
      { adding: true }
    );
    expect({
      // From what starts it, and nothing on to the End.
      lines: lines.map(({ from, to }) => [from, to]),
      adds,
    }).toStrictEqual({ lines: [["__start__", "look"]], adds: [] });
  });

  it("goes on to nothing past a stop, in its block or the next, nor past a branch whose every way stops, and keeps the steps after it to put right", () => {
    const stop = (id: string) => step(id, "raise");
    const four = ["a", "b", "c", "d"].map((id) => step(id));
    const lists: Record<string, DiagramTask[]> = {
      "in its block": [step("look"), stop("halt"), step("rest")],
      "on to the next block": [...four, stop("halt"), step("rest")],
      "on to a branch": [
        step("look"),
        stop("halt"),
        ifElse("route", [step("ada")], []),
        step("rest"),
      ],
      "a branch that always stops": [
        ifElse("route", [stop("one")], [stop("two")]),
        step("rest"),
      ],
      "inside a way": [
        ifElse("route", [stop("halt"), step("rest")], []),
        step("last"),
      ],
      "caught by its try": [
        recovery("route", [stop("halt"), step("rest")], [step("ada")]),
        step("last"),
      ],
      "only if its condition holds": [
        { ...stop("halt"), guarded: true },
        step("last"),
      ],
    };
    const read = Object.entries(lists).map(([name, tasks]) => {
      const { cards, lines, adds, gaps } = layoutOf(
        { tasks },
        { adding: true }
      );
      return [
        name,
        {
          drawn: cards.length === idsOf(tasks).length,
          on: lines.map(({ from, to }) => `${from} > ${to}`),
          adds: adds.map(({ after }) => after),
          between: gaps.map(({ id }) => id),
        },
      ];
    });

    expect(Object.fromEntries(read)).toStrictEqual({
      "in its block": {
        drawn: true,
        on: ["__start__ > look"],
        adds: [],
        between: ["halt:gap"],
      },
      "on to the next block": {
        drawn: true,
        on: ["__start__ > a"],
        adds: [],
        between: ["b:gap", "c:gap", "d:gap", "halt:gap"],
      },
      // How the branch itself goes stays to be read; nothing goes on from it.
      "on to a branch": {
        drawn: true,
        on: ["__start__ > look", "look > ada"],
        adds: ["ada"],
        between: ["halt:gap"],
      },
      "a branch that always stops": {
        drawn: true,
        on: ["__start__ > route", "route > one", "route > two"],
        adds: [],
        between: [],
      },
      "inside a way": {
        drawn: true,
        on: [
          "__start__ > route",
          "route > halt",
          "route > last",
          "last > __end__",
        ],
        adds: ["last"],
        between: [],
      },
      "caught by its try": {
        drawn: true,
        on: [
          "__start__ > route",
          "route > halt",
          "route > ada",
          "ada > last",
          "last > __end__",
        ],
        adds: ["ada", "last"],
        between: [],
      },
      "only if its condition holds": {
        drawn: true,
        on: ["__start__ > halt", "halt > __end__"],
        adds: ["last"],
        between: ["last:gap"],
      },
    });
  });

  it("shows every way on from a branching step, one with no steps straight on from its own port: the ways it has, and the one the run takes that it has no steps for", () => {
    const layout = layoutOf({
      tasks: [
        step("check", "if", [scope("then", [step("only")])]),
        step("guard", "try", [scope("try", [step("call")])]),
        each("loop", []),
      ],
    });
    const quiet = new Map(
      layout.lines.filter(({ bypass }) => bypass).map((line) => [line.id, line])
    );
    expect({
      ways: layout.branches.map(({ step: id, scope: way, add }) => [
        id,
        way?.kind ?? null,
        add?.path ?? null,
      ]),
      quiet: [...quiet.values()].map(({ from, to }) => [from, to]),
    }).toStrictEqual({
      ways: [
        ["check", "then", null],
        ["check", "else", "else"],
        ["guard", "try", null],
        ["guard", "catch", "catch/do"],
        ["loop", "each", "do"],
        // Once it is done: no list to add a step to.
        ["loop", null, null],
      ],
      quiet: [
        ["check", "guard"],
        ["guard", "loop"],
        ["loop", END_ID],
      ],
    });
  });

  it("goes straight on where no way has steps, with nothing to pass", () => {
    const { lines, stages } = layoutOf({
      tasks: [ifElse("route", [], []), step("finish")],
    });
    const [route, finish] = stages;
    const on = lines.filter(({ to }) => to === "finish");
    expect({
      beside:
        (finish?.x ?? 0) - (route?.x ?? 0) - (route?.width ?? 0) < 150 &&
        finish?.y === route?.y,
      // One sweep each, then the run they share.
      turns: on.map(
        ({ d }) => stretchesOf(d).filter(({ arc }) => arc !== undefined).length
      ),
    }).toStrictEqual({ beside: true, turns: [2, 2] });
  });

  it("puts a step added on a line where that line enters: before the block, after a branch once its ways meet, and at the end of a way that ends in one", () => {
    const layout = layoutOf(
      {
        tasks: [
          step("first"),
          ifElse(
            "route",
            [ifElse("inner", [step("ada")], [step("eve")])],
            [step("bob")]
          ),
          step("finish"),
        ],
      },
      { adding: true }
    );
    expect(
      layout.inserts.map(({ at, lines: on }) => [at.path, at.index, on.length])
    ).toStrictEqual([
      // What starts it, into the first block; each way's port, into its first step.
      ["steps", 0, 1],
      ["then", 0, 1],
      ["then", 0, 1],
      ["else", 0, 1],
      ["else", 0, 1],
      // After `inner`, still on route's way, on either line; then where all meet.
      ["then", 1, 1],
      ["then", 1, 1],
      ["steps", 2, 3],
      // From `finish` into the End.
      ["steps", 3, 1],
    ]);
    // Each on a line it is for.
    const off = layout.inserts.filter(
      ({ x, y, lines: on }) =>
        !on.every((id) =>
          along(layout.lines.find((line) => line.id === id)?.d ?? "").some(
            ([px, py]) => Math.hypot(px - x, py - y) < 2
          )
        )
    );
    expect(off).toStrictEqual([]);
  });

  it("keeps a gap between two cards of a block, where a step goes between them, only while editing", () => {
    const diagram = { tasks: [step("one"), step("two"), step("three")] };

    expect({
      reading: layoutOf(diagram).gaps.length,
      editing: layoutOf(diagram, { adding: true }).gaps.map(
        ({ at }) => at.index
      ),
    }).toStrictEqual({ reading: 0, editing: [1, 2] });
  });

  it("ends each block that doesn't branch in a row that adds a step, and gives a way with no steps its place for one, only while editing", () => {
    const diagram: WorkflowDiagram = {
      tasks: [
        step("route", "if", [scope("then", [step("ada")])]),
        step("finish"),
      ],
    };
    const editing = layoutOf(diagram, { adding: true });
    expect({
      reading: layoutOf(diagram).adds.length,
      editing: editing.adds.map(({ after, at }) => [after, at]),
      way: editing.branches.map(({ add }) => add),
    }).toStrictEqual({
      reading: 0,
      editing: [
        ["ada", { step: "/steps/route", path: "then", index: 1 }],
        ["finish", { step: null, path: "steps", index: 2 }],
      ],
      way: [null, { step: "/steps/route", path: "else", index: 0 }],
    });
  });

  it("stands the row that adds a step as far from its block's foot as from its sides, as a card stands", () => {
    const insets = Object.values(shapes).flatMap((diagram) => {
      const { adds, cards, stages } = layoutOf(diagram, { adding: true });
      return adds.map((add) => {
        const block = stages.find(({ last }) => last === add.after);
        const card = cards.find(({ task }) => task.id === add.after);
        if (block === undefined || card === undefined) {
          throw new Error(`No block ends in ${add.after}`);
        }
        const inset = card.x - block.x;
        return {
          left: add.x - block.x - inset,
          right: block.x + block.width - (add.x + add.width) - inset,
          foot: block.y + block.height - (add.y + add.height) - inset,
        };
      });
    });

    expect(insets.length).toBeGreaterThan(0);
    expect(insets).toStrictEqual(
      insets.map(() => ({ left: 0, right: 0, foot: 0 }))
    );
  });

  it("gives the steps that say more a taller card, and nothing else moves in their row", () => {
    const diagram = { tasks: [step("ask", "generate"), step("next")] };
    const plain = layoutOf(diagram).cards;
    const said = layoutOf(diagram, { tall: new Set(["ask"]) }).cards;
    const grown = (said[0]?.height ?? 0) - (plain[0]?.height ?? 0);
    expect(grown).toBeGreaterThan(0);
    expect((said[1]?.y ?? 0) - (plain[1]?.y ?? 0)).toBe(grown);
  });

  it("gives a Yes with a long rule a taller row, its step's own card no taller", () => {
    const [short, long] = [yesOf([]), yesOf(["route/path"])];
    const grown = long.rule - short.rule;

    expect(grown).toBeGreaterThan(0);
    expect(long).toStrictEqual({
      card: short.card,
      rule: short.rule + grown,
      row: short.row + grown,
      level: true,
    });
  });

  it("draws a choice between named paths as one card, each path a row, and only where nothing of it goes undrawn", () => {
    const named = (
      id: string,
      name: string | null,
      no: DiagramTask[]
    ): DiagramTask =>
      step(id, "if", [
        scope("then", [step(`${id}Done`, "end")], name),
        scope("else", no),
      ]);
    const last = named("second", "Second", [step("other", "end")]);
    const nested = {
      cards: ["first", "firstDone", "second", "secondDone", "other"],
    };

    expect({
      choice: rowsOf(named("first", "First", [last])),
      unnamed: rowsOf(named("first", null, [last])),
      "then an unnamed one": rowsOf(
        named("first", "First", [named("second", null, [step("other", "end")])])
      ),
      "with a condition of its own": rowsOf(
        named("first", "First", [{ ...last, guarded: true }])
      ),
      "with more beside it": rowsOf(
        named("first", "First", [last, step("more")])
      ).rules,
    }).toMatchObject({
      choice: {
        cards: ["first", "firstDone", "secondDone", "other"],
        rules: ["first/path", "second"],
        rows: [
          ["first", "First"],
          ["first", "Second"],
          ["first", "else"],
        ],
      },
      // A Yes has its rule on its row too, each on its own card.
      unnamed: { ...nested, rules: ["first/path", "second/path"] },
      "then an unnamed one": {
        ...nested,
        rules: ["first/path", "second/path"],
      },
      // Two choices, each with a first path of its own.
      "with a condition of its own": {
        ...nested,
        rules: ["first/path", "second/path"],
      },
      "with more beside it": ["first/path", "second/path"],
    });
  });

  it("runs a level line from each rule of a choice to its outcome's own card, and keeps the block of a path that does more", () => {
    const named = (
      id: string,
      yes: DiagramTask[],
      no: DiagramTask[]
    ): DiagramTask =>
      step(id, "if", [scope("then", yes, id), scope("else", no)]);
    const choice = named(
      "first",
      [step("one", "end")],
      [
        named(
          "second",
          [step("two", "raise")],
          [named("third", [step("three", "end")], [step("rest", "end")])]
        ),
      ]
    );
    const more = named(
      "first",
      [step("look"), step("one", "end")],
      [named("second", [step("two", "end")], [step("rest", "end")])]
    );
    const clear = { entered: true, overlaps: [], tangled: [] };

    expect({
      alone: standsOf([choice], { adding: true }),
      after: standsOf([step("look"), choice]),
      more: standsOf([more], { adding: true }),
    }).toStrictEqual({
      alone: {
        ...clear,
        bare: ["one", "two", "three", "rest"],
        blocks: [["first", "first"]],
        level: true,
      },
      // In one block with the step before it, as any that branches.
      after: {
        ...clear,
        bare: ["one", "two", "three", "rest"],
        blocks: [["look", "first"]],
        level: true,
      },
      more: {
        ...clear,
        bare: ["two", "rest"],
        blocks: [
          ["first", "first"],
          ["look", "one"],
        ],
        level: false,
      },
    });
  });

  it("keeps a row to add a path before the way none leads to, Otherwise or No, with every line clear", () => {
    const options = { adding: true, pathing: true };
    const named = step("route", "if", [
      scope("then", [step("one", "end")], "One"),
      scope("else", [step("rest", "end")]),
    ]);
    const plain = ifElse("route", [step("ada")], [step("other")]);
    const read = [named, plain].map((task) => {
      const { addPaths, branches } = layoutOf({ tasks: [task] }, options);
      const rows = [
        ...branches.map(({ y, scope: way }) => ({ y, is: way?.kind })),
        ...addPaths.map(({ y }) => ({ y, is: "add" })),
      ].toSorted((one, other) => one.y - other.y);
      return [rows.map(({ is }) => is), tangles({ tasks: [task] }, options)];
    });

    expect(read).toStrictEqual([
      [["then", "add", "else"], []],
      [["then", "add", "else"], []],
    ]);
  });

  it("goes on past a branch its own condition may skip though its every way stops, to the End or the step after it, from its own card", () => {
    const read = Object.entries(skippable).map(([name, diagram]) => {
      const { cards, end, lines, ports } = layoutOf(diagram);
      const card = cards.find(({ task }) => task.id === "route");
      const middle = (card?.y ?? 0) + (card?.height ?? 0) / 2;
      const past = lines.filter(
        ({ id, way }) =>
          way === null &&
          ports.some((port) => port.id === id && port.y === middle)
      );
      return [
        name,
        {
          end: end !== undefined,
          past: past
            .filter(({ from }) => from !== "__start__")
            .map(({ to, bypass }) => [to, bypass]),
        },
      ];
    });
    const stopped = layoutOf({
      tasks: [step("halt", "raise"), guardedStops, step("last")],
    });

    expect({
      ...Object.fromEntries(read),
      "past a stop": stopped.lines.filter(({ to }) => to === "last"),
    }).toStrictEqual({
      "a skipped branch, to the End": { end: true, past: [[END_ID, true]] },
      "a skipped branch, to a step": { end: true, past: [["last", true]] },
      "a skipped branch, low in a block": {
        end: true,
        past: [["last", true]],
      },
      "a skipped branch, on a way": { end: true, past: [["last", true]] },
      "a skipped choice, to the End": { end: true, past: [[END_ID, true]] },
      "a skipped choice, low in a block": {
        end: true,
        past: [["last", true]],
      },
      "past a stop": [],
    });
  });

  it("draws no End where every way stops before it, and keeps the drawing to its steps", () => {
    const layout = layoutOf({
      tasks: [ifElse("route", [step("one", "end")], [step("two", "end")])],
    });
    const { bounds, cards, lines, stages, start } = layout;
    const right = Math.max(
      ...[start, ...stages, ...cards].map(({ x, width }) => x + width)
    );
    expect({
      end: layout.end,
      into: lines.filter(({ to }) => to === END_ID),
      tight: bounds.right === Math.max(288, right),
    }).toStrictEqual({ end: undefined, into: [], tight: true });
  });
});

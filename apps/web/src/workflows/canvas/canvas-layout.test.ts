import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { describe, expect, it } from "vite-plus/test";

import { ARROW_STOP, END_ID, layoutOf } from "./canvas-layout.ts";
import type { Box, CanvasLayout, LayoutOptions } from "./canvas-layout.ts";

// Where a workflow's steps stand on its canvas, from core's diagram, left
// to right in stages: every step drawn once, in a stage; no two stages
// overlapping, however the ways nest (an `if`'s ways, a guard whose short
// way stops beside a long one, a loop, a `try`'s recovery steps, inside a
// way too, a way with no steps); every row inside its stage's panel and
// every stage inside the box the canvas fits; no line running through a
// stage; every line leaving and entering level; each way's port level with
// its row; a line into each stage from what comes before it; and a way
// that stops goes on to nothing.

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
  next: { kind: "continue" },
  scopes,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[],
  name: string | null = null
): DiagramScope => ({ kind, name, guarded: false, next: null, tasks });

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

/** A path's pieces: where it starts, then each line or curve's points. */
const piecesOf = (d: string): [number, number][][] => {
  const pieces: [number, number][][] = [];
  for (const match of d.matchAll(/[MLC](?<a>[^MLC]*)/gu)) {
    const values = numbers(match.groups?.a ?? "");
    const points: [number, number][] = [];
    for (let at = 0; at + 1 < values.length; at += 2) {
      points.push([values[at] ?? 0, values[at + 1] ?? 0]);
    }
    pieces.push(points);
  }
  return pieces;
};

/** Points along a path, every few units. */
type Point = [number, number];

/** The point `t` of the way along a piece of a path from `from`: a line, or a curve's three points. */
const pointOn = (from: Point, piece: Point[], t: number): Point => {
  const [p1, p2, p3] = piece;
  if (p1 === undefined) {
    return from;
  }
  if (p2 === undefined || p3 === undefined) {
    return [from[0] + (p1[0] - from[0]) * t, from[1] + (p1[1] - from[1]) * t];
  }
  const u = 1 - t;
  const mix = (k: 0 | 1) =>
    u * u * u * from[k] +
    3 * u * u * t * p1[k] +
    3 * u * t * t * p2[k] +
    t * t * t * p3[k];
  return [mix(0), mix(1)];
};

/** Points along a path, every fiftieth of each piece. */
const along = (d: string): Point[] => {
  const [first, ...rest] = piecesOf(d);
  let from: Point = first?.[0] ?? [0, 0];
  const points: Point[] = [];
  for (const piece of rest) {
    for (let at = 1; at < 50; at += 1) {
      points.push(pointOn(from, piece, at / 50));
    }
    from = piece.at(-1) ?? from;
  }
  return points;
};

/** What's wrong with a layout, if anything, as words to compare. */
const faultsOf = (
  diagram: WorkflowDiagram,
  options?: LayoutOptions
): string[] => {
  const layout: CanvasLayout = layoutOf(diagram, options);
  const faults: string[] = [];
  const all = [layout.start, ...layout.stages, { id: END_ID, ...layout.end }];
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
  for (const card of layout.cards) {
    if (!layout.stages.some(({ panel }) => within(card, panel))) {
      faults.push(`${card.task.id} outside its panel`);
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

/** What's wrong with how each line of `diagram` ends, if anything. */
const endings = (diagram: WorkflowDiagram): string[] => {
  const { lines, stages, end } = layoutOf(diagram);
  const entries: [number, number][] = [
    ...stages.map(({ x, y }): [number, number] => [x, y + 18]),
    [end.port.x, end.port.y],
  ];
  return lines.flatMap(({ id, d }) => {
    const pieces = piecesOf(d);
    const last = pieces.at(-1) ?? [];
    const [to] = last;
    const from = pieces.at(-2)?.at(-1);
    const into = entries.find(
      ([x, y]) => to !== undefined && x - ARROW_STOP === to[0] && y === to[1]
    );
    if (
      last.length !== 1 ||
      to === undefined ||
      from === undefined ||
      into === undefined
    ) {
      return [`${id} doesn't end straight, short of a stage`];
    }
    if (Math.abs(from[1] - to[1]) >= 0.001) {
      return [`${id} ends on a slant`];
    }
    return to[0] - from[0] >= 6 ? [] : [`${id} ends on a short run`];
  });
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

/** A place in the workflow's own list of steps. */
const topAt = (index: number) => ({ step: null, path: "steps", index });

/** A place in one of `route`'s ways. */
const routeAt = (path: string, index: number) => ({
  step: "/steps/route",
  path,
  index,
});

describe("a workflow's canvas layout", () => {
  it("draws every step once in a stage, no two stages overlapping, no line through a stage, all in the box the canvas fits", () => {
    expect(
      Object.fromEntries(
        Object.entries(shapes).map(([name, diagram]) => [
          name,
          faultsOf(diagram),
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

  it("puts each way's port level with its row on the stage's right edge, and every line leaves and enters level", () => {
    const { branches, stages, lines } = layoutOf({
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
    const level = lines.every(({ d }) => {
      const pieces = piecesOf(d);
      const [start] = pieces[0] ?? [];
      const last = pieces.at(-1) ?? [];
      const end = last.at(-1);
      // A curve's own handle beside each end; a straight piece is level.
      const into = last.length === 3 ? last[1] : last[0];
      const out = pieces[1]?.[0];
      return (
        start !== undefined &&
        end !== undefined &&
        out !== undefined &&
        into !== undefined &&
        out[1] === start[1] &&
        into[1] === end[1]
      );
    });

    expect({
      ports: branches.map(
        ({ port, y, height, x, width }) =>
          port.y === y + height / 2 &&
          port.x === x + width &&
          port.x === (stage?.x ?? 0) + (stage?.width ?? 0)
      ),
      level,
    }).toStrictEqual({ ports: [true, true, true], level: true });
  });

  it("brings every line in on a straight, level run that stops short of the stage, where its arrowhead sits", () => {
    expect(
      Object.fromEntries(
        Object.entries(shapes).map(([name, diagram]) => [
          name,
          endings(diagram),
        ])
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
        : lines.filter(({ d }) =>
            d.endsWith(
              ` ${String(stage.x - ARROW_STOP)} ${String(stage.y + 36 / 2)}`
            )
          ).length;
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
    const { stages, lines } = layoutOf({
      tasks: [
        ifElse("check", [step("note"), guardedRaise], [step("other")]),
        ifElse("again", [step("halt", "raise")], [step("keep")]),
        step("file"),
      ],
    });
    const into = (id: string) => {
      const stage = stages.find(({ id: first }) => first === id);
      return lines.filter(({ d }) =>
        d.endsWith(
          ` ${String((stage?.x ?? 0) - ARROW_STOP)} ${String((stage?.y ?? 0) + 18)}`
        )
      ).length;
    };

    expect({ again: into("again"), file: into("file") }).toStrictEqual({
      // From `maybe` (skipped when its condition is false) and from `other`.
      again: 2,
      // From `keep` alone: `halt` always ends the run.
      file: 1,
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
    const intoEnd = layout.lines.filter(({ keys }) => keys.includes(END_ID));
    const empty = layoutOf({ tasks: [] });

    expect({
      right: layout.end.x > (last?.x ?? 0) + (last?.width ?? 0),
      level: layout.end.port.y === (last?.y ?? 0) + 18,
      intoEnd: intoEnd.map(({ keys }) => keys),
      bounds: layout.bounds.right === layout.end.x + layout.end.width,
      empty: empty.lines.map(({ keys }) => keys),
      emptyInsert: empty.inserts.map(({ at }) => at),
      emptyFaults: faultsOf({ tasks: [] }),
    }).toStrictEqual({
      right: true,
      level: true,
      intoEnd: [["finish", END_ID]],
      bounds: true,
      empty: [["start", END_ID]],
      emptyInsert: [{ step: null, path: "steps", index: 0 }],
      emptyFaults: [],
    });
  });

  it("stops a stage whose last step always raises, with a foot that says so, and no line on", () => {
    const halt = { ...step("halt", "raise"), detail: "order.missing" };
    const layout = layoutOf({ tasks: [step("look"), halt] });
    const [stage] = layout.stages;

    expect({
      stops: layout.stops.map(({ step: id, code }) => [id, code]),
      inside: layout.stops.every((stop) =>
        stage === undefined ? false : within(stop, stage.panel)
      ),
      lines: layout.lines.map(({ keys }) => keys),
    }).toStrictEqual({
      stops: [["halt", "order.missing"]],
      inside: true,
      // From what starts it, and nothing on to the End.
      lines: [["start", "look"]],
    });
  });

  it("draws a way with no steps as a quiet line straight on, and names each branching step's caption by its kind", () => {
    const layout = layoutOf({
      tasks: [
        ifElse("route", [step("only")], []),
        each("loop", [step("inside")]),
        recovery("send", [step("post")], [step("tell")]),
      ],
    });

    expect({
      bypass: layout.lines
        .filter(({ bypass }) => bypass)
        .map(({ keys }) => keys),
      headings: layout.headings.map(({ step: id, kind }) => [id, kind]),
    }).toStrictEqual({
      bypass: [["route", "route/1", "loop"]],
      headings: [
        ["route", "if"],
        ["loop", "forEach"],
        ["send", "try"],
      ],
    });
  });

  it("puts a step added on a line where that line runs: the start of a way, the end of a way, or after the step its ways leave", () => {
    const layout = layoutOf(
      {
        tasks: [
          step("first"),
          ifElse("route", [step("ada")], [step("bob")]),
          step("finish"),
        ],
      },
      { adding: true }
    );
    expect(layout.inserts.map(({ at }) => at)).toStrictEqual([
      // What starts it, into the first stage.
      topAt(0),
      // Each way's port, into its first step.
      routeAt("then", 0),
      routeAt("else", 0),
      // Each way's own end, then where the ways meet: after `route`.
      routeAt("then", 1),
      routeAt("else", 1),
      topAt(2),
      // From `finish` into the End.
      topAt(3),
    ]);
    expect(
      layout.inserts.every(({ lines: on }) =>
        on.every((id) => layout.lines.some((line) => line.id === id))
      )
    ).toBeTruthy();
  });

  it("keeps a gap between two rows of a stage, where a step goes between them, only while editing", () => {
    const diagram = { tasks: [step("one"), step("two"), step("three")] };

    expect({
      reading: layoutOf(diagram).gaps.length,
      editing: layoutOf(diagram, { adding: true }).gaps.map(
        ({ at }) => at.index
      ),
    }).toStrictEqual({ reading: 0, editing: [1, 2] });
  });

  it("keeps room for a row that adds a step at the foot of a stage that doesn't branch, and one that adds a way a branching step may hold but doesn't yet, only while editing", () => {
    const diagram: WorkflowDiagram = {
      tasks: [
        step("route", "if", [scope("then", [step("ada")])]),
        step("finish"),
      ],
    };
    const reading = layoutOf(diagram);
    const editing = layoutOf(diagram, { adding: true });

    expect({
      reading: [reading.adds.length, reading.addBranches.length],
      editing: editing.adds.map(({ at }) => at),
      branches: editing.addBranches.map(({ step: of, at }) => [of, at]),
      full: layoutOf(
        { tasks: [ifElse("both", [step("x")], [step("y")])] },
        { adding: true }
      ).addBranches.length,
      faults: faultsOf(diagram, { adding: true }),
    }).toStrictEqual({
      reading: [0, 0],
      editing: [
        { step: "/steps/route", path: "then", index: 1 },
        { step: null, path: "steps", index: 2 },
      ],
      branches: [["route", { step: "/steps/route", path: "else", index: 0 }]],
      full: 0,
      faults: [],
    });
  });

  it("goes on past a step with no way of its own for it, so the stage after is never cut off", () => {
    const layout = layoutOf({
      tasks: [
        step("check", "if", [scope("then", [step("stop", "raise")])]),
        step("loop", "forEach", [scope("each", [step("fail", "raise")])]),
        step("guard", "try", [scope("try", [step("call")])]),
        step("after"),
      ],
    });
    const into = (id: string) =>
      layout.lines.filter(({ keys }) => keys.at(-1) === id).length;
    expect([into("loop"), into("guard"), into("after")]).toStrictEqual([
      1, 1, 2,
    ]);
    expect(
      layout.lines
        .filter(({ keys }) => keys.some((key) => key.endsWith("/past")))
        .every(({ bypass }) => bypass)
    ).toBeTruthy();
  });

  it("stands the `+` where one way meets the next stage on its line", () => {
    const layout = layoutOf(
      {
        tasks: [
          ifElse("route", [step("ada")], [step("stop", "raise")]),
          step("finish"),
        ],
      },
      { adding: true }
    );
    const meet = layout.inserts.find(
      ({ id, lines: on }) => id.endsWith("#in") && on.length === 1
    );
    const line = layout.lines.find(({ id }) => id === meet?.lines[0]);
    const points = piecesOf(line?.d ?? "").flat();
    const nearest = Math.min(
      ...points.map(([x, y]) =>
        Math.hypot(x - (meet?.x ?? 0), y - (meet?.y ?? 0))
      )
    );
    expect(meet).toBeDefined();
    expect(nearest).toBeLessThan(40);
  });
});

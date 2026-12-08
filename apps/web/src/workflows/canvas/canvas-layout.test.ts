import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { describe, expect, it } from "vite-plus/test";

import { CARD_H, CARD_W, layoutOf } from "./canvas-layout.ts";

// Where a workflow's steps stand on its canvas, from core's diagram: every
// step drawn once; no two cards overlapping, however the ways nest (an
// `if`'s ways, a guard whose short way stops beside a long one, a loop, a
// `try`'s recovery steps beside it, inside a way too, a way with no
// steps); every card inside the box the canvas fits; a line into each
// step but the first's from what starts it; and a recovery lane that
// stops leaves no room under it.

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
  tasks: DiagramTask[]
): DiagramScope => ({ kind, name: null, guarded: false, next: null, tasks });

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

/** The pairs of cards whose boxes overlap, by their steps' IDs. */
const overlapping = (diagram: WorkflowDiagram): string[] => {
  const { cards } = layoutOf(diagram);
  const pairs: string[] = [];
  for (const [index, one] of cards.entries()) {
    for (const other of cards.slice(index + 1)) {
      if (
        Math.abs(one.x - other.x) < CARD_W &&
        Math.abs(one.y - other.y) < CARD_H
      ) {
        pairs.push(`${one.task.id}/${other.task.id}`);
      }
    }
  }
  return pairs;
};

/** Whether every card stands inside the box the canvas fits. */
const inBounds = (diagram: WorkflowDiagram): boolean => {
  const { cards, bounds } = layoutOf(diagram);
  return cards.every(
    ({ x, y }) =>
      x - CARD_W / 2 >= bounds.left &&
      x + CARD_W / 2 <= bounds.right &&
      y >= bounds.top &&
      y + CARD_H <= bounds.bottom
  );
};

const shapes: Record<string, WorkflowDiagram> = {
  "ways side by side": {
    tasks: [ifElse("route", [step("ada")], [step("other")]), step("finish")],
  },
  // A tall way that stops, beside a long one with a wide step low in it.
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
  // A tall recovery lane that stops, then a step with a recovery lane of its own.
  "two recovery lanes, one under the other": {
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
  "a way with no steps": {
    tasks: [ifElse("route", [step("only")], []), step("finish")],
  },
};

describe("a workflow's canvas layout", () => {
  it("draws every step once, no two cards overlapping, all in the box the canvas fits", () => {
    const drawn = Object.fromEntries(
      Object.entries(shapes).map(([name, diagram]) => [
        name,
        {
          once:
            layoutOf(diagram)
              .cards.map(({ task }) => task.id)
              .toSorted()
              .join(",") === idsOf(diagram.tasks).toSorted().join(","),
          overlapping: overlapping(diagram),
          inBounds: inBounds(diagram),
        },
      ])
    );

    expect(drawn).toStrictEqual(
      Object.fromEntries(
        Object.keys(shapes).map((name) => [
          name,
          { once: true, overlapping: [], inBounds: true },
        ])
      )
    );
  });

  it("joins each step from what comes before it, a way with no steps straight on to what follows, and a lane that stops to nothing", () => {
    const { cards, lines, labels } = layoutOf({
      tasks: [
        ifElse("route", [step("only")], []),
        recovery("send", [step("post")], [step("stop", "raise")]),
        step("finish"),
      ],
    });
    const at = new Map(cards.map(({ task, x, y }) => [task.id, [x, y]]));
    /** The lines that end on the top of step `id`. */
    const into = (id: string) => {
      const [x, y] = at.get(id) ?? [];
      return lines.filter(({ d }) => d.endsWith(`${String(x)} ${String(y)}`))
        .length;
    };

    expect({
      lines: Object.fromEntries(
        ["route", "only", "send", "post", "stop", "finish"].map((id) => [
          id,
          into(id),
        ])
      ),
      named: labels.map(({ step: of, scope: { kind } }) => `${of}:${kind}`),
    }).toStrictEqual({
      // `send` from `only` and from the way with no steps; `finish` from
      // `post` alone, as the recovery lane stops.
      lines: { route: 1, only: 1, send: 2, post: 1, stop: 1, finish: 1 },
      named: ["route:then", "route:else", "send:catch"],
    });
  });

  it("goes on after a way whose last step raises only if its condition holds, and stops a way whose raise always runs", () => {
    const guardedRaise = { ...step("maybe", "raise"), guarded: true };
    const { cards, lines } = layoutOf({
      tasks: [
        ifElse("check", [step("note"), guardedRaise], [step("other")]),
        ifElse("again", [step("halt", "raise")], [step("keep")]),
        step("file"),
      ],
    });
    const at = new Map(cards.map(({ task, x, y }) => [task.id, [x, y]]));
    /** How many lines end on the top of step `id`. */
    const into = (id: string) => {
      const [x, y] = at.get(id) ?? [];
      return lines.filter(({ d }) => d.endsWith(`${String(x)} ${String(y)}`))
        .length;
    };

    expect({ again: into("again"), file: into("file") }).toStrictEqual({
      // From `maybe` (skipped when its condition is false) and from `other`.
      again: 2,
      // From `keep` alone: `halt` always ends the run.
      file: 1,
    });
  });

  it("leaves no room under a recovery lane that stops: the next step follows its own column", () => {
    const { cards } = layoutOf({
      tasks: [
        recovery(
          "send",
          [step("post")],
          [step("tell"), step("again"), step("stop", "raise")]
        ),
        step("file"),
      ],
    });
    const y = (id: string) => cards.find(({ task }) => task.id === id)?.y;

    expect({
      underPost: (y("file") ?? 0) - (y("post") ?? 0) - CARD_H,
      beforeStop: (y("file") ?? 0) < (y("stop") ?? 0),
    }).toStrictEqual({ underPost: 80, beforeStop: true });
  });
});

import type {
  DiagramScope,
  DiagramTask,
  TraceState,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";
import { describe, expect, it } from "vite-plus/test";

import { layoutOf } from "./canvas-layout.ts";
import { testPathOf } from "./test-path.ts";

// The way a test's run is shown to have taken: both outcomes of an `if`,
// one with no steps included, on to the End; and nothing where the trace
// leaves it open (steps that may be skipped, a loop's items, a failed
// `try`, a trace cut short or without its steps).

const step = (
  id: string,
  kind = "call",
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

const guarded = (task: DiagramTask): DiagramTask => ({
  ...task,
  guarded: true,
});

const scope = (
  kind: DiagramScope["kind"],
  tasks: DiagramTask[]
): DiagramScope => ({ kind, name: null, guarded: false, tasks });

const when = (id: string, yes: DiagramTask[], no?: DiagramTask[]) =>
  step(id, "if", [
    scope("then", yes),
    ...(no === undefined ? [] : [scope("else", no)]),
  ]);

const each = (id: string, tasks: DiagramTask[]) =>
  step(id, "forEach", [scope("each", tasks)]);

const recovering = (id: string, tries: DiagramTask[], fails?: DiagramTask[]) =>
  step(id, "try", [
    scope("try", tries),
    ...(fails === undefined ? [] : [scope("catch", fails)]),
  ]);

/** A step the run reached, by its ID, or by its ID and how it stands. */
type Reached = string | [string, TraceState];

/** The path of a run of `tasks` that reached `reached`, in order, and their layout. */
const traced = (
  tasks: DiagramTask[],
  reached: readonly Reached[],
  trace: Partial<WorkflowCandidateTrace> = {}
) => {
  const layout = layoutOf({ tasks });
  const path = testPathOf(layout, {
    runId: "run",
    draftRevision: 1,
    status: "completed",
    truncated: false,
    steps: reached.map((one, ordinal) => {
      const [task, state]: [string, TraceState] =
        typeof one === "string" ? [one, "reached"] : one;
      return {
        ordinal,
        task,
        item: null,
        state,
        attempts: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: null,
        errorCode: null,
      };
    }),
    ...trace,
  });
  return { layout, path };
};

/** That path in words: its lines as `<from> <way or -> <to>`. */
const pathOf = (...run: Parameters<typeof traced>) => {
  const { layout, path } = traced(...run);
  return {
    lines: layout.lines
      .filter(({ id }) => path?.lines.has(id) === true)
      .map(({ from, to, way }) => `${from} ${way ?? "-"} ${to}`),
    branches: [...(path?.branches ?? [])],
    skipped: [...(path?.skipped ?? [])].toSorted(),
    finished: path?.finished,
  };
};

/** The ways that path is proven not to have gone. */
const leftOut = (...run: Parameters<typeof traced>): string[] => [
  ...(traced(...run).path?.passedBy.ways ?? []),
];

/** Its lines and the steps it left out alone. */
const shown = (tasks: DiagramTask[], reached: readonly Reached[]) => {
  const { lines, skipped } = pathOf(tasks, reached);
  return { lines, skipped };
};

const approval = [step("ask"), when("approved", [step("review", "decide")])];

describe("the way a test's run took", () => {
  it("is none without a trace", () => {
    expect(testPathOf(layoutOf({ tasks: approval }))).toBeUndefined();
  });

  it("shows the way with steps by their trace, and the empty one once a whole trace has none of them, each on to the End", () => {
    expect({
      yes: pathOf(approval, ["ask", "review"]),
      no: pathOf(approval, ["ask"]),
    }).toStrictEqual({
      yes: {
        lines: ["__start__ - ask", "ask approved/0 review", "review - __end__"],
        branches: ["approved/0"],
        skipped: [],
        finished: true,
      },
      no: {
        lines: ["__start__ - ask", "ask approved/1 __end__"],
        branches: ["approved/1"],
        skipped: ["review"],
        finished: true,
      },
    });
  });

  it("shows no way of an `if` that both could have been, and only the steps left out", () => {
    const open = {
      optional: [step("ask"), when("check", [guarded(step("maybe"))])],
      nestedOptional: [
        step("ask"),
        when("check", [when("inner", [step("deep")])]),
      ],
      empty: [step("ask"), when("check", [], [])],
      // Skipped whole, or gone past by its empty way.
      guarded: [step("ask"), guarded(when("check", [step("only")]))],
    };
    expect(
      Object.fromEntries(
        Object.entries(open).map(([name, tasks]) => {
          const { lines, branches, skipped } = pathOf(tasks, ["ask"]);
          return [name, { lines, branches, skipped }];
        })
      )
    ).toStrictEqual({
      optional: {
        lines: ["__start__ - ask"],
        branches: [],
        skipped: ["maybe"],
      },
      nestedOptional: {
        lines: ["__start__ - ask"],
        branches: [],
        skipped: ["deep"],
      },
      empty: { lines: ["__start__ - ask"], branches: [], skipped: [] },
      guarded: { lines: ["__start__ - ask"], branches: [], skipped: ["only"] },
    });
  });

  it("goes past a guarded step it skipped, and takes the way that doesn't stop the run", () => {
    const tasks = [
      step("ask"),
      guarded(step("note")),
      when("refused", [step("stop", "raise")]),
      step("file"),
    ];
    expect(pathOf(tasks, ["ask", "file"])).toStrictEqual({
      lines: ["__start__ - ask", "ask refused/1 file", "file - __end__"],
      branches: ["refused/1"],
      skipped: ["note", "stop"],
      finished: true,
    });
  });

  it("shows only what came before the last step of a run that failed, goes on, or whose trace is cut short", () => {
    const tasks = [
      step("ask"),
      when("first", [step("one")]),
      step("next"),
      when("second", [step("two")]),
    ];
    const proven = {
      // `next` ran, so the run had gone past `first` without `one`.
      lines: ["__start__ - ask", "ask first/1 next"],
      branches: ["first/1"],
      skipped: [],
    };
    expect({
      failed: pathOf(tasks, ["ask", ["next", "failed"]], { status: "failed" }),
      running: pathOf(tasks, ["ask", "next"], { status: "running" }),
      truncated: pathOf(tasks, ["ask", "next"], { truncated: true }),
    }).toStrictEqual({
      failed: { ...proven, finished: false },
      running: { ...proven, finished: false },
      truncated: { ...proven, finished: true },
    });
  });

  it("lights only the way taken from a branch called start, what starts the workflow never taken for it", () => {
    expect(
      pathOf(
        [when("start", [step("yes")], [step("no")]), step("last")],
        ["no", "last"]
      ).lines.toSorted()
    ).toStrictEqual([
      "__start__ - start",
      "last - __end__",
      "no - last",
      "start start/1 no",
    ]);
  });

  it("reads nothing from a completed trace without its steps, or of other steps", () => {
    const nothing = {
      lines: ["__start__ - ask"],
      branches: [],
      skipped: [],
      finished: true,
    };
    expect({
      none: pathOf(approval, []),
      other: pathOf(approval, ["gone"]),
    }).toStrictEqual({ none: nothing, other: nothing });
  });

  it("shows the way round a step that stops the run once the run finished, with no trace to tell it by", () => {
    const stop = step("stop", "raise");
    const large = when("large", [step("tell"), stop]);
    const none = { branches: [], skipped: [] };
    const waysOf = (tasks: DiagramTask[], status: "completed" | "failed") => {
      const { branches, skipped } = pathOf(tasks, [], { status });
      return { branches, skipped };
    };
    expect(pathOf([when("large", [stop])], [])).toStrictEqual({
      lines: ["__start__ - large", "large large/1 __end__"],
      branches: ["large/1"],
      skipped: ["stop"],
      finished: true,
    });
    expect({
      // What else ran stays open: only the stop is known not to have.
      beside: pathOf([step("ask"), large], []),
      within: waysOf([when("any", [stop], [large])], "completed"),
      failed: waysOf([large], "failed"),
      // Skipped whole, or its stop skipped, caught, or of one item of many.
      guarded: waysOf([guarded(large)], "completed"),
      optional: waysOf([when("large", [guarded(stop)])], "completed"),
      caught: waysOf(
        [when("large", [recovering("send", [stop], [])])],
        "completed"
      ),
      looped: waysOf([each("loop", [large])], "completed"),
    }).toStrictEqual({
      beside: {
        lines: ["__start__ - ask", "ask large/1 __end__"],
        branches: ["large/1"],
        skipped: ["stop", "tell"],
        finished: true,
      },
      within: {
        branches: ["any/1", "large/1"],
        skipped: ["stop", "tell"],
      },
      failed: none,
      guarded: none,
      optional: none,
      caught: none,
      looped: none,
    });
  });

  it("shows a run that finished early up to the step that finished it, and what it left out", () => {
    const enough = step("enough", "end");
    const tasks = [
      step("ask"),
      when("small", [step("sum", "value"), enough], [step("review")]),
      step("tell"),
    ];
    const early = pathOf(tasks, ["ask", "enough"]);
    const cut = pathOf(tasks, ["ask"], { truncated: true });

    expect({
      early,
      // Past it, it went the other way: nothing of the first ran.
      past: pathOf(tasks, ["ask", "review", "tell"]),
      // Two ways that only prepare data leave no trace to tell them apart.
      open: pathOf(
        [when("which", [step("a", "value")], [step("b", "value")])],
        []
      ).branches,
      // Cut short, its trace may lack the step that finished it.
      cut: [cut.finished, cut.branches, cut.skipped],
    }).toStrictEqual({
      early: {
        lines: ["__start__ - ask", "ask small/0 sum"],
        branches: ["small/0"],
        skipped: ["review", "tell"],
        finished: false,
      },
      past: {
        lines: [
          "__start__ - ask",
          "ask small/1 review",
          "review - tell",
          "tell - __end__",
        ],
        branches: ["small/1"],
        skipped: ["enough", "sum"],
        finished: true,
      },
      open: [],
      cut: [false, [], []],
    });
  });

  it("draws a repeat through its next turn and on to the following step", () => {
    const tasks = [
      step("poll", "repeat", [scope("each", [step("check")])]),
      step("file"),
    ];
    expect(pathOf(tasks, ["check", "check", "file"])).toMatchObject({
      lines: [
        "__start__ - poll",
        "poll poll/0 check",
        "check - poll/next",
        "poll poll/1 file",
        "file - __end__",
      ],
      branches: ["poll/0", "poll/1"],
      finished: true,
    });
  });

  it("shows a loop entered, its next item and its way on, but no way inside it, whose items may differ", () => {
    const tasks = [
      each("loop", [
        step("look"),
        when("check", [step("one")], [step("two")]),
        step("book"),
      ]),
      step("file"),
    ];
    expect({
      // Its second item under way: one went all the way, the loop isn't done.
      going: pathOf(tasks, ["look", "one", "book", "look"], {
        status: "running",
      }),
      ran: pathOf(tasks, [
        "look",
        "one",
        "book",
        "look",
        "one",
        "book",
        "file",
      ]),
      noItems: pathOf(tasks, ["file"]),
    }).toStrictEqual({
      going: {
        lines: ["__start__ - loop", "loop loop/0 look"],
        branches: ["loop/0"],
        skipped: [],
        finished: false,
      },
      ran: {
        lines: [
          "__start__ - loop",
          "loop loop/0 look",
          "book - loop/next",
          "loop loop/1 file",
          "file - __end__",
        ],
        branches: ["loop/0", "loop/1"],
        skipped: ["two"],
        finished: true,
      },
      noItems: {
        lines: ["__start__ - loop", "loop loop/1 file", "file - __end__"],
        branches: ["loop/1"],
        // `check` too: either of its ways would have left a trace.
        skipped: ["book", "check", "look", "one", "two"],
        finished: true,
      },
    });
  });

  it("leaves out only the ways it proves the run didn't take: the others of an `if`, and in a loop those no item took", () => {
    const items = [each("loop", [when("large", [step("yes")], [step("no")])])];
    expect({
      withSteps: leftOut(approval, ["ask", "review"]),
      empty: leftOut(approval, ["ask"]),
      // Still going, it has already taken the one.
      running: leftOut(approval, ["ask", "review"], { status: "running" }),
      undecided: leftOut(approval, ["ask"], { status: "running" }),
      both: leftOut(items, ["yes", "no"]),
      onlyYes: leftOut(items, ["yes"]),
      // An item may have gone the way with no steps.
      emptyInLoop: leftOut(
        [each("loop", [when("large", [step("yes")])])],
        ["yes"]
      ),
      // Its own condition may have skipped the step on the way it took.
      guarded: leftOut(
        [step("ask"), when("large", [guarded(step("extra"))])],
        ["ask"]
      ),
    }).toStrictEqual({
      withSteps: ["approved/1"],
      empty: ["approved/0"],
      running: ["approved/1"],
      undecided: [],
      both: [],
      onlyYes: ["large/1"],
      emptyInLoop: [],
      guarded: [],
    });
  });

  it("shows a `try` that went well or recovered, and where neither is proven only what it reached", () => {
    const told = [
      recovering("send", [step("post"), step("mark")], [step("tell")]),
    ];
    const silent = [recovering("send", [step("post"), step("mark")])];
    const optional = [
      recovering("send", [step("post"), guarded(step("mark"))]),
    ];
    const reached = ["__start__ - send", "send send/0 post"];
    expect({
      well: shown(told, ["post", "mark"]),
      recovered: shown(told, [["post", "failed"], "tell"]),
      silentWell: shown(silent, ["post", "mark"]),
      silentFailed: shown(silent, ["post", ["mark", "failed"]]),
      // `mark` skipped, or what decides it failed: its trace can't say.
      open: shown(optional, ["post"]),
    }).toStrictEqual({
      well: { lines: [...reached, "post - __end__"], skipped: ["tell"] },
      recovered: {
        lines: [...reached, "send send/1 tell", "tell - __end__"],
        skipped: ["mark"],
      },
      silentWell: { lines: [...reached, "post - __end__"], skipped: [] },
      silentFailed: { lines: reached, skipped: [] },
      open: { lines: reached, skipped: ["mark"] },
    });
  });
});

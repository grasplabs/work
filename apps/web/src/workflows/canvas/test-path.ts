import type {
  DiagramTask,
  TraceStep,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";

import { endsRun } from "./canvas-layout.ts";
import type { CanvasLayout, PlacedBranch } from "./canvas-layout.ts";

// The way a test's run took through the canvas, as far as its trace and the
// steps' structure prove it; what they don't prove isn't shown. `layout`
// must draw the revision the trace ran.
//
// Every step that calls or waits leaves a trace once it runs, and none when
// its own `if` skips it, as does one that finishes the run early; an `if`, a
// `try`, a loop, a raise and a prepared value leave none.
// So a trace inside a way proves the way. No trace disproves it only where
// the run went on past the whole step, and the way has a step that always
// leaves one, or a raise that always stops it: an empty way is then the one
// taken. Two empty ways, or one whose every step may be skipped, stay open.
// A run that finished was stopped by no raise, whatever its trace tells: of
// an `if` it went past, that alone leaves out the ways with one. One that
// finished early went no further than the step that finished it: that step's
// trace is the last, and nothing past it was reached, the End neither.
//
// A loop's items may each go another way, so an `if` or `try` inside one
// shows none; a line there was gone along by one item at least. A `try` that failed stopped somewhere its trace doesn't say:
// only what came before its last traced step counts as passed.

/** What a test's run did, as the canvas shows it. */
export interface TestPath {
  /** Each step's trace by its task ID, its last where it ran more than once. */
  steps: ReadonlyMap<string, TraceStep>;
  /** The lines the run went along, by ID. */
  lines: ReadonlySet<string>;
  /** The ways it took, by their rows' ID. */
  branches: ReadonlySet<string>;
  /** The tasks it is proven not to have run: none before it finished. */
  skipped: ReadonlySet<string>;
  /** The lines and the ways it is proven not to have gone along, by ID: what its trace leaves open is in neither these nor those it did. */
  passedBy: { lines: ReadonlySet<string>; ways: ReadonlySet<string> };
  /** Whether the run completed by coming to the End, none of its steps finishing it early. */
  finished: boolean;
}

type Tasks = readonly DiagramTask[];

const listsOf = (task: DiagramTask): Tasks[] =>
  task.scopes.map(({ tasks }) => tasks);

const tasksIn = (way: PlacedBranch): Tasks => way.scope?.tasks ?? [];

/** Whether a task leaves a trace of its own whenever it runs. */
const isTraced = ({ kind }: DiagramTask): boolean =>
  !["if", "try", "forEach", "raise", "value"].includes(kind);

/** Whether `task`, its own `if` holding, can't have run without a trace in it. */
const leavesTrace = (task: DiagramTask): boolean =>
  isTraced(task) ||
  (task.kind === "if" &&
    ["then", "else"].every((way) =>
      task.scopes.some(
        ({ kind, tasks }) =>
          kind === way &&
          tasks.some((inner) => !inner.guarded && leavesTrace(inner))
      )
    ));

/** Whether a list can't have run to its end with no trace in it. */
const isDisproven = (tasks: Tasks): boolean =>
  tasks.some((task) => endsRun(task) || (!task.guarded && leavesTrace(task)));

/** Every task of `tasks`, nested ones too. */
const everyTask = (tasks: Tasks): DiagramTask[] =>
  tasks.flatMap((task) => [task, ...listsOf(task).flatMap(everyTask)]);

export const testPathOf = (
  layout: CanvasLayout,
  trace?: WorkflowCandidateTrace
): TestPath | undefined => {
  if (trace === undefined) {
    return undefined;
  }
  const steps = new Map(trace.steps.map((step) => [step.task, step]));
  const completed = trace.status === "completed";
  const ends = layout.cards.filter(({ task }) => task.kind === "end");
  const early = completed && ends.some(({ task }) => steps.has(task.id));
  // Cut short, a trace may lack the step that finished it early.
  const finished =
    completed && !early && (ends.length === 0 || !trace.truncated);
  const branches = new Set<string>();
  const skipped = new Set<string>();
  /** The tasks the run went on past. */
  const passed = new Set<string>();

  const isSeen = (task: DiagramTask): boolean =>
    steps.has(task.id) || listsOf(task).some((tasks) => tasks.some(isSeen));

  const stageWays = new Map(layout.stages.map(({ id, way }) => [id, way]));
  const top = layout.cards.flatMap(({ stage, task }) =>
    stageWays.get(stage) === null ? [task] : []
  );
  // A trace may come without its steps (its build unreadable), or not be
  // of these steps: nothing is read from what such a one lacks.
  const whole =
    finished &&
    !trace.truncated &&
    trace.steps.length > 0 &&
    top.every((task) => task.guarded || !isDisproven([task]) || isSeen(task));
  /** Whether every step it ran that leaves a trace is known to be in it. */
  const known = whole || (early && !trace.truncated);

  /** Takes `way` of a step, whose list ran to its end if `ended`. */
  const take = (way: PlacedBranch, ended: boolean, looped: boolean) => {
    branches.add(way.id);
    // oxlint-disable-next-line no-use-before-define -- lists nest in ways
    follow(tasksIn(way), ended, looped);
  };

  /** The way of an `if` the run took, if that is proven. */
  const takeIf = (ways: readonly PlacedBranch[], ended: boolean) => {
    const seen = ways.filter((way) => tasksIn(way).some(isSeen));
    const open =
      seen.length > 0 || !ended
        ? seen
        : ways.filter((way) => !isDisproven(tasksIn(way)));
    const [taken] = open;
    if (taken === undefined || open.length > 1) {
      return;
    }
    take(taken, ended, false);
    if (known) {
      for (const { id } of ways
        .filter((way) => way !== taken)
        .flatMap((way) => everyTask(tasksIn(way)))) {
        skipped.add(id);
      }
    }
  };

  /** A `try`'s ways: its recovery only by a trace in it. */
  const takeTry = (ways: readonly PlacedBranch[], ended: boolean) => {
    const recovery = ways.find(({ scope }) => scope?.kind === "catch");
    const recovers = recovery === undefined ? [] : tasksIn(recovery);
    const recovered = recovers.some(isSeen);
    if (recovery !== undefined && recovered) {
      take(recovery, ended, false);
    }
    for (const way of ways.filter(({ scope }) => scope?.kind === "try")) {
      const last = tasksIn(way).at(-1);
      // It went well if its last step did, or if recovering shows.
      const went =
        ended &&
        !recovered &&
        (isDisproven(recovers) ||
          (last !== undefined && steps.get(last.id)?.state === "reached"));
      if (went || tasksIn(way).some(isSeen)) {
        take(way, went, false);
      }
    }
  };

  /** Follows the run into `task`, and past it if `ended`. */
  const enter = (task: DiagramTask, ended: boolean, looped: boolean) => {
    // Its own `if` may have skipped it whole, along no way drawn.
    if (task.guarded && !isSeen(task)) {
      return;
    }
    const ways = layout.branches.filter(({ step }) => step === task.id);
    if (task.kind === "forEach") {
      // Past it, it was done with its items, if there were any.
      for (const way of ways) {
        if (way.scope === null ? ended : tasksIn(way).some(isSeen)) {
          take(way, ended, true);
        }
      }
    } else if (task.kind === "if" && !looped) {
      takeIf(ways, ended);
    } else if (task.kind === "try" && !looped) {
      takeTry(ways, ended);
    }
  };

  /** Follows a list the run entered, to its end or its last traced step. */
  const follow = (tasks: Tasks, ended: boolean, looped: boolean) => {
    const last = tasks.findLastIndex(isSeen);
    for (const [index, task] of tasks.entries()) {
      const done = ended || index < last;
      if (done) {
        passed.add(task.id);
      }
      if (done || index === last) {
        enter(task, done, looped);
      }
      if (whole && ended && task.kind === "raise") {
        skipped.add(task.id);
      }
    }
  };
  follow(top, whole, false);

  /** Takes the one way of each `if` of `tasks`, a list the finished run went through, that has no raise to stop it. */
  const goRound = (tasks: Tasks) => {
    for (const task of tasks) {
      const ways = layout.branches.filter(({ step }) => step === task.id);
      const open = ways.filter((way) => !tasksIn(way).some(endsRun));
      const [taken] = open;
      if (
        task.kind === "if" &&
        !task.guarded &&
        taken !== undefined &&
        open.length === 1
      ) {
        branches.add(taken.id);
        for (const { id } of ways
          .filter((way) => way !== taken)
          .flatMap((way) => everyTask(tasksIn(way)))) {
          skipped.add(id);
        }
        goRound(tasksIn(taken));
      }
    }
  };
  if (finished) {
    goRound(top);
  }

  if (known) {
    for (const { task } of layout.cards) {
      if (leavesTrace(task) && !isSeen(task)) {
        skipped.add(task.id);
      }
    }
  }

  const lastOf = new Map(layout.stages.map(({ id, last }) => [id, last]));
  const lines = layout.lines.filter(({ from, way }) => {
    if (from === layout.start.id) {
      return finished || top.some(isSeen);
    }
    return way === null
      ? passed.has(lastOf.get(from) ?? "")
      : branches.has(way);
  });

  // A step its own `if` may have skipped tells nothing of the way it is on.
  const out = layout.cards.filter(
    ({ task }) => !task.guarded && skipped.has(task.id)
  );
  /** Whether the run took another way of the `if` that `way` is one of: it takes only one. */
  const tookOther = (way: string | null): boolean => {
    const step = layout.branches.find(({ id }) => id === way)?.step;
    return (
      layout.cards.some(({ task }) => task.id === step && task.kind === "if") &&
      layout.branches.some(
        (other) => other.step === step && branches.has(other.id)
      )
    );
  };
  const passedBy = layout.lines.filter(
    (line) =>
      !lines.includes(line) &&
      (tookOther(line.way) ||
        out.some(
          ({ stage, task }) => stage === line.from || task.id === line.to
        ))
  );
  return {
    steps,
    lines: new Set(lines.map(({ id }) => id)),
    branches,
    skipped,
    passedBy: {
      lines: new Set(passedBy.map(({ id }) => id)),
      ways: new Set(passedBy.flatMap(({ way }) => way ?? [])),
    },
    finished,
  };
};

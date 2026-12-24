import { isExpectedCode, isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import { roleErrors } from "@grasp-os/shared/roles";
import type {
  DiagramTask,
  TraceState,
  TraceStep,
  WorkflowRunTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  HistoryRecord,
  ReadableHistoryRecord,
} from "@grasp-os/workerflow/run";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { mayReadWorkflowData } from "../app-provenance.ts";
import type { Acting } from "../auth/identity.ts";
import { workflowStartReceipts } from "../db/core/schema.ts";
import type { LoadedBuild } from "../workflow-builds.ts";
import { loadWorkflowBuild } from "../workflow-builds.ts";
import { checkedDocument } from "../workflow-diagram.ts";
import {
  requireWorkflowRole,
  workflowDefinition,
} from "../workflow-resources.ts";
import { aiWaitsOf } from "./ai-waits.ts";
import { runEngine, runObjectOf } from "./engine.ts";
import { waitKeyOf, waitStepPrefix } from "./host.ts";
import { readableRun } from "./resource-runs.ts";
import { detailsRemoved } from "./retention.ts";
import { sealedStepOf, sealedStepsOf } from "./sealed-steps.ts";
import type { SealedSteps } from "./sealed-steps.ts";
import { drawnFor } from "./step-apps.ts";

// A run of an independent workflow laid over its version's diagram
// (platform specification 13.10): the tasks its journal reached, read from
// the engine's own history (workerflow's `history`), never inferred from
// the diagram, the run's status or its code. The run host (sealed-run.ts)
// names a task's steps `<task>:<kind>`, from a task's second run in a
// loop's items on its count after `@`, each placed by its build's table
// of tasks (sealed-steps.ts), and core
// adds steps of its own to a step of a task, by the step's key under its
// prefix (`$grasp:wait:<key>:…`, host.ts), read here as part of that step:
//
// - a try's retry of a failed step runs it again
//   (`…:retry:<n>:run`), after a backoff sleep (`…:retry:<n>:wait`) it
//   decided in a step of its own (`…:decide`): each round more attempts of
//   the same step, waiting while it backs off, its state the latest
//   round's;
// - a decision task's step opens its decision, then asks and waits in the
//   SDK's steps past it (`<task>:task#ask`, `#asked`, `#answer`) and
//   core's by that wait's key (`…:reached|woken|again`, host.ts,
//   `waitForDecision`): the task's step, waiting until its outcome
//   (`…:outcome`) is recorded, reached then.
//
// Any other step adds nothing. A failure a catch took still shows as its
// task's: it happened. Each step is shown too, in the order the run
// reached it, with its run in a loop, attempts and times (GRA-513): a run's
// step detail. Records are metadata: no value of the run's reaches the
// trace, and a failure only by a code the platform defines. For the
// workflow's builders, who read its definitions.
//
// A trace reads the first `maxRecords` of the run's journal's records,
// and says so (`truncated`) when the journal holds more: the steps those
// records tell, each as far as they go.

/** The most records of a run's journal one trace reads. */
const maxRecords = 2000;

/** Records per history read, the engine's own most. */
const pageRecords = 500;

/**
 * One of core's waits of a round of a step (host.ts, `waitStep`), by the
 * round's key: for its turn (`busy`), its
 * AI provider (`key`) or the wait its call named (`throttled`), a record of waiting (`:waiting`), the round's run
 * again (`:run`), and a wait for its AI provider that ran out
 * (`:timed_out`), failed with the step's error; a catch's retry of the
 * step (`retry`) too: its decision (`:decide`), its
 * backoff (`:wait`) and its run again (`:run`), whose own waits go by its
 * name's key.
 */
const coreWait = new RegExp(
  `^${waitStepPrefix.replaceAll("$", "\\$")}(?<key>[0-9a-f]{16}):(?:(?:busy|key|throttled):\\d+(?<rest>:waiting|:run|:timed_out)?|retry:[1-9]\\d*:(?<retry>decide|wait|run))$`,
  "u"
);

/**
 * One of core's steps of a decision's wait on the run host, by the wait's
 * key (host.ts, `waitForDecision`): its looks and its waits again, then
 * the outcome it records.
 */
const decisionWait = new RegExp(
  `^${waitStepPrefix.replaceAll("$", "\\$")}(?<key>[0-9a-f]{16}):(?:reached|woken:\\d+|again:[1-9]\\d*|(?<outcome>outcome))$`,
  "u"
);

/** A decision's own steps past its task step on the run host (the SDK's). */
const sealedDecisionPart = /^#(?:ask|asked|answer)$/u;

/**
 * The wait a decision's ask leads to (the SDK's): core's steps of it go by
 * its key from the first, a look that may find it answered before it is
 * ever reached.
 */
const answerAfter: Readonly<Record<string, string>> = { "#ask": "#answer" };

/**
 * What a step is of the task step it is part of: a round of it (its own
 * attempts, or a retry's), a retry's backoff, its decision's wait, a
 * wait of its round (`waiting`), or its decision's recorded outcome.
 */
type Role = "round" | "backoff" | "decision" | "waiting" | "outcome";

/** The more telling of two states of one task's steps. */
const rank: Readonly<Record<TraceState, number>> = {
  reached: 0,
  waiting: 1,
  running: 2,
  failed: 3,
};

/** How a round stands after its event of `type`, for those that tell. */
const stateAfter: Readonly<Partial<Record<string, TraceState>>> = {
  step_started: "running",
  step_completed: "reached",
  step_errored: "failed",
  sleep_started: "waiting",
  sleep_completed: "reached",
};

/** How a retry's backoff leaves its step: waiting, then to run again. */
const backoffAfter: Readonly<Partial<Record<string, TraceState>>> = {
  sleep_started: "waiting",
  sleep_completed: "running",
};

/** A task step as a trace reads it: what it shows, and its rounds. */
interface Folded {
  step: TraceStep;
  /** Each round's engine step, by ordinal, and the attempts it made. */
  rounds: Map<number, number>;
  /** Whether its own step (not a decision's wait before it) was reached. */
  own: boolean;
}

/** The steps of tasks one trace read. */
interface TracedSteps {
  /** In the order the run reached them. */
  steps: TraceStep[];
  /** Whether the journal holds more records than one trace reads. */
  truncated: boolean;
}

/**
 * Where an engine step stands in a task's steps: a step of the task's own
 * name (`base`, past which the host may add to it) or one of core's waits
 * of a round of it, by the round's key (`waitKeyOf` of its name).
 */
type Place =
  | {
      kind: "task";
      base: string;
      task: string;
      item: string | null;
      role: Role;
      /** Whether it starts a task step of its name anew once one ran. */
      starts: boolean;
      /**
       * The steps by whose keys core names its waits of this task step
       * (`waitKeyOf`): its own, or the decision wait it leads to.
       */
      keys: readonly string[];
    }
  | {
      kind: "wait";
      key: string;
      role: Role;
      /** A retry's run again, whose own waits go by its name's key. */
      keyed: boolean;
    };

/**
 * Where engine step `name` of a run on the run host stands, if it is part
 * of a task's step: one its build's table places (`steps`), or one of
 * core's steps of its decision's wait.
 */
const sealedPlaceOf = (name: string, steps: SealedSteps): Place | undefined => {
  const decided = decisionWait.exec(name)?.groups;
  if (decided?.key !== undefined) {
    return {
      kind: "wait",
      key: decided.key,
      role: decided.outcome === undefined ? "decision" : "outcome",
      keyed: false,
    };
  }
  const step = sealedStepOf(name, steps);
  if (step === undefined) {
    return undefined;
  }
  const own = step.part === "";
  if (!(own || sealedDecisionPart.test(step.part))) {
    return undefined;
  }
  // A decision's steps come after its task step's own, which opened it.
  const answer = answerAfter[step.part];
  const ownName = name.slice(0, name.length - step.part.length);
  return {
    kind: "task",
    base: `${step.task}:${step.kind}:${step.item ?? ""}`,
    task: step.task,
    item: step.item,
    role: own ? "round" : "decision",
    starts: own,
    keys: answer === undefined ? [name] : [`${ownName}${answer}`],
  };
};

/**
 * Where engine step `name` stands, if it is part of a task's step: as its
 * run's build's table places it (`steps`), or one of core's waits of it.
 */
const placeOf = (name: string, steps: SealedSteps): Place | undefined => {
  const waited = coreWait.exec(name)?.groups;
  if (waited?.key === undefined) {
    return sealedPlaceOf(name, steps);
  }
  const { key, retry } = waited;
  if (retry !== undefined) {
    // A retry's run again is a round of the step, its backoff its own;
    // its decision tells nothing.
    if (retry === "decide") {
      return undefined;
    }
    const round = retry === "run";
    return {
      kind: "wait",
      key,
      role: round ? "round" : "backoff",
      keyed: round,
    };
  }
  // Its waits and a timed-out wait's failure tell the step's state; its
  // runs again are its attempts.
  return {
    kind: "wait",
    key,
    role: waited.rest === ":run" ? "round" : "waiting",
    keyed: false,
  };
};

/**
 * A failed step's code as a trace shows it: only a code the platform
 * defines. One a workflow raises, or one merely in a platform namespace,
 * can be made of what the run read.
 */
const shownCodeOf = (code: string | undefined): string =>
  code !== undefined && isExpectedCode(code) ? code : "workflow.step_failed";

/**
 * Task step `folded` as `record`, an event of one of its engine steps in
 * role `role`, leaves it: its state, its attempts, and, once it ended for
 * good, when and, for a failure, by which code.
 */
const fold = (
  folded: Folded,
  record: ReadableHistoryRecord & { step: { ordinal: number } },
  role: Role
): void => {
  const known = folded.step;
  let state: TraceState;
  if (role === "round") {
    state = stateAfter[record.type] ?? known.state;
    const { ordinal } = record.step;
    folded.rounds.set(
      ordinal,
      Math.max(folded.rounds.get(ordinal) ?? 0, record.attempt ?? 0)
    );
  } else if (role === "backoff") {
    state = backoffAfter[record.type] ?? known.state;
  } else if (role === "outcome") {
    state = stateAfter[record.type] ?? known.state;
  } else {
    // Waiting for its decision until its call runs, or for its AI
    // provider, its turn or its outside system until it runs again, unless
    // a check failed.
    state = record.type === "step_errored" ? "failed" : "waiting";
  }
  const ended = state === "reached" || state === "failed";
  let attempts = 0;
  for (const made of folded.rounds.values()) {
    attempts += made;
  }
  folded.step = {
    ...known,
    state,
    attempts,
    endedAt: ended ? new Date(record.at).toISOString() : null,
    errorCode:
      state === "failed"
        ? shownCodeOf(record.error?.code ?? known.errorCode ?? undefined)
        : null,
  };
};

/** One trace's read of a run's journal: the task steps it folded. */
interface Reading {
  /** By their first engine step's ordinal. */
  readonly folded: Map<number, Folded>;
  /** The task step each engine step is part of. */
  readonly byOrdinal: Map<number, Folded>;
  /** The latest task step of each step name. */
  readonly current: Map<string, Folded>;
  /** The task step each round's waits are of, by the round's key. */
  readonly byKey: Map<string, Folded>;
}

/**
 * The task step engine step `ordinal`, first read in `record` at `place`,
 * is part of: one already folded, or a new one; undefined for a wait of a
 * round no record read.
 */
const placed = async (
  reading: Reading,
  record: ReadableHistoryRecord & { step: { ordinal: number; name: string } },
  place: Place
): Promise<Folded | undefined> => {
  if (place.kind === "wait") {
    const into = reading.byKey.get(place.key);
    if (into !== undefined && place.keyed) {
      reading.byKey.set(await waitKeyOf(record.step.name), into);
    }
    return into;
  }
  const { ordinal } = record.step;
  // A round of its own, a retry, a round's wait or a decision's wait goes on
  // the task step it is of (`Place.starts`).
  const own = place.role === "round" && place.starts;
  const latest = reading.current.get(place.base);
  let into = latest;
  if (into === undefined || (place.starts && into.own)) {
    into = {
      step: {
        ordinal,
        task: place.task,
        item: place.item,
        state: "running",
        attempts: 0,
        startedAt: new Date(record.at).toISOString(),
        endedAt: null,
        errorCode: null,
      },
      rounds: new Map(),
      own: false,
    };
    reading.folded.set(ordinal, into);
    reading.current.set(place.base, into);
  }
  into.own ||= own;
  for (const keyed of place.keys) {
    // oxlint-disable-next-line no-await-in-loop -- a digest each, of names alone
    reading.byKey.set(await waitKeyOf(keyed), into);
  }
  return into;
};

/** Folds `record` into the task step it is part of, if any (`placed`). */
const foldRecord = async (
  reading: Reading,
  record: HistoryRecord,
  steps: SealedSteps
): Promise<void> => {
  if (record.unreadable || record.step === null) {
    return;
  }
  const place = placeOf(record.step.name, steps);
  if (place === undefined) {
    return;
  }
  const { ordinal } = record.step;
  const step = { ...record, step: record.step };
  let into = reading.byOrdinal.get(ordinal);
  if (into === undefined) {
    into = await placed(reading, step, place);
    if (into === undefined) {
      return;
    }
    reading.byOrdinal.set(ordinal, into);
  }
  fold(into, step, place.role);
};

/**
 * A read of a run's journal, record by record in the order it journaled
 * them (`fold`), and the steps of tasks those records tell so far, in the
 * order the run reached them (`steps`), as its build's table of tasks
 * places them (`sealed`, `sealedStepsOf`).
 */
export const traceReading = (
  sealed: SealedSteps
): {
  fold: (record: HistoryRecord) => Promise<void>;
  steps: () => TraceStep[];
} => {
  const reading: Reading = {
    folded: new Map(),
    byOrdinal: new Map(),
    current: new Map(),
    byKey: new Map(),
  };
  return {
    fold: async (record) => {
      await foldRecord(reading, record, sealed);
    },
    // A step's ordinal is its place in the run.
    steps: () =>
      [...reading.folded.values()]
        .map(({ step }) => step)
        .toSorted((a, b) => a.ordinal - b.ordinal),
  };
};

/**
 * The steps of tasks that run `id`'s journal holds, in the order it
 * reached them, as far as its first `maxRecords` records tell, and whether
 * it holds more. Read from the engine's own history, so a test run's as a
 * run's, against the build it runs (`build`), which tells how it names
 * its steps (`sealedStepsOf`).
 */
export const tracedSteps = async (
  env: Env,
  viewer: string,
  workflowId: string,
  id: string,
  build: () => Promise<LoadedBuild>
): Promise<TracedSteps> => {
  // Even without values, the branch taken or a specific raise can reveal
  // a private answer. A manager can still see the run's overall status.
  if (!(await mayReadWorkflowData(env, workflowId, viewer))) {
    throw roleErrors.create("role.forbidden");
  }
  const stub = runObjectOf(env, id);
  let sealed: SealedSteps;
  try {
    sealed = sealedStepsOf(await build());
  } catch (error) {
    // A fault on the way (storage) fails the read, to be read again.
    if (!isExpectedError(error)) {
      throw error;
    }
    // Refused as it loads (workflow-builds.ts: a version from before a
    // format change, damaged or gone): with no table to place its steps
    // by, it shows none.
    log.error("workflow.trace_build_unreadable", {
      runId: id,
      ...errorFields(error),
    });
    return { steps: [], truncated: false };
  }
  const reading = traceReading(sealed);
  let after = 0;
  let read = 0;
  let more = true;
  while (more && read < maxRecords) {
    // oxlint-disable-next-line no-await-in-loop -- each read goes on from the one before
    const page = await stub.history({
      after,
      limit: Math.min(pageRecords, maxRecords - read),
    });
    if (page === undefined) {
      // Still starting: the engine has no record of it yet.
      return { steps: [], truncated: false };
    }
    ({ more } = page);
    // A page that says there is more but holds nothing would ask again
    // for the same page forever: what was read stands, as truncated.
    if (page.records.length === 0) {
      break;
    }
    for (const record of page.records) {
      read += 1;
      after = record.eventId;
      // oxlint-disable-next-line no-await-in-loop -- in the order the run journaled them
      await reading.fold(record);
    }
  }
  return { steps: reading.steps(), truncated: more };
};

/**
 * Marks reached, in `tasks`, each of `diagram`'s tasks that hold a list of
 * steps (an `if`, a `try`, a loop) one of whose tasks the run reached:
 * such a task has no steps of its own, its flow the run's code, so the
 * tasks inside it are what tell that the run reached it. Answers whether
 * any of `diagram`'s tasks, or a task inside one, was reached.
 */
const reachedAround = (
  diagram: readonly DiagramTask[],
  tasks: Map<string, WorkflowRunTrace["tasks"][number]>
): boolean => {
  let any = false;
  for (const task of diagram) {
    const inside = task.scopes
      .map((scope) => reachedAround(scope.tasks, tasks))
      .some(Boolean);
    if (inside && !tasks.has(task.id)) {
      tasks.set(task.id, { task: task.id, state: "reached", attempts: 0 });
    }
    any ||= inside || tasks.has(task.id);
  }
  return any;
};

/**
 * The raise task that failed run `runId`, by the code the engine kept of
 * its failure: the one raise of its build that seals that code, if any.
 * A raise's code is the build's own literal, never what the run read.
 */
const raiseThatEnded = async (
  env: Env,
  runId: string,
  built: () => Promise<LoadedBuild>
): Promise<string | undefined> => {
  const status = await runEngine(env).status(runId);
  const code =
    status?.status === "errored" ? (status.error.code ?? undefined) : undefined;
  if (code === undefined) {
    return undefined;
  }
  let build: LoadedBuild;
  try {
    build = await built();
  } catch (error) {
    // As where its steps were read (`tracedSteps`), the same load: a
    // fault fails the read; refused, no raise is known, and its steps
    // show as they are.
    if (!isExpectedError(error)) {
      throw error;
    }
    return undefined;
  }
  const raises = build.tasks.filter(
    (task) => task.kind === "raise" && task.error.code === code
  );
  return raises.length === 1 ? raises[0]?.id : undefined;
};

/**
 * The trace of run `runId` of workflow `id`, for `by`, who must build it:
 * its version's diagram and the tasks its journal reached.
 */
export const resourceRunTrace = async (
  env: Env,
  by: Acting,
  id: unknown,
  runId: unknown
): Promise<WorkflowRunTrace> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  // Its row alone: what it returned, which the trace doesn't show, isn't read.
  const run = await readableRun(env, by, workflow.id, runId);
  const definition = await workflowDefinition(
    env,
    by,
    workflow.id,
    run.version
  );
  const diagram = await drawnFor(
    env,
    by,
    workflow.id,
    checkedDocument(definition),
    run.version
  );
  // Past its retention, or once swept, no more of it is shown than of its
  // result (resource-runs.ts): the engine may still hold its journal a
  // moment longer, on its own clock.
  const receipt = await drizzle(env.DB)
    .select({ detailsRemovedAt: workflowStartReceipts.detailsRemovedAt })
    .from(workflowStartReceipts)
    .where(eq(workflowStartReceipts.id, run.id))
    .get();
  const removed = detailsRemoved({
    endedAt: run.endedAt,
    detailsRemovedAt: receipt?.detailsRemovedAt ?? null,
  });
  if (removed) {
    return {
      runId: run.id,
      version: run.version,
      status: run.status,
      diagram,
      tasks: [],
      steps: [],
      truncated: false,
      detailsRemoved: true,
    };
  }
  // Loaded once for the steps and the raise alike: both see one outcome.
  let build: Promise<LoadedBuild> | undefined;
  const builtOnce = async (): Promise<LoadedBuild> =>
    await (build ??= loadWorkflowBuild(env, workflow.id, run.version));
  const { steps, truncated } = await tracedSteps(
    env,
    by.userId,
    workflow.id,
    run.id,
    builtOnce
  );
  // A task's steps together: the most telling of their states, the most
  // attempts any made.
  const tasks = new Map<string, WorkflowRunTrace["tasks"][number]>();
  for (const step of steps) {
    const known = tasks.get(step.task);
    tasks.set(step.task, {
      task: step.task,
      state:
        known === undefined || rank[step.state] > rank[known.state]
          ? step.state
          : known.state,
      attempts: Math.max(step.attempts, known?.attempts ?? 0),
    });
  }
  // A raise has no step: the one whose sealed code the run failed with
  // is what ended it (the check holds each code to one raise).
  const raise =
    run.status === "failed"
      ? await raiseThatEnded(env, run.id, builtOnce)
      : undefined;
  if (raise !== undefined) {
    tasks.set(raise, { task: raise, state: "failed", attempts: 0 });
  }
  reachedAround(diagram.tasks, tasks);
  // A running run may wait for its AI provider (ai-waits.ts).
  const waits = await aiWaitsOf(
    drizzle(env.DB),
    run.status === "running" ? [run.id] : []
  );
  const aiProvider = waits.get(run.id);
  return {
    runId: run.id,
    version: run.version,
    status: run.status,
    diagram,
    tasks: [...tasks.values()],
    steps,
    truncated,
    detailsRemoved: false,
    ...(aiProvider === undefined ? {} : { aiProvider }),
  };
};

import type {
  AnyWorkflowRollbackContext,
  AnyWorkflowStepContext,
} from "../src/contracts.ts";
import type { RunNotification } from "../src/notifications.ts";
import { within } from "./helpers.ts";

/** One effect as the outside system received it. */
export interface Effect {
  run: string;
  label: string;
  key: string;
  attempt: number;
  /** For a step's effect: its attempt's `failedAttempts`. */
  failedAttempts?: number;
  /** What the outside system answered with. */
  receipt: string;
  /** When it arrived. */
  at: number;
  /** Its place among effects and handlers' ends (`tick`). */
  order?: number;
  /** For an undoing: what the rollback was given of its step. */
  undoing?: {
    stepKey: string;
    /** Its step's `ctx.failedAttempts`. */
    failedAttempts: number;
    step: { name: string; count: number };
    output: unknown;
    error: { name: string; message: string };
  };
}

/**
 * The outside world the test definitions act on: it records each effect
 * it receives, answers with a receipt, and can withhold the answer to a
 * given attempt (the effect happened; the step hasn't heard back). The
 * test and the run objects share this module's state: the Workers pool
 * runs the main Worker's objects in the test's isolate.
 */
export const effects: Effect[] = [];

/**
 * A count the effects, the alarm handlers' ends and a test's own marks
 * take their place in: their order, where the clock (which stands still
 * within a turn) could give two the same time.
 */
const ordering = { next: 0 };

export const tick = (): number => {
  ordering.next += 1;
  return ordering.next;
};

const holds = new Map<
  string,
  {
    held: PromiseWithResolvers<true>;
    release: PromiseWithResolvers<true>;
  }
>();

const holdKey = (run: string, label: string, attempt: number): string =>
  JSON.stringify([run, label, attempt]);

/**
 * Withholds the answer to `label`'s `attempt` in `run`. `held` resolves once
 * the effect arrived, and rejects naming it if it hasn't within the
 * helpers' deadline (`within`): well past the backoffs a test makes on
 * purpose (1 s, then 2 s), so a slow runner still gets there. The answer
 * goes out on `release()`.
 */
export const hold = (
  run: string,
  label: string,
  attempt = 1
): { held: Promise<true>; release: () => void } => {
  const entry = {
    held: Promise.withResolvers<true>(),
    release: Promise.withResolvers<true>(),
  };
  holds.set(holdKey(run, label, attempt), entry);
  return {
    held: within(`${label} of ${run}`, entry.held.promise),
    release: () => {
      entry.release.resolve(true);
    },
  };
};

export const effectsOf = (run: string, label?: string): Effect[] =>
  effects.filter(
    (effect) =>
      effect.run === run && (label === undefined || effect.label === label)
  );

/** An effect from inside a step: recorded, then answered with a receipt. */
export const effect = async (
  run: string,
  label: string,
  context: AnyWorkflowStepContext
): Promise<string> => {
  const receipt = `${label}#${effects.length + 1}`;
  effects.push({
    run,
    label,
    key: context.idempotencyKey,
    attempt: context.attempt,
    failedAttempts: context.failedAttempts,
    receipt,
    at: Date.now(),
    order: tick(),
  });
  const entry = holds.get(holdKey(run, label, context.attempt));
  if (entry !== undefined) {
    entry.held.resolve(true);
    await entry.release.promise;
  }
  return receipt;
};

/**
 * What the run objects' host took of their notifications, in the order it
 * took them (worker.ts).
 */
export const hostNotifications: RunNotification[] = [];

/**
 * Each batch of notifications the host took, with the activation fence as
 * the run stood when it took it (`WorkflowRun.generationOver`).
 */
export const hostFences: {
  run: string;
  statuses: string[];
  over: number | undefined;
}[] = [];

/** The fences the host was told with `run`'s batches, in order. */
export const fencesOf = (run: string) =>
  hostFences.filter((fence) => fence.run === run);

/**
 * What the host heard after each turn's writes of a run committed
 * (`WorkflowRun.committed`): the run as its journal then stood, in order.
 */
export const hostCommits: { run: string; status: string; events: number }[] =
  [];

/** What the host heard of `run`'s committed writes, in order. */
export const commitsOf = (run: string) =>
  hostCommits.filter((commit) => commit.run === run);

/** The statuses a run ends in. */
const endStatuses = new Set(["complete", "errored", "terminated"]);

/** Who waits for the host to hear which run's end. */
const hearingEnds = new Set<{ run: string; resolve: () => void }>();

/** The host heard `commit`: recorded, and whoever waits on its end told. */
export const heardCommit = (commit: (typeof hostCommits)[number]): void => {
  hostCommits.push(commit);
  if (!endStatuses.has(commit.status)) {
    return;
  }
  for (const waiter of hearingEnds) {
    if (waiter.run === commit.run) {
      hearingEnds.delete(waiter);
      waiter.resolve();
    }
  }
};

/** Resolves once the host heard `run`'s end committed. */
export const heardEnd = async (run: string): Promise<void> => {
  if (commitsOf(run).some(({ status }) => endStatuses.has(status))) {
    return;
  }
  const heard = Promise.withResolvers<true>();
  hearingEnds.add({
    run,
    resolve: () => {
      heard.resolve(true);
    },
  });
  await heard.promise;
};

/** How many more deliveries the host fails, by instance ID. */
export const notifyFailures = new Map<string, number>();

/** Instance IDs whose next delivery the host never answers. */
export const notifyHangs = new Set<string>();

export const notifiedOf = (run: string): RunNotification[] =>
  hostNotifications.filter((notification) => notification.instanceId === run);

/** Each run object whose alarm handler has returned, by its ID. */
export const handled: string[] = [];

/** The same, with each handler's place in that order. */
export const handledAt: { object: string; order: number }[] = [];

/**
 * The engine's warnings while `during` runs (log.ts writes them through
 * console.warn): each is an object with an `event`.
 */
export const warningsDuring = async (
  during: () => Promise<unknown>
): Promise<unknown[]> => {
  const { warn } = console;
  const seen: unknown[] = [];
  console.warn = (...args: unknown[]): void => {
    seen.push(...args.slice(0, 1));
  };
  try {
    await during();
  } finally {
    console.warn = warn;
  }
  return seen;
};

/** The event a warning names, if it is one of the engine's. */
export const eventOf = (warning: unknown): unknown =>
  typeof warning === "object" && warning !== null && "event" in warning
    ? warning.event
    : undefined;

/**
 * A rollback's effect, undoing `label`'s: recorded under the rollback's own
 * key and attempt, with what it was given of its step; held as an effect
 * is, as `undo-<label>`.
 */
export const undone = async (
  run: string,
  label: string,
  context: AnyWorkflowRollbackContext
): Promise<void> => {
  const undoing = `undo-${label}`;
  effects.push({
    run,
    label: undoing,
    key: context.idempotencyKey,
    attempt: context.attempt,
    receipt: `${undoing}#${effects.length + 1}`,
    at: Date.now(),
    undoing: {
      stepKey: context.ctx.idempotencyKey,
      failedAttempts: context.ctx.failedAttempts,
      step: { ...context.ctx.step },
      output: context.output,
      error: { name: context.error.name, message: context.error.message },
    },
  });
  const entry = holds.get(holdKey(run, undoing, context.attempt));
  if (entry !== undefined) {
    entry.held.resolve(true);
    await entry.release.promise;
  }
};

const checkpoints = new Map<string, number>();

/**
 * A wait in a definition outside any step (nothing journaled), which the
 * test can withhold like an effect's answer: `hold(run, label, n)` holds
 * the n-th time any activation of `run` reaches it.
 */
/** How many times any activation of `run` reached the checkpoint `label`. */
export const checkpointsReached = (run: string, label: string): number =>
  checkpoints.get(holdKey(run, label, 0)) ?? 0;

export const checkpoint = async (
  run: string,
  label: string
): Promise<number> => {
  const reached = (checkpoints.get(holdKey(run, label, 0)) ?? 0) + 1;
  checkpoints.set(holdKey(run, label, 0), reached);
  const entry = holds.get(holdKey(run, label, reached));
  if (entry !== undefined) {
    entry.held.resolve(true);
    await entry.release.promise;
  }
  return reached;
};

/** An effect from outside any step: a definition's own catch or finally. */
export const witness = (run: string, label: string): void => {
  effects.push({
    run,
    label,
    key: "",
    attempt: 0,
    receipt: "",
    at: Date.now(),
  });
};

/**
 * The clock the run objects measure an attempt's running time on
 * (`WorkflowRun.clock`): the real one, plus whatever a test's code has
 * moved it on by. Only ever forward, so every other measure stays true.
 */
const clockOffset = { ms: 0 };

export const measuredClock = (): number => Date.now() + clockOffset.ms;

/**
 * Code that runs for `ms` without awaiting anything, as the measured clock
 * sees it: a loop on that clock, which moves it on as it goes.
 */
export const busyFor = (ms: number): void => {
  const until = measuredClock() + ms;
  while (measuredClock() < until) {
    clockOffset.ms += 1;
  }
};

/** What a step's attempt read of its own lease, and when. */
export interface LeaseReading {
  readonly at: string;
  readonly lease: { generation: number; deadline: number } | undefined;
}

const leaseReadings = new Map<string, LeaseReading[]>();

/** Records what `run`'s attempt read of its lease at `at`. */
export const readLease = (run: string, reading: LeaseReading): void => {
  leaseReadings.set(run, [...(leaseReadings.get(run) ?? []), reading]);
};

/** What `run`'s attempts read of their leases, in order. */
export const leasesOf = (run: string): LeaseReading[] =>
  leaseReadings.get(run) ?? [];

// One activation: one execution of a run's definition, from the start,
// under one generation (run.ts says when there is one). Steps the journal
// has an outcome for return it; the first step without one runs.
//
// A sleep or an event wait that isn't due suspends the run: its deadline
// and the run's wake time are journaled, the alarm is set to that time,
// and the activation ends. The definition's call never settles, so none of
// the author's handlers (catch, finally, a `Settled` transport, a rejected
// sibling under `Promise.allSettled`) runs; the next activation replays to
// that call and resolves it. The driver learns of the suspension through
// `stopped`, a typed outcome of its own: nothing is thrown through the
// definition, and nothing is recognised by an error's name or message.
//
// A `do` step's attempt runs to its outcome or its timeout, whichever
// comes first. One that times out is ended in the journal as `timed_out`
// in the write that fails it: whatever it answers later is dropped, and
// only the step's latest attempt can journal an outcome. A failed attempt
// with retries left journals when the next is due, as an absolute time;
// one due later parks a top-level step. A nested retry waits inside its
// parent attempt, which cannot suspend. Once the definition has gone quiet (a
// macrotask after the last park or return) and every step still out is
// parked, the activation suspends until the earliest of them, as a wait
// does. Nothing of the run stays in memory between activations.
//
// An attempt the runtime cut off before its outcome was journaled (its
// object restarted or evicted, its activation taken over) failed nothing
// of its own: it spends none of the step's retries, adds nothing to its
// backoff, and is tried again at once. Only `maxCutOffs` (config.ts) such
// cut-offs are tried again; at the last, the step fails, not to be
// retried (`#endCutOffIn`). A step whose retry limit is 0 runs at most
// once: cut off, it fails without running again.
//
// Gone quiet means only that every sibling the definition reaches through
// microtasks (in the same turn, or after a step returns) has registered.
// A sibling it reaches only after a timer or I/O of its own (say `await
// scheduler.wait(1)` before a `do`) isn't seen in time: the run suspends
// without it, until the earliest parked step, and the next activation
// runs it then. Such a step runs late, never early, unless the
// definition says it is at work towards it (`step.busy`): then the
// activation waits for it. Likewise a parked
// step's retry may wait past its time for siblings still out to land:
// the step out is never cut off for it.
//
// Every call of the step API carries the attempt it comes from, if any,
// in its async context: a callback whose attempt has its outcome (one
// that timed out goes on regardless) can't journal, count or wait for
// anything. An attempt is claimed only if its deadline fits in what is
// left of the alarm handler's wall time (config.ts); one that doesn't is
// left for a fresh activation, whose first attempt always runs.
//
// Waits may wait together, and beside steps (GRA-955). A sleep or a wait
// that isn't due is journaled, with its deadline, the first time it is
// reached, and parks as a step's retry does: the activation suspends only
// once every call still out is parked, until the earliest of them, so no
// step out at its effect is suspended under, and every wait raced or
// awaited together is reached and journaled first. An event accepted for
// a parked wait while the activation still ran wakes the run at once. A
// wait reached inside a step's callback ends the run with a
// WorkflowParallelWaitError: its step would stay out while it waits.
//
// Outcomes reach the definition in the order they were first journaled
// (journal.ts, `createSettledOrder`), among the calls it has made: a
// replay holds one back while a call already made has an earlier one
// still to hand over, one per macrotask, so a race between calls made
// together (`Promise.race`, the first of several to land) has the same
// winner on every replay, whether its outcomes are read back from the
// journal or come due again at once. An outcome is never held for a call
// the definition hasn't made yet, so nothing waits on how long the
// definition takes to get there (`#inTurn`).
//
// A replay may suspend before it reaches every wait or retry the journal
// holds still waiting, for the same reason: it wakes no later than the
// first of them, and reaches it then (`journalWake`). A replay that
// reaches a wait other than the one the journal holds (another event type
// or duration) ends with a WorkflowReplayMismatchError: a `Halt`, through
// the same typed outcome, never a loop of activations.
//
// A pause asked for while the activation runs (the run is
// `waitingForPause`, run.ts) is taken at the safe boundaries: no attempt is
// claimed and no wait reached once it is asked for. A step that would
// claim one parks, as for a retry; a wait pauses the run where it is.
// Steps already out run to their outcome, journaled as ever. Once nothing
// is out but parked steps, the activation lets go of the run as `paused`,
// with no alarm, where it would otherwise suspend; should the pause be
// called off before that, the parked steps come due at once.
//
// A run rolling back (`rollingBack`, run.ts) is driven by a compensating
// activation. It replays the definition to get back the rollbacks its
// steps registered, as closures can't be journaled; in that replay no
// step runs. A step with a journaled outcome returns it, and one without
// never settles. Its forward effects are never made again. The replay is
// done once every rollback still to run is got back, or every step the
// journal holds was reached (one called from inside another's attempt is
// never reached again, as that attempt isn't). One not done within
// `rollbackReplayMs` (config.ts), or whose definition settled before it
// was (code outside any step failed this time), runs no rollback: the run
// waits that long and a fresh activation replays it anew, as that code
// may do otherwise later. `rollbackReplays` such replays in a row end the
// rolling back as errored, a RollbackReplayTimedOut. Then the rollbacks run one at a time, latest
// started step first, each as a
// step of type `rollback`: journaled, retried, timed out and fenced like
// any step, under a key of its own. One that succeeded isn't run again
// after a crash; one that fails, or that a replay done without it didn't
// get back, ends the rolling back as errored. A rollback can't call the
// step API. Only `delete` ends a rolling back that never does (run.ts).
//
// A step's result is kept as codec text, or as a stream's chunks
// (streams.ts), within the attempt: a stream's upload runs inside the
// attempt's deadline and its async scope, and only the attempt that still
// holds the step (latest, not ended, of a current activation) can store a
// chunk. A result the step can't keep (a value structured clone refuses, a
// stream that can't be read) is no failure to retry: it ends the run as
// Cloudflare ends it, with a WorkflowFatalError, journaled as the step's
// `fatal` outcome first, through a `Halt`. A failure of the engine's own
// storage while a result is kept or read back is a `Fault`, as for every
// other journal write: the watchdog recovers the run, and the definition
// never hears of it. A sensitive step's errors are redacted wherever they
// are kept: the step's, each attempt's, and the run's.
import { AsyncLocalStorage } from "node:async_hooks";

import { decode, encode, encodeStreamResult, streamResultOf } from "./codec.ts";
import type { StreamResult } from "./codec.ts";
import {
  defaultRetryDelayMs,
  delayFunctionTimeoutMs,
  maxCutOffs,
  readCall,
  retryDelayMs,
} from "./config.ts";
import type { RollbackWork, StepConfig, StepWork } from "./config.ts";
import type {
  AnyWorkflowStepContext,
  WorkflowDefinition,
  WorkflowError,
  WorkflowDuration,
  WorkflowEvent,
  EventMatch,
  WorkflowStep,
  WorkflowStepEvent,
} from "./contracts.ts";
import {
  defaultEventTimeoutMs,
  maxWaitMs,
  parseDuration,
  waitTimedOut,
} from "./durations.ts";
import { errorRecord, isNonRetryable, namedError, rebuild } from "./errors.ts";
import {
  assertEventType,
  assertStepName,
  eventMatchOf,
  readEventMatch,
  scheduleOf,
  stepKey,
} from "./identity.ts";
import {
  nestedOccurrence,
  readAttempt,
  readAttemptEnds,
  readConsumedEvent,
  readMatchingEvent,
  readNextEvent,
  readRollbackWorklist,
  readRun,
  readSettled,
  readStep,
  startRetentionIn,
} from "./journal.ts";
import type {
  AttemptRow,
  EventRow,
  RollbackItem,
  RunRow,
  StepRow,
  StepType,
} from "./journal.ts";
import { warnRecovered } from "./log.ts";
import { runNow } from "./run-time.ts";
import {
  discardChunks,
  isStoredWhole,
  isStream,
  persistStream,
  replayStream,
  StreamResultError,
} from "./streams.ts";
import type { Replay } from "./streams.ts";

/** What the definition did: returned, or threw. */
export type Settlement =
  | { ok: true; output: unknown }
  | { ok: false; error: unknown };

/** A later generation took over this activation. */
export const superseded = Symbol("superseded");
/** The run waits for its alarm; this activation let go of it. */
export const suspended = Symbol("suspended");
/** One of the engine's own storage calls failed; the watchdog recovers. */
export interface Fault {
  readonly fault: unknown;
}

/**
 * The definition did something this engine can't run on: its replay
 * strayed from what the journal holds, it waited on two things at once,
 * or a step returned what it can't keep. The run ends with `halt` as its
 * error; no handler of the author's sees it, and replaying would only do
 * the same again.
 */
export interface Halt {
  readonly halt: Error;
}

/** Why an activation stopped short of settling the run. */
export type Stop = typeof superseded | typeof suspended | Fault | Halt;

/** What of an activation's limits comes from its host. */
export interface ActivationLimits {
  readonly leaseMs: number;
  /**
   * How much of the alarm handler's wall time attempts may take, from its
   * start (config.ts): an attempt is claimed only if its deadline fits.
   */
  readonly handlerBudgetMs: number;
  /**
   * When the alarm handler running the activation started: its wall time
   * counts from there, whatever ran in it before the activation (run.ts).
   */
  readonly startedAt: number;
  /** The most bytes one step's stream result may hold. */
  readonly maxStreamBytes: number;
  /** The most bytes all of the run's stream results may hold. */
  readonly maxRunStreamBytes: number;
  /** How long a compensating replay may take (config.ts). */
  readonly rollbackReplayMs: number;
  /** How many replays in a row may end without the rollbacks (config.ts). */
  readonly rollbackReplays: number;
}

/** What a sensitive step's error message is, wherever it is kept. */
const redactedMessage = "[REDACTED]";

/**
 * A sleep or a wait reached from inside a step's callback: its step is
 * out at its effect for as long as it waits, so the run could never
 * suspend under it without the effect going out again on replay.
 */
const waitInStep = (kind: string, name: string): Error =>
  namedError(
    "WorkflowParallelWaitError",
    `The ${kind} ${JSON.stringify(name)} was reached inside a step's callback, which can't wait durably: its step stays out at its effect while it waits`
  );

/** A replay that reaches what the journal doesn't hold. */
const replayMismatch = (detail: string): Error =>
  namedError(
    "WorkflowReplayMismatchError",
    `The run's definition no longer replays as its journal recorded: ${detail}`
  );

/**
 * What a refused or suspended call gets: a promise that never settles.
 * Definition code can catch an error; it can't catch this, so it stays
 * where it stopped.
 */
const never = async (): Promise<never> =>
  await Promise.withResolvers<never>().promise;

/** What a guarded journal write returns when it failed. */
const failed = Symbol("failed");

interface StepIdentity {
  type: StepType;
  name: string;
  occurrence: number;
  /** The key its row is journaled with; drawn from the execution if absent. */
  key?: string;
}

const occurrenceKey = (type: StepType, name: string): string =>
  JSON.stringify([type, name]);

interface Claim {
  ordinal: number;
  attempt: number;
  key: string;
  /** The time allowed after applying the handler budget. */
  timeoutMs: number;
  /** When the attempt's timeout ends it. */
  deadline: number;
  /** The step's attempts before it that failed or timed out. */
  failedAttempts: number;
}

/** A failed attempt whose retry waits for the step's delay function. */
interface Asking {
  claim: Claim;
  /** The attempt's error, which the function is told. */
  error: string;
  /** The step's failed attempts, this one included: its backoff's count. */
  failures: number;
}

/**
 * What comes of a failed attempt once it is journaled: a retry, the delay
 * function to ask first, or the step's failure.
 */
type Landing = "retry" | { ask: Asking } | { failed: string };

/** A failed attempt's landing once any delay function has answered. */
type Settled = Exclude<Landing, { ask: Asking }>;

/** What comes next for a step, in this activation. */
type Next =
  | { claim: Claim }
  | { park: number; retry?: true }
  | Exclude<Landing, "retry">
  | null;

/** What a callback did, before its timeout or after it. */
type Answer =
  | { ok: true; value: unknown }
  | { ok: false; error: unknown }
  | { timedOut: true };

/** How a failed attempt failed, as the journal keeps it. */
interface AttemptFailure {
  error: string;
  ended: "failed" | "timed_out";
  /** False for a NonRetryableError or a value it can't keep. */
  retryable: boolean;
}

/**
 * A result the step can't keep: Cloudflare Workflows ends the run with
 * it, as a `WorkflowFatalError`, and the definition never hears of it.
 */
interface Fatal {
  /** What ended the run, in Cloudflare's words. */
  run: Error;
  /** What the step returned that couldn't be kept, for the journal. */
  detail: string;
}

/** How one attempt came out, as the journal keeps it. */
type AttemptOutcome =
  | { ok: true; value: string; stream?: StreamResult }
  | ({ ok: false } & AttemptFailure)
  | { fatal: Fatal }
  | { fault: unknown }
  | { superseded: true };

/** An attempt's outcome the journal keeps as the step's. */
type Committable = Extract<AttemptOutcome, { ok: boolean }>;

/** A step's value, once an attempt's outcome is journaled. */
interface Landed {
  ok: true;
  value: string;
  /** The step's ordinal, which a stream result is read back by. */
  ordinal: number;
}

/**
 * Marks what came of keeping a callback's stream within its attempt: no
 * value of the author's can carry this key.
 */
const keptStream = Symbol("kept stream");

interface KeptStream {
  readonly [keptStream]: AttemptOutcome;
}

const isKeptStream = (value: unknown): value is KeptStream =>
  typeof value === "object" && value !== null && keptStream in value;

/** A retry's delay, or why the step is spent instead. */
type Delay = { ms: number } | { error: string };

/**
 * The attempt a call of the step API comes from, through the callback's
 * async context. `live` is false once the attempt has an outcome (it
 * answered, or timed out), and for a delay function.
 */
interface AttemptScope {
  live: boolean;
  claim: Claim;
  children?: Map<string, number>;
  retries?: AbortController;
}

/** How a run's rolling back came out: what its run's status says of it. */
export type RollbackResult =
  | { readonly status: "complete" }
  | { readonly status: "errored"; readonly error: Error };

/** What a compensating activation reads before it replays. */
interface ReplayPlan {
  /** How many steps the replay is to reach. */
  total: number;
  /** Why the run rolls back, as error text. */
  trigger: string | null;
  /**
   * Whether `rollbackReplays` replays in a row began without getting the
   * rollbacks back: then no other begins.
   */
  giveUp: boolean;
  worklist: RollbackItem[];
}

/** A rollback the replay got back, with what it runs with. */
interface Registration {
  readonly work: RollbackWork;
  readonly config: StepConfig;
  /** The step's own context, as its latest attempt was given it. */
  readonly context: AnyWorkflowStepContext;
  /** The step's result as journaled, if it succeeded. */
  readonly value: string | null;
}

/** A rollback that calls the step API: the reference's error. */
const stepInRollback = (): Error =>
  namedError(
    "WorkflowFatalError",
    "Cannot execute steps during rollback phase"
  );

/** A rollback the replay didn't get back. */
const rollbackMissing = (item: RollbackItem): Error =>
  namedError(
    "RollbackMissing",
    `The rollback of step ${JSON.stringify(item.name)} (count ${item.occurrence}) wasn't registered when the run's definition was replayed`
  );

/**
 * What a step's thrown error is kept as: redacted for a sensitive step,
 * its name and code kept.
 */
const failureText = (record: WorkflowError, config: StepConfig): string =>
  JSON.stringify(
    config.sensitive ? { ...record, message: redactedMessage } : record
  );

/**
 * A step's result it can't keep, as Cloudflare words it. A sensitive
 * step's detail (a stream source's own message may carry its secret) is
 * redacted.
 */
const fatalOf = (
  identity: StepIdentity,
  config: StepConfig,
  failure: { detail: string; reason: string; detailInRun: boolean }
): { fatal: Fatal } => {
  const shown = config.sensitive ? redactedMessage : failure.detail;
  const run = `The execution of the Workflow instance was terminated, as the step "${identity.name}" ${failure.reason}`;
  return {
    fatal: {
      run: namedError(
        "WorkflowFatalError",
        failure.detailInRun ? `${run} ${shown}` : run
      ),
      detail: shown,
    },
  };
};

const attempts = new AsyncLocalStorage<AttemptScope>();

/** Whether `scope` is an attempt's that has its outcome; read each time. */
const hasEnded = (scope: AttemptScope | undefined): boolean =>
  scope?.live === false;

/**
 * What a step fails with at its last cut-off: its `maxCutOffs`th, or its
 * first when it allows no retries. Cloudflare's name for an attempt lost
 * to the engine, with a code of its own.
 */
const cutOffEnd = (noRetries: boolean): Error =>
  namedError(
    "WorkflowInternalError",
    noRetries
      ? "The step's attempt was cut off before its outcome was journaled (the object running it was restarted or evicted), and the step allows no retries, so it is not tried again"
      : `The step's attempts were cut off ${maxCutOffs} times before their outcome was journaled (the object running them was restarted or evicted), so it is not tried again`,
    "workflow.attempts_cut_off"
  );

/** A delay function's failure, as Cloudflare words it. */
const delayFailure = (identity: StepIdentity, reason: string): Delay => ({
  error: JSON.stringify(
    errorRecord(
      namedError(
        "NonRetryableDelayError",
        `The delay function for step "${identity.name}-${identity.occurrence}" ${reason}`
      )
    )
  ),
});

/** How a sleep or a wait came out, in this activation. */
type WaitOutcome =
  | { ok: true; event: EventRow | undefined }
  | { ok: false; error: string }
  /**
   * Not due: parked until `wake`, the event wait's type or match given; a
   * wait reached while a pause is asked for parks unjournaled, due at once.
   */
  | {
      park: number;
      eventType: string | null;
      eventMatch: string | null;
      deadline: number;
    }
  | { mismatch: string }
  | null;

/**
 * The earliest time still to come that the journal holds a wait due, or
 * a step's retry, of the definition's own steps (not a rollback, nor a
 * step called from inside another's attempt): what a suspension wakes
 * for at the latest, whether this activation reached it or not.
 *
 * A replay may suspend before it reaches everything the journal holds
 * still waiting: the definition reaches some of its calls only after a
 * timer or I/O of its own (a host's query before its step, a sandbox's
 * call coming back), which no check for quiet can see. That's no stray
 * to halt on, as host latency would decide it: the run wakes no later
 * than the first of them, and the replay then reaches it, late but
 * never early. One whose time has passed isn't waited for again: when
 * it is reached it is due at once, and a definition that no longer
 * reaches it (it took another way) wakes nothing over and over.
 */
const journalWake = (sql: SqlStorage, now: number): number => {
  const [row] = sql
    .exec<{ wake: number | null }>(
      `SELECT MIN(due) AS wake FROM (
         SELECT deadline AS due FROM steps
           WHERE state = 'waiting' AND type != 'rollback' AND nested = 0
         UNION ALL
         SELECT attempts.retry_at AS due FROM steps
           JOIN attempts ON attempts.ordinal = steps.ordinal
             AND attempts.attempt = steps.attempt
           WHERE steps.state = 'retrying' AND steps.type != 'rollback'
             AND steps.nested = 0
       ) WHERE due > ?`,
      now
    )
    .toArray();
  return row?.wake ?? Number.POSITIVE_INFINITY;
};

/**
 * What deciding to suspend came to: the run let go of (suspended or
 * paused), or nothing for an activation no longer current.
 */
type Suspension = "suspended" | "paused" | null;

/** What a wait journals when it is first reached. */
interface WaitPlan {
  type: "sleep" | "waitForEvent";
  name: string;
  deadline: (now: number) => number;
  eventType: string | null;
  /** What a `waitForMatch` takes, as `eventMatchOf` journals it. */
  eventMatch: string | null;
  /**
   * A sleep's duration or a wait's timeout, journaled to compare a replay
   * with; null for `sleepUntil`, whose time a definition may compute
   * afresh each replay. The deadline, not this, decides when it's due.
   */
  durationMs: number | null;
}

/** What `call` did, as a value: it never rejects. */
const answerOf = async (call: () => Promise<unknown>): Promise<Answer> => {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error };
  }
};

/** A timeout after `ms`, or never once `signal` aborts. */
const timeoutAfter = async (
  ms: number,
  signal: AbortSignal
): Promise<Answer> => {
  try {
    await scheduler.wait(Math.max(0, ms), { signal });
  } catch {
    // Aborted: what it timed answered first.
    return await never();
  }
  return { timedOut: true };
};

/**
 * What `call` did, or its timeout after `ms`, whichever comes first. The
 * deadline is taken and the timer started before any of the author's
 * code runs. A timer can't interrupt synchronous code, so an answer that
 * comes back past the deadline (by `clock`, the clock the deadline was
 * taken on) timed out, though it beat the timer. A call that throws
 * before it returns fails as one that rejects, and one that answers after
 * its timeout answers no one: its answer is a value, so even a late
 * rejection is never an unhandled one.
 *
 * On workerd the clock only moves with I/O, so code that never awaits any
 * looks instant to it; the host's CPU limit is what ends such code there.
 */
const answerWithin = async (
  call: () => Promise<unknown>,
  ms: number,
  clock: () => number
): Promise<Answer> => {
  const deadline = clock() + ms;
  const timer = new AbortController();
  const timedOut = timeoutAfter(ms, timer.signal);
  try {
    const answer = await Promise.race([answerOf(call), timedOut]);
    return clock() >= deadline ? { timedOut: true } : answer;
  } finally {
    timer.abort();
  }
};

/**
 * Refuses to journal a time that isn't one: a retry's time is computed
 * from config, and the alarm set to it must be a real time. Throwing in the
 * journal's write faults the activation, and nothing is written.
 */
const assertTime = (time: number | null): void => {
  if (time !== null && !Number.isFinite(time)) {
    throw new RangeError(`A retry's time came out as ${String(time)}`);
  }
};

/** What a step's callback, or its delay function, is told. */
const contextOf = (
  identity: StepIdentity,
  claim: Claim,
  config: StepConfig
): AnyWorkflowStepContext => ({
  step: { name: identity.name, count: identity.occurrence },
  attempt: claim.attempt,
  failedAttempts: claim.failedAttempts,
  idempotencyKey: claim.key,
  // A copy each time: what one callback does to it, the next never sees.
  config: structuredClone(config.context),
});

/**
 * The event a wait for `eventType` (a `waitForEvent`) or for `eventMatch`
 * (a `waitForMatch`) takes, if the run accepted one for it before
 * `deadline`; none for a sleep.
 */
const parkedEventFor = (
  sql: SqlStorage,
  eventType: string | null,
  eventMatch: string | null,
  deadline: number
): EventRow | undefined => {
  if (eventType !== null) {
    return readNextEvent(sql, eventType, deadline);
  }
  if (eventMatch !== null) {
    return readMatchingEvent(sql, readEventMatch(eventMatch), deadline);
  }
  return undefined;
};

/**
 * The event the waiting `step` takes, if the run accepted one for it
 * before `deadline`: by its type for a `waitForEvent`, by its match for a
 * `waitForMatch`; none for a sleep.
 */
const eventFor = (
  sql: SqlStorage,
  step: StepRow,
  deadline: number
): EventRow | undefined =>
  parkedEventFor(sql, step.event_type, step.event_match, deadline);

const stepEvent = <Payload>(event: EventRow): WorkflowStepEvent<Payload> => ({
  // SAFETY: what the sender sent, through the codec; the payload's type is
  // the author's claim, as it is on Cloudflare.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  payload: decode(event.payload) as Payload,
  timestamp: new Date(event.accepted_at),
  type: event.type,
});

// Taken once, when the module loads: nothing a definition later does to
// Date.prototype, Function.prototype or Reflect changes how a time is read.
// oxlint-disable-next-line typescript/unbound-method -- applied with the value as `this`, on purpose
const { getTime } = Date.prototype;
const { apply } = Reflect;

/** A Date's time through the built-in, or undefined for anything else. */
const timeOf = (value: unknown): number | undefined => {
  if (typeof value === "number") {
    return value;
  }
  try {
    // Throws for anything but a real Date, whatever it claims to be.
    const time: unknown = apply(getTime, value, []);
    return typeof time === "number" ? time : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Why the journaled wait `step` isn't the one `plan` describes: a replay
 * that reaches it otherwise has strayed from the run it replays.
 * Undefined when the journal agrees, and for a wait it doesn't hold yet.
 * Waits may wait together, so others waiting are no mismatch.
 */
const mismatchIn = (
  identity: StepIdentity,
  step: StepRow | undefined,
  plan: WaitPlan
): string | undefined => {
  const named = `the ${identity.type} ${JSON.stringify(identity.name)}`;
  if (step !== undefined) {
    // A wait the journal holds: it must be the same wait. Passing it
    // while the one the run suspended on waits is every replay's way.
    if (step.event_type !== plan.eventType) {
      return `${named} was for events of type ${JSON.stringify(step.event_type)}, and is now for ${JSON.stringify(plan.eventType)}`;
    }
    if (step.event_match !== plan.eventMatch) {
      return `${named} matched ${String(step.event_match).slice(0, 200)}, and now matches ${String(plan.eventMatch).slice(0, 200)}`;
    }
    if (step.duration_ms !== plan.durationMs) {
      return `${named} was given ${String(step.duration_ms)}ms, and is now given ${String(plan.durationMs)}ms`;
    }
    return undefined;
  }
  return undefined;
};

export class Activation {
  readonly #storage: DurableObjectStorage;
  readonly #run: RunRow;
  readonly #generation: number;
  readonly #limits: ActivationLimits;
  /** The clock an attempt's or a delay function's running time is measured on. */
  readonly #clock: () => number;
  /** Settled, superseded, suspended or faulted: every later call is refused. */
  #over = false;
  /**
   * The promises of the calls this activation left unsettled (`#never`),
   * kept for as long as it lives. Nothing else refers to one, and the
   * runtime lets go of such a promise once it collects it: the call it
   * belongs to then fails with "Promise will never complete", which a
   * definition running in an isolate takes for a failed call, though the
   * run only waits.
   */
  readonly #unsettled = new Set<PromiseWithResolvers<never>>();
  readonly #stop: (stop: Stop) => void;
  /** Resolves when the activation stopped without settling the run. */
  readonly stopped: Promise<Stop>;
  readonly #occurrences = new Map<string, number>();
  /**
   * Sleeps and waits of this activation that haven't settled: reached and
   * being resolved, or parked. One that parked never settles.
   */
  #waitsOut = 0;
  /**
   * This activation's parked waits: sleeps and event waits that aren't
   * due, each until its deadline. They count among the waits out; once
   * they and the parked steps are all that is out, the activation
   * suspends until the earliest is due.
   */
  #parkedWaits = 0;
  /**
   * The parked event waits, by their event type and deadline: an event
   * accepted for one before the activation suspends wakes the run at once.
   */
  readonly #parkedEventWaits: {
    eventType: string | null;
    eventMatch: string | null;
    deadline: number;
  }[] = [];
  /**
   * The definition's work outside the step API that it said will reach
   * the step API again (`step.busy`), not yet ended: the activation
   * doesn't suspend while there is any.
   */
  #busy = 0;
  /**
   * `do` calls of this activation that haven't returned: out at their
   * effect, parked, or handing their outcome back to a continuation that
   * may reach another step. The activation suspends only once the parked
   * ones are all that is out.
   */
  #callsOut = 0;
  /** Nested calls still driving their row in this activation. */
  readonly #runningChildren = new Map<string, Promise<true>>();
  /**
   * This activation's parked steps: steps whose next attempt comes later.
   * They count among the calls out; once they are all that is, the
   * activation suspends until the earliest is due.
   */
  #parkedCount = 0;
  #parkedWake = Number.POSITIVE_INFINITY;
  /** Whether a check for quiet waits for its macrotask. */
  #quietCheckDue = false;
  /**
   * The numbers (`settled`, journal.ts) of the outcomes this activation's
   * calls have reached and not yet handed to the definition: registered
   * in the synchronous turn a call is made, when its outcome is already
   * journaled, or once it is journaled. An outcome is handed over only
   * once none with a lower number is still owed (`#handOver`).
   */
  readonly #owed = new Set<number>();
  /**
   * Owed outcomes ready to be handed over, by number, each waiting for
   * its turn. Their calls count among those out, never parked: the
   * activation doesn't suspend while one is held.
   */
  readonly #held = new Map<number, () => void>();
  /** Whether `#handOver` is handing outcomes over. */
  #handingOver = false;
  /** When this activation's alarm handler started: its wall time's start. */
  /** Whether this activation has claimed an attempt yet. */
  #claimed = false;
  /** Whether this activation rolls the run back rather than runs it. */
  readonly #compensating: boolean;
  /** The rollbacks a compensating replay got back, by their step's ordinal. */
  readonly #registry = new Map<number, Registration>();
  /** The journaled steps a compensating replay has reached, by ordinal. */
  readonly #reached = new Set<number>();
  /** How many steps a compensating replay is to reach. */
  #replayTotal = Number.POSITIVE_INFINITY;
  /** The steps whose rollbacks a compensating replay is to get back. */
  readonly #awaited = new Set<number>();
  /** Resolves once a compensating replay is done. */
  readonly #replayed = Promise.withResolvers<true>();

  /** What the definition is handed as `step`. */
  readonly step: WorkflowStep;

  constructor(
    storage: DurableObjectStorage,
    run: RunRow,
    generation: number,
    limits: ActivationLimits,
    clock: () => number,
    compensating = false
  ) {
    this.#storage = storage;
    this.#run = run;
    this.#generation = generation;
    this.#limits = limits;
    this.#clock = clock;
    this.#compensating = compensating;
    const { promise, resolve } = Promise.withResolvers<Stop>();
    this.stopped = promise;
    this.#stop = resolve;
    // Every call goes through #toAuthor, the one place an outcome is
    // handed back to the definition.
    const doStep = async (name: string, ...rest: unknown[]): Promise<unknown> =>
      await this.#toAuthor(async () => await this.#do(name, rest));
    this.step = {
      // SAFETY: both of the contract's forms, told apart by `rest` (config.ts).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      do: doStep as WorkflowStep["do"],
      sleep: async (
        name: string,
        duration: WorkflowDuration
      ): Promise<void> => {
        await this.#toAuthor(async () => {
          await this.#sleep(name, duration);
        });
      },
      sleepUntil: async (
        name: string,
        timestamp: Date | number
      ): Promise<void> => {
        await this.#toAuthor(async () => {
          await this.#sleepUntil(name, timestamp);
        });
      },
      waitForEvent: async <Payload>(
        name: string,
        options: { type: string; timeout?: WorkflowDuration }
      ): Promise<WorkflowStepEvent<Payload>> =>
        await this.#toAuthor(
          async () => await this.#waitForEvent<Payload>(name, options)
        ),
      waitForMatch: async <Payload>(
        name: string,
        options: { match: readonly EventMatch[]; until: Date | number }
      ): Promise<WorkflowStepEvent<Payload>> =>
        await this.#toAuthor(
          async () => await this.#waitForMatch<Payload>(name, options)
        ),
      busy: () => this.#busyUntil(),
    };
  }

  /**
   * Counts the definition busy outside the step API until the function
   * returned is called (once; later calls do nothing): the activation
   * doesn't suspend meanwhile, so a call it reaches only after I/O of its
   * own (a host's query, a sandbox's round trip) is made in this
   * activation, as one reached through microtasks is. A quiet check for
   * suspending follows its end.
   */
  #busyUntil(): () => void {
    this.#busy += 1;
    let ended = false;
    return () => {
      if (ended) {
        return;
      }
      ended = true;
      this.#busy -= 1;
      this.#checkWhenQuiet();
    };
  }

  /**
   * Hands a call's outcome to the definition, its value or its error, only
   * if this activation is still current once the call is done. Every await
   * inside a call (the journal's writes, the alarm's) lets other calls of
   * the definition run, and one of them may have ended the activation: a
   * halt, a suspension, a later generation. Then the outcome is held back
   * and the call never settles, so no continuation, catch or finally of
   * the author's runs after the stop.
   */
  async #toAuthor<T>(call: () => Promise<T>): Promise<T> {
    // A call from a step's callback whose attempt has its outcome (it
    // answered, or timed out and goes on regardless) acts for nothing: it
    // never settles, journals nothing and counts no occurrence. Not
    // #refuse: this activation is still current, only that attempt is over.
    // Nested calls from an attempt still out are the reference's, and run.
    const caller = attempts.getStore();
    if (hasEnded(caller)) {
      return await this.#never();
    }
    let settled: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      // A compensating activation runs no step's attempt: a call from a
      // live attempt is a rollback's, which can't call the step API.
      if (this.#compensating && caller?.live === true) {
        throw stepInRollback();
      }
      settled = { ok: true, value: await call() };
    } catch (error) {
      settled = { ok: false, error };
    }
    const current = this.#write(() => this.#current());
    if (current === failed) {
      return await this.#never();
    }
    if (!current) {
      return await this.#refuse();
    }
    if (hasEnded(caller)) {
      // Called while its attempt was out, and answered after it ended: the
      // answer has no one to go to.
      return await this.#never();
    }
    if (!settled.ok) {
      throw settled.error;
    }
    return settled.value;
  }

  /** What a refused or suspended call gets: a promise that never settles. */
  async #never(): Promise<never> {
    const pending = Promise.withResolvers<never>();
    this.#unsettled.add(pending);
    return await pending.promise;
  }

  /** Whether this activation may still act: not over, not superseded. */
  #current(): boolean {
    return !this.#over && this.#holdsGeneration();
  }

  /**
   * Whether no later activation, and no command, has taken the run over:
   * the generation is this activation's, of this very run (one deleted
   * and created again under the same ID counts its generations afresh).
   */
  #holdsGeneration(): boolean {
    const run = readRun(this.#storage.sql);
    return (
      run?.generation === this.#generation && run.run_uid === this.#run.run_uid
    );
  }

  /**
   * Whether the run is still the one this activation was started for: not
   * deleted, nor deleted and created again. What a stale activation
   * records of itself is written only then, so it never lands on another
   * run's rows.
   */
  #ownsRun(): boolean {
    return readRun(this.#storage.sql)?.run_uid === this.#run.run_uid;
  }

  /** Whether a pause was asked for: the run is `waitingForPause`. */
  #pausing(): boolean {
    return readRun(this.#storage.sql)?.status === "waitingForPause";
  }

  /**
   * Ends the activation on something it can't run (`Halt`): the driver
   * settles the run with `error`, and the definition's call never settles.
   */
  async #halt(error: Error): Promise<never> {
    this.#haltNow(error);
    return await this.#never();
  }

  /** `#halt`, for a caller that can't wait on it: a stream's pull. */
  #haltNow(error: Error): void {
    this.#over = true;
    this.#stop({ halt: error });
  }

  /** The time now, as the run measures it (run-time.ts). */
  #now(): number {
    return runNow(this.#storage);
  }

  /** Records how this activation ended, if nothing has yet. */
  #recordEnd(ended: "superseded" | "faulted"): void {
    if (!this.#ownsRun()) {
      return;
    }
    this.#storage.sql.exec(
      "UPDATE activations SET ended_at = ?, ended = ? WHERE generation = ? AND ended_at IS NULL",
      this.#now(),
      ended,
      this.#generation
    );
  }

  /**
   * Ends this activation as superseded, now: a later generation took the
   * run (its caller already wrote `supersedeIn`) while its definition waits
   * on nothing of the engine's, or on a step still out (`restartActivation`,
   * `terminate`). Whatever it still calls is fenced.
   */
  supersede(): void {
    if (this.#over) {
      return;
    }
    this.#over = true;
    this.#stop(superseded);
  }

  /** Ends this activation as superseded, once. */
  #endSuperseded(): void {
    if (this.#over) {
      return;
    }
    this.#over = true;
    try {
      this.#recordEnd("superseded");
    } finally {
      this.#stop(superseded);
    }
  }

  /**
   * Ends this activation because the engine's own storage call failed.
   * The error never reaches the definition: a handler of the author's
   * would take a failed journal write for a failed step, or for none.
   * Whatever alarm is set stays (the watchdog, or the wake a suspension
   * set), and brings the run back with its deadlines as journaled.
   */
  #fault(fault: unknown): void {
    // The one trace of the failure outside the journal, which may be what
    // failed: the watchdog's activation retries.
    warnRecovered("workflow_activation_faulted", fault);
    this.#over = true;
    try {
      // Even once over: a halted activation whose run's end can't be
      // written ends here. One whose end is journaled already (a
      // suspension whose alarm write failed) keeps it: only an open row
      // is written.
      this.#recordEnd("faulted");
    } catch {
      // Storage is failing: the activation row stays open, as after a
      // crash. The fault itself is what `stopped` reports.
    }
    // A suspension whose alarm write failed was over before it could
    // report how it stopped. An earlier report stands.
    this.#stop({ fault });
  }

  /** Runs one of the engine's own journal writes, faulting if it throws. */
  #write<T>(write: () => T): T | typeof failed {
    try {
      return write();
    } catch (error) {
      this.#fault(error);
      return failed;
    }
  }

  /** `#endSuperseded`, for a caller that goes on however it is recorded. */
  #letGo(): void {
    try {
      this.#endSuperseded();
    } catch {
      // Only the record of it failed; the activation is over all the same.
    }
  }

  /** Refuses a call from this activation, which is over. */
  async #refuse(): Promise<never> {
    this.#letGo();
    return await this.#never();
  }

  #renewLease(now: number): void {
    this.#storage.sql.exec(
      "UPDATE run SET lease_until = ?",
      now + this.#limits.leaseMs
    );
  }

  /**
   * Sets the alarm. Called right after the journal write it goes with,
   * with no await between: one write, and alarms are set in the order of
   * the writes they go with. A failure faults the activation, never the
   * definition.
   */
  async #arm(time: number): Promise<void> {
    try {
      await this.#storage.setAlarm(time);
    } catch (error) {
      this.#fault(error);
      await this.#never();
    }
  }

  /**
   * Moves the run's lease, and the watchdog alarm with it, to a lease from
   * now, unless the activation is over: then the alarm is what its end set
   * (a suspension's wake, or none once settled), and a renewal issued after
   * that would replace it. Both come from one reading of the clock, which
   * moves on with I/O: the watchdog comes when the journal says it does.
   */
  async #renewWatchdog(): Promise<void> {
    if (this.#over) {
      return;
    }
    const now = this.#now();
    const renewed = this.#write(() => {
      if (this.#holdsGeneration()) {
        this.#renewLease(now);
      }
    });
    if (renewed === failed) {
      return await this.#never();
    }
    await this.#arm(now + this.#limits.leaseMs);
  }

  /**
   * Ends the failed attempt `claim` in the journal and says what comes
   * next for its step: a retry (its absolute time journaled here), a
   * delay function to ask (a provisional retry journaled here, so the
   * attempt is fenced now and recovery finds one consistent state), or
   * the step's failure once its retries are spent. Its retries and its
   * backoff count the step's failed attempts, never one cut off. Called
   * inside the transaction that found the attempt failed.
   */
  // oxlint-disable-next-line class-methods-use-this -- one of the step's journal writes, beside the others
  #endFailedIn(
    sql: SqlStorage,
    now: number,
    claim: Claim,
    config: StepConfig,
    failure: AttemptFailure
  ): Landing {
    const failures = claim.failedAttempts + 1;
    const retrying = failure.retryable && failures <= config.limit;
    let retryAt: number | null = null;
    let landing: Landing = { failed: failure.error };
    if (retrying && typeof config.delay === "function") {
      // Until the function answers, the retry is due after the default
      // delay: should the activation die while it asks, that is when the
      // retry comes, and the function is never asked again for this
      // attempt.
      retryAt = now + defaultRetryDelayMs;
      landing = { ask: { claim, error: failure.error, failures } };
    } else if (retrying && typeof config.delay === "number") {
      retryAt = now + retryDelayMs(config.backoff, config.delay, failures);
      landing = "retry";
    }
    assertTime(retryAt);
    discardChunks(sql, claim.ordinal, claim.attempt);
    // The attempt's end first, then its step's (history.ts).
    sql.exec(
      "UPDATE attempts SET ended_at = ?, ended = ?, error = ?, retry_at = ? WHERE ordinal = ? AND attempt = ?",
      now,
      failure.ended,
      failure.error,
      retryAt,
      claim.ordinal,
      claim.attempt
    );
    sql.exec(
      "UPDATE steps SET state = ?, value = NULL, error = ? WHERE ordinal = ?",
      retryAt === null ? "failed" : "retrying",
      retryAt === null ? failure.error : null,
      claim.ordinal
    );
    return landing;
  }

  /**
   * What comes next for a step, if this activation is current: its first
   * attempt, the next one (after a retry that is due, or one cut off
   * before its outcome was journaled), parking until a retry is due, or
   * the step's end. The journal is read in the same write that acts on
   * it, so what was read is what the write is for.
   *
   * An attempt cut off (the process died, the object was evicted or taken
   * over) spends none of the step's retries, and is retried at once
   * (`#endCutOffIn`): the attempts a step gets are bounded by its limit of
   * failures and by `maxCutOffs`, however often its activations die or
   * are taken over.
   */
  #nextAttempt(identity: StepIdentity, config: StepConfig): Next {
    return this.#storage.transactionSync((): Next => {
      if (!this.#current()) {
        return null;
      }
      const { sql } = this.#storage;
      const now = this.#now();
      if (this.#pausedHere()) {
        return { park: now };
      }
      const step = readStep(sql, identity);
      const deadline = this.#attemptDeadline(now, config);
      let ordinal: number;
      let attempt = 1;
      let key = identity.key ?? stepKey(this.#run.execution_uid, identity);
      if (step === undefined) {
        if (deadline === null) {
          return { park: now };
        }
        ordinal = this.#insertStep(identity, key, config);
      } else {
        const latest = readAttempt(sql, step.ordinal, step.attempt);
        if (latest === undefined) {
          throw new Error(`The journal lost the attempts of ${identity.name}`);
        }
        const ended = this.#endCutOffIn(sql, now, step, latest, config);
        if (ended !== undefined) {
          return ended;
        }
        const after = readStep(sql, identity);
        if (after?.state === "retrying") {
          const retryAt = readAttempt(
            sql,
            after.ordinal,
            after.attempt
          )?.retry_at;
          if (typeof retryAt !== "number") {
            throw new TypeError(
              `The journal lost the retry of ${identity.name}`
            );
          }
          if (now < retryAt) {
            return { park: retryAt, retry: true };
          }
        } else if (after?.state !== "running") {
          throw new Error(
            `The journal holds the step ${identity.name} as ${String(after?.state)}, with no attempt left to make`
          );
        }
        if (deadline === null) {
          return { park: now };
        }
        // A retry that is due, or an attempt cut off with cut-offs left.
        // The next goes out under the step's one key
        // (contracts.ts): an attempt that timed out or was cut off may
        // still have had its effect, and a receiver that deduplicates by
        // the key applies it once. Effect receipts stay stable across
        // attempts, as spec 43.6 asks; the attempt number is the fence.
        ({ ordinal } = step);
        attempt = step.attempt + 1;
        key = step.idempotency_key;
        // One cut off with no end is ended in the write that claims the
        // next (`#endCutOffIn`), never in one that parks: found again
        // later, its end would read as a timeout.
        sql.exec(
          "UPDATE attempts SET ended_at = ?, ended = 'superseded' WHERE ordinal = ? AND attempt = ? AND ended_at IS NULL",
          now,
          ordinal,
          step.attempt
        );
        sql.exec(
          "UPDATE steps SET attempt = ?, state = 'running' WHERE ordinal = ?",
          attempt,
          ordinal
        );
        // What an earlier attempt uploaded of a stream is no result: only
        // the committing attempt's chunks survive.
        discardChunks(sql, ordinal);
      }
      const claim: Claim = {
        ordinal,
        attempt,
        key,
        timeoutMs: deadline - now,
        deadline,
        failedAttempts: readAttemptEnds(sql, ordinal, attempt).failed,
      };
      sql.exec(
        "INSERT INTO attempts (ordinal, attempt, generation, started_at, deadline) VALUES (?, ?, ?, ?, ?)",
        claim.ordinal,
        claim.attempt,
        this.#generation,
        now,
        claim.deadline
      );
      this.#renewLease(now);
      this.#claimed = true;
      return { claim };
    });
  }

  /**
   * Whether a step claiming an attempt now stops at the pause asked for:
   * the safe boundary, where no attempt is claimed once a pause is asked
   * for. A step called from an attempt still out is part of the work
   * already out, and goes on.
   */
  #pausedHere(): boolean {
    return attempts.getStore()?.live !== true && this.#pausing();
  }

  /**
   * Journals a step's first attempt's row: its identity, key and config,
   * whether it registered a rollback, and whether it was called from
   * inside another step's attempt. Returns its ordinal.
   */
  #insertStep(identity: StepIdentity, key: string, config: StepConfig): number {
    return this.#storage.sql
      .exec<{ ordinal: number }>(
        "INSERT INTO steps (type, name, occurrence, idempotency_key, state, attempt, config, has_rollback, nested) VALUES (?, ?, ?, ?, 'running', 1, ?, ?, ?) RETURNING ordinal",
        identity.type,
        identity.name,
        identity.occurrence,
        key,
        config.journal,
        config.rollback ? 1 : 0,
        attempts.getStore()?.live === true ? 1 : 0
      )
      .one().ordinal;
  }

  /**
   * Judges the step's latest attempt if it has no outcome of its own while
   * this activation reaches the step: its activation is older, and was
   * over before the attempt journaled one. Returns what comes of it,
   * unless that is the next attempt: then undefined.
   *
   * - No end: its activation died or was taken over while it was out. An
   *   activation that lives to an attempt's deadline journals its timeout
   *   then (or `superseded`, below), so one with no end was cut off, at a
   *   time the journal doesn't hold: when it is found, whether before or
   *   after its deadline, tells nothing (a dead object's watchdog comes a
   *   lease after its last write, past a short deadline). The write
   *   that claims the next attempt ends it `superseded`, so a late answer
   *   or timeout from its activation, should that still run, writes
   *   nothing over it.
   * - `superseded` before its deadline: its answer came back in time to
   *   an activation that was over. Cut off as well.
   * - `superseded` at or past its deadline: its own activation saw it run
   *   out (its timer, or an answer too late), when it was no longer
   *   current to journal the timeout. It timed out: ended so, it counts
   *   against the step's retries, and the retry waits its backoff.
   *
   * A cut-off spends none of the step's retries and is retried at once:
   * a backoff would only hold up a run cut off by a deploy, and what
   * stops a step that kills its object is the count, not the pace. The
   * step's `maxCutOffs`th cut-off fails it instead, not to be retried, and
   * so does the first of a step whose retry limit is 0: it runs at most
   * once, for an effect that must not run twice.
   */
  #endCutOffIn(
    sql: SqlStorage,
    now: number,
    step: StepRow,
    latest: AttemptRow,
    config: StepConfig
  ): Exclude<Landing, "retry"> | undefined {
    const unanswered =
      latest.ended_at === null || latest.ended === "superseded";
    if (step.state !== "running" || !unanswered) {
      return undefined;
    }
    const timedOut =
      latest.ended_at !== null && latest.ended_at >= latest.deadline;
    const before = readAttemptEnds(sql, step.ordinal, step.attempt);
    const cutOffs = before.cutOff + 1;
    const noRetries = config.limit === 0;
    if (!timedOut && cutOffs < (noRetries ? 1 : maxCutOffs)) {
      return undefined;
    }
    const claim: Claim = {
      ordinal: step.ordinal,
      attempt: step.attempt,
      key: step.idempotency_key,
      timeoutMs: latest.deadline - latest.started_at,
      deadline: latest.deadline,
      failedAttempts: before.failed,
    };
    const landing = this.#endFailedIn(
      sql,
      now,
      claim,
      config,
      timedOut
        ? {
            error: JSON.stringify(errorRecord(waitTimedOut(claim.timeoutMs))),
            ended: "timed_out",
            retryable: true,
          }
        : {
            error: JSON.stringify(errorRecord(cutOffEnd(noRetries))),
            ended: "failed",
            retryable: false,
          }
    );
    this.#renewLease(now);
    return landing === "retry" ? undefined : landing;
  }

  // A top-level attempt that doesn't fit waits for a fresh activation,
  // unless it is already the first. A child can't suspend its parent:
  // if its own timeout doesn't fit, use the parent's remaining budget.
  #attemptDeadline(now: number, config: StepConfig): number | null {
    const deadline = now + config.timeoutMs;
    const end = this.#limits.startedAt + this.#limits.handlerBudgetMs;
    if (!this.#claimed || deadline <= end) {
      return deadline;
    }
    const parent = attempts.getStore();
    if (parent === undefined) {
      return null;
    }
    const remaining = Math.min(end, parent.claim.deadline);
    return remaining > now ? remaining : null;
  }

  /**
   * Whether the claimed attempt still holds its step: this activation is
   * current, and the attempt is the step's latest and not ended. The end
   * fences an attempt that stays the step's latest after its activation
   * is done with it: one that timed out is ended in the write that fails
   * it, while its callback, or its stream's upload, may go on and try to
   * store a chunk. What an attempt does while it doesn't hold its step
   * (commit, store a chunk) is refused.
   */
  #holds(claim: Claim): boolean {
    if (!this.#current()) {
      return false;
    }
    const { sql } = this.#storage;
    const latest = sql
      .exec<{ attempt: number }>(
        "SELECT attempt FROM steps WHERE ordinal = ?",
        claim.ordinal
      )
      .one();
    const attempt = readAttempt(sql, claim.ordinal, claim.attempt);
    return latest.attempt === claim.attempt && attempt?.ended_at === null;
  }

  /** Records that the attempt's answer was ignored, and drops its upload. */
  #ignore(claim: Claim, now: number): void {
    if (!this.#ownsRun()) {
      // The run was deleted: its rows went with it, and what holds this
      // ordinal now is another run's.
      return;
    }
    this.#storage.sql.exec(
      "UPDATE attempts SET ended_at = ?, ended = 'superseded' WHERE ordinal = ? AND attempt = ? AND ended_at IS NULL",
      now,
      claim.ordinal,
      claim.attempt
    );
    discardChunks(this.#storage.sql, claim.ordinal, claim.attempt);
  }

  /**
   * Journals the attempt's outcome if the attempt still holds its step;
   * otherwise records that its answer was ignored. A stream result is
   * journaled only if every chunk it names is stored, checked in the same
   * write. With a result, the observers' record of it (history.ts).
   */
  #commit(
    identity: StepIdentity,
    claim: Claim,
    config: StepConfig,
    outcome: Committable
  ): Landing | Landed | "incomplete" | null {
    return this.#storage.transactionSync(
      (): Landing | Landed | "incomplete" | null => {
        const { sql } = this.#storage;
        const now = this.#now();
        if (!this.#holds(claim)) {
          this.#ignore(claim, now);
          return null;
        }
        this.#renewLease(now);
        if (!outcome.ok) {
          return this.#endFailedIn(sql, now, claim, config, outcome);
        }
        if (
          outcome.stream !== undefined &&
          !isStoredWhole(sql, claim.ordinal, outcome.stream)
        ) {
          return "incomplete";
        }
        // The attempt's end first, then its step's: observers see them in
        // that order (history.ts).
        sql.exec(
          "UPDATE attempts SET ended_at = ?, ended = 'succeeded' WHERE ordinal = ? AND attempt = ?",
          now,
          claim.ordinal,
          claim.attempt
        );
        sql.exec(
          "UPDATE steps SET state = 'succeeded', value = ?, error = NULL WHERE ordinal = ?",
          outcome.value,
          claim.ordinal
        );
        return { ok: true, value: outcome.value, ordinal: claim.ordinal };
      }
    );
  }

  /**
   * Journals a step's fatal outcome, in one write with the check that the
   * attempt still holds its step: `fatal`, not `failed`, so a replay that
   * reaches it, should the run's end not follow (the process dies, its
   * write fails), halts the run with the same error rather than hand it
   * to the definition; and never retried. Then halts, so the driver ends
   * the run with it (and clears its wake and its alarm).
   */
  async #fail(claim: Claim, fatal: Fatal): Promise<never> {
    const journaled = this.#write(() =>
      this.#storage.transactionSync(() => {
        const { sql } = this.#storage;
        const now = this.#now();
        if (!this.#holds(claim)) {
          this.#ignore(claim, now);
          return false;
        }
        discardChunks(sql, claim.ordinal, claim.attempt);
        const error = JSON.stringify({
          ...errorRecord(fatal.run),
          detail: fatal.detail,
        });
        sql.exec(
          "UPDATE attempts SET ended_at = ?, ended = 'failed', error = ?, retry_at = NULL WHERE ordinal = ? AND attempt = ?",
          now,
          error,
          claim.ordinal,
          claim.attempt
        );
        sql.exec(
          "UPDATE steps SET state = 'fatal', value = NULL, error = ? WHERE ordinal = ?",
          error,
          claim.ordinal
        );
        return true;
      })
    );
    if (journaled === failed) {
      return await this.#never();
    }
    if (!journaled) {
      return await this.#refuse();
    }
    return await this.#halt(fatal.run);
  }

  /**
   * Keeps a stream result, inside its attempt: its chunks stored only
   * while the attempt holds its step, its reading stopped when the
   * attempt ends (an answer, a timeout) or the activation stops. The
   * stream's own failures are fatal; storage's are a fault.
   */
  async #keepStream(
    identity: StepIdentity,
    claim: Claim,
    config: StepConfig,
    stream: object,
    attemptEnded: Promise<unknown>
  ): Promise<AttemptOutcome> {
    let result: StreamResult | undefined;
    try {
      result = await persistStream(stream, {
        storage: this.#storage,
        ordinal: claim.ordinal,
        attempt: claim.attempt,
        holds: () => this.#holds(claim),
        owns: () => this.#ownsRun(),
        stopped: Promise.race([this.stopped, attemptEnded]),
        maxBytes: this.#limits.maxStreamBytes,
        maxRunBytes: this.#limits.maxRunStreamBytes,
      });
    } catch (error) {
      if (!(error instanceof StreamResultError)) {
        // The engine's own storage or hashing: not the step's doing.
        return { fault: error };
      }
      return fatalOf(identity, config, {
        detail: errorRecord(error).message,
        reason: "returned an invalid ReadableStream output.",
        detailInRun: true,
      });
    }
    return result === undefined
      ? { superseded: true }
      : { ok: true, value: encodeStreamResult(result), stream: result };
  }

  /**
   * A succeeded step's value, as its journal row keeps it: fresh. Storage
   * failing while a stream result is read back faults the activation, and
   * bytes that aren't what the commit named halt it; the reader hears of
   * neither, and its read never settles.
   */
  async #result(ordinal: number, value: string): Promise<unknown> {
    const stream = streamResultOf(value);
    if (stream === undefined) {
      return decode(value);
    }
    let replay: Replay;
    try {
      replay = await replayStream(this.#storage.sql, ordinal, stream, {
        fault: (error) => {
          this.#fault(error);
        },
        corrupt: (error) => {
          this.#haltNow(error);
        },
        // Read from a step's callback whose attempt has ended (it timed
        // out and goes on), or once this activation is over: it acts for
        // nothing, so it reads nothing more.
        stopped: () => this.#over || hasEnded(attempts.getStore()),
      });
    } catch (error) {
      this.#fault(error);
      return await this.#never();
    }
    if ("corrupt" in replay) {
      // A result the journal holds but can't give back: replaying again
      // would find the same, so the run ends with it, as on a fatal step.
      return await this.#halt(replay.corrupt);
    }
    return replay.stream;
  }

  /** Runs one attempt at the step: its callback, to an outcome. */
  async #runAttempt(
    identity: StepIdentity,
    config: StepConfig,
    claim: Claim,
    work: StepWork
  ): Promise<AttemptOutcome> {
    await this.#renewWatchdog();
    // The await above lets other calls of the definition run; one of them
    // may have ended this activation (a halt, a suspension). The callback
    // is the effect: it never runs for an activation that is over.
    const stillCurrent = this.#write(() => this.#current());
    if (stillCurrent === failed) {
      return await this.#never();
    }
    if (!stillCurrent) {
      return await this.#refuse();
    }
    // A callback still out at its deadline goes on (JavaScript can't be
    // stopped), but nothing it answers is looked at again, and nothing it
    // calls of the step API once the attempt has an outcome is answered.
    const context = contextOf(identity, claim, config);
    const scope: AttemptScope = { live: true, claim };
    // Ends with the attempt (its answer, its timeout): a stream still being
    // uploaded then stops reading, and stores nothing more.
    const attemptEnded = Promise.withResolvers<true>();
    let answer: Answer;
    try {
      answer = await answerWithin(
        async () =>
          await attempts.run(scope, async () => {
            const returned: unknown = await work(context);
            // A stream is kept within the attempt: its upload counts
            // against the attempt's deadline, in the attempt's scope.
            if (!isStream(returned)) {
              return returned;
            }
            const kept: KeptStream = {
              [keptStream]: await this.#keepStream(
                identity,
                claim,
                config,
                returned,
                attemptEnded.promise
              ),
            };
            return kept;
          }),
        claim.deadline - this.#now(),
        this.#clock
      );
    } finally {
      scope.live = false;
      scope.retries?.abort();
      attemptEnded.resolve(true);
    }
    if ("timedOut" in answer) {
      return {
        ok: false,
        error: JSON.stringify(errorRecord(waitTimedOut(claim.timeoutMs))),
        ended: "timed_out",
        retryable: true,
      };
    }
    if (answer.ok && isKeptStream(answer.value)) {
      return answer.value[keptStream];
    }
    if (answer.ok) {
      try {
        return { ok: true, value: encode(answer.value) };
      } catch (error) {
        // A value the journal can't keep is no failure to retry: the same
        // callback would only return it again. It ends the run, as on
        // Cloudflare.
        return fatalOf(identity, config, {
          detail: `Value returned from step "${identity.name}" is not serialisable: ${errorRecord(error).message}`,
          reason: "returned a value which is not serialisable",
          detailInRun: false,
        });
      }
    }
    // Read once: the retry decision and the stored error are the same
    // reading, whatever the error's getters answer another time.
    const record = errorRecord(answer.error);
    return {
      ok: false,
      error: failureText(record, config),
      ended: "failed",
      retryable: !isNonRetryable(record),
    };
  }

  /**
   * Asks the step's delay function, once, when the attempt `asking.claim`
   * that failed is due again, and journals what it says over the
   * provisional retry: the retry's time, or the step's failure. It is the
   * author's code, so it runs only while this activation is current, has
   * `delayFunctionTimeoutMs`, and nothing it calls of the step API is
   * answered. One that throws, takes too long or says something that
   * isn't a delay spends the step, as Cloudflare's NonRetryableDelayError.
   */
  async #askDelay(
    identity: StepIdentity,
    config: StepConfig,
    asking: Asking
  ): Promise<Settled | null> {
    const { delay } = config;
    if (typeof delay !== "function") {
      throw new TypeError(`The step ${identity.name} has no delay function`);
    }
    const current = this.#write(() => this.#current());
    if (current === failed) {
      return await this.#never();
    }
    if (!current) {
      return await this.#refuse();
    }
    const { claim } = asking;
    const ctx = contextOf(identity, claim, config);
    const answer = await answerWithin(
      async () =>
        await attempts.run(
          { live: false, claim },
          async () => await delay({ ctx, error: rebuild(asking.error) })
        ),
      delayFunctionTimeoutMs,
      this.#clock
    );
    let said: Delay;
    if ("timedOut" in answer) {
      said = delayFailure(
        identity,
        `did not return within ${delayFunctionTimeoutMs / 1000} seconds`
      );
    } else if (answer.ok) {
      try {
        const base = parseDuration(answer.value, "A retry delay");
        said = { ms: retryDelayMs(config.backoff, base, asking.failures) };
      } catch {
        said = delayFailure(
          identity,
          'returned an invalid delay value (expected a number of ms or a duration string like "30 seconds")'
        );
      }
    } else {
      said = delayFailure(
        identity,
        `threw an error: ${config.sensitive ? redactedMessage : errorRecord(answer.error).message}`
      );
    }
    const landing = this.#write(() => this.#journalDelay(claim, said));
    if (landing === failed) {
      return await this.#never();
    }
    return landing;
  }

  /**
   * Journals what a delay function said over the provisional retry, if
   * this activation is current and that retry still stands: the retry's
   * time, counted from when the attempt ended, or the step's failure.
   * Null when it no longer stands.
   */
  #journalDelay(claim: Claim, said: Delay): Settled | null {
    return this.#storage.transactionSync((): Settled | null => {
      if (!this.#current()) {
        return null;
      }
      const { sql } = this.#storage;
      const step = sql
        .exec<{ attempt: number; state: string }>(
          "SELECT attempt, state FROM steps WHERE ordinal = ?",
          claim.ordinal
        )
        .one();
      const ended = readAttempt(sql, claim.ordinal, claim.attempt);
      if (
        step.attempt !== claim.attempt ||
        step.state !== "retrying" ||
        typeof ended?.ended_at !== "number"
      ) {
        return null;
      }
      if ("ms" in said) {
        const retryAt = ended.ended_at + said.ms;
        assertTime(retryAt);
        sql.exec(
          "UPDATE attempts SET retry_at = ? WHERE ordinal = ? AND attempt = ?",
          retryAt,
          claim.ordinal,
          claim.attempt
        );
        return "retry";
      }
      sql.exec(
        "UPDATE steps SET state = 'failed', error = ? WHERE ordinal = ?",
        said.error,
        claim.ordinal
      );
      sql.exec(
        "UPDATE attempts SET retry_at = NULL WHERE ordinal = ? AND attempt = ?",
        claim.ordinal,
        claim.attempt
      );
      return { failed: said.error };
    });
  }

  // Replaying a settled parent skips its callback, so the definition must
  // skip the slots its children took. A retried parent instead finds each
  // child by its ordinal within that callback, independent of other parents.
  #readDo(name: string): { identity: StepIdentity; step: StepRow | undefined } {
    const { sql } = this.#storage;
    const parent = attempts.getStore();
    if (parent?.live === true) {
      parent.children ??= new Map();
      const count = (parent.children.get(name) ?? 0) + 1;
      parent.children.set(name, count);
      const key = `${this.#run.execution_uid}:nested:${parent.claim.ordinal}:${count}:${name}`;
      // A top-level call can park before it inserts its row.
      const reserved = this.#occurrences.get(occurrenceKey("do", name)) ?? 0;
      const occurrence = nestedOccurrence(sql, key, name, reserved);
      const identity: StepIdentity = { type: "do", name, occurrence, key };
      return { identity, step: readStep(sql, identity) };
    }
    for (;;) {
      const identity = this.#occurrence("do", name);
      const step = readStep(sql, identity);
      if (step?.nested !== 1) {
        return { identity, step };
      }
    }
  }

  /** The next occurrence of `name` among steps of `type`, from 1. */
  #occurrence(type: StepType, name: string): StepIdentity {
    const counter = occurrenceKey(type, name);
    const occurrence = (this.#occurrences.get(counter) ?? 0) + 1;
    this.#occurrences.set(counter, occurrence);
    return { type, name, occurrence };
  }

  /**
   * Parks a step until `wake`: its retry, or a fresh activation for an
   * attempt this one has no wall time left for. Its call doesn't settle in
   * this activation. The activation suspends once every step still out is
   * parked, so no step out at its effect is cut off by the suspension: a
   * parked step's retry may wait for its siblings to land.
   */
  async #park(wake: number): Promise<never> {
    this.#parkedCount += 1;
    this.#parkedWake = Math.min(this.#parkedWake, wake);
    this.#checkWhenQuiet();
    return await this.#never();
  }

  /**
   * Decides on suspending once the definition has gone quiet: a macrotask
   * later, so every call it makes in this turn, or in the microtasks that
   * turn queues, has registered first. Deciding at once would suspend
   * before a sibling the definition reaches next is seen, though that one
   * may be due sooner than the parked step, or due now. A sibling reached
   * only after the definition's own timer or I/O comes too late for this,
   * and runs in the next activation, late but never early (see the top of
   * this file). Scheduled only by
   * a park or a call's return, once at a time: a check never schedules
   * another, so nothing loops. The macrotask runs none of the author's
   * code, and what it decides goes through `#suspendIfParked`, which acts
   * only for an activation that is still current.
   */
  #checkWhenQuiet(): void {
    if (this.#quietCheckDue || this.#over) {
      return;
    }
    this.#quietCheckDue = true;
    void (async (): Promise<void> => {
      await scheduler.wait(0);
      this.#quietCheckDue = false;
      this.#suspendIfParked();
    })();
  }

  /**
   * Suspends the activation until the earliest parked step or wait is
   * due, once the parked ones are all that is out. The wake is journaled
   * and the alarm set in one synchronous turn.
   */
  #suspendIfParked(): void {
    const quiet =
      !this.#over &&
      this.#parkedCount + this.#parkedWaits > 0 &&
      this.#busy === 0 &&
      this.#callsOut === this.#parkedCount &&
      this.#waitsOut === this.#parkedWaits;
    if (!quiet) {
      return;
    }
    let wake = this.#parkedWake;
    const letGo = this.#write(() =>
      this.#storage.transactionSync((): Suspension => {
        if (!this.#current()) {
          return null;
        }
        const now = this.#now();
        if (this.#pausing()) {
          this.#pauseIn(this.#storage.sql, now);
          return "paused";
        }
        const { sql } = this.#storage;
        // A compensating replay runs none of the forward steps it holds.
        if (!this.#compensating) {
          wake = Math.min(wake, journalWake(sql, now));
        }
        // An event accepted for a parked wait (by its type or its match)
        // while this activation ran woke no one (`run.ts` wakes only a waiting run): the run wakes
        // for it now, not at the wait's deadline.
        if (
          this.#parkedEventWaits.some(
            ({ eventType, eventMatch, deadline }) =>
              parkedEventFor(sql, eventType, eventMatch, deadline) !== undefined
          )
        ) {
          wake = Math.min(wake, now);
        }
        this.#suspendIn(sql, now, wake);
        return "suspended";
      })
    );
    if (letGo === failed) {
      return;
    }
    if (letGo === null) {
      this.#letGo();
      return;
    }
    this.#over = true;
    // Issued now, in the turn of the write it goes with; `stopped` reports
    // the suspension once it is set, or the fault if it couldn't be.
    void (async (): Promise<void> => {
      await (letGo === "paused" ? this.#disarm() : this.#arm(wake));
      this.#stop(suspended);
    })();
  }

  /**
   * Registers the outcome journaled for `identity`, if there is one, as
   * owed to the definition: called in the synchronous turn its call was
   * made in, so of the calls a definition makes together (`Promise.race`,
   * `Promise.all`), none hands its outcome over before an earlier
   * journaled one it made beside it. The number, or null for none yet
   * (and for a nested step's, which is never ordered).
   */
  #owe(identity: StepIdentity): number | null {
    const number = readSettled(this.#storage.sql, identity);
    if (number !== null) {
      this.#owed.add(number);
    }
    return number;
  }

  /**
   * Gives up an outcome owed that won't be handed over after all (reading
   * it back threw), so the ones after it aren't held for it.
   */
  #forgo(number: number | null): void {
    if (number !== null && this.#owed.delete(number)) {
      void this.#handOver();
    }
  }

  /**
   * Waits for the turn of the outcome journaled for `identity` to reach
   * the definition: once no outcome journaled before it is still owed
   * (`#owed`), and a macrotask after the last handed over, so whatever
   * the definition does with that one in microtasks (a race settling, its
   * next call made and registered) is done first. The last await before
   * an outcome is handed back: nothing after it waits on I/O. An outcome
   * without a number (a nested step's) goes at once.
   *
   * Only outcomes of calls already made are waited for, never one the
   * definition hasn't reached: a replay can't tell a call that is still
   * coming (after a host's query, a sandbox's round trip, a timer) from
   * one that never will, so it never holds an outcome for one, and never
   * passes one over. Each held outcome waits only for calls already out
   * whose outcomes are journaled, which are handed over in turn, so none
   * is held for ever. A race between calls made together has the winner
   * it first had on every replay, however their outcomes are read back
   * or come due again; one decided by when the definition reaches a call
   * after I/O of its own isn't ordered (a host records such decisions
   * itself, as a step).
   */
  async #inTurn(identity: StepIdentity): Promise<void> {
    const settled = this.#write(() => this.#owe(identity));
    if (settled === failed) {
      return await this.#never();
    }
    if (settled === null) {
      return;
    }
    const turn = Promise.withResolvers<true>();
    this.#held.set(settled, () => {
      turn.resolve(true);
    });
    void this.#handOver();
    await turn.promise;
  }

  /**
   * Hands held outcomes over in their order, one per macrotask, for as
   * long as the first one owed is held. Runs once at a time.
   */
  async #handOver(): Promise<void> {
    if (this.#handingOver) {
      return;
    }
    this.#handingOver = true;
    try {
      for (;;) {
        const next =
          this.#owed.size === 0 ? undefined : Math.min(...this.#owed);
        const release = next === undefined ? undefined : this.#held.get(next);
        if (this.#over || next === undefined || release === undefined) {
          break;
        }
        this.#held.delete(next);
        this.#owed.delete(next);
        release();
        // oxlint-disable-next-line no-await-in-loop -- one outcome per macrotask, in order
        await scheduler.wait(0);
      }
    } finally {
      this.#handingOver = false;
    }
  }

  async #do(name: string, rest: unknown[]): Promise<unknown> {
    if (this.#compensating) {
      return await this.#replayDo(name, rest);
    }
    this.#callsOut += 1;
    try {
      return await this.#doAlone(name, rest);
    } finally {
      // Never reached by a step whose call never settles.
      this.#callsOut -= 1;
      // The calls still out may all be parked now, once the continuation
      // this outcome goes to has had its turn to reach its next step.
      this.#checkWhenQuiet();
    }
  }

  async #doAlone(name: string, rest: unknown[]): Promise<unknown> {
    const current = this.#write(() => this.#current());
    if (current === failed) {
      return await this.#never();
    }
    if (!current) {
      return await this.#refuse();
    }
    assertStepName(name);
    const { work, config } = readCall(rest);
    // Its outcome, if journaled, is owed from this turn on (`#owe`).
    const read = this.#write(() => {
      const { identity, step } = this.#readDo(name);
      const settles =
        (step?.state === "succeeded" && step.value !== null) ||
        (step?.state === "failed" && step.error !== null);
      return {
        identity,
        journaled: step,
        owed: settles ? this.#owe(identity) : null,
      };
    });
    if (read === failed) {
      return await this.#never();
    }
    const { identity, owed } = read;
    let { journaled } = read;
    // Checked whatever state the step is in, as a wait's are: a step
    // configured otherwise isn't the step the journal holds.
    if (journaled !== undefined && journaled.config !== config.journal) {
      return await this.#halt(
        replayMismatch(
          `the do ${JSON.stringify(name)} was configured ${String(journaled.config)}, and is now configured ${config.journal}`
        )
      );
    }
    // A parent can time out before its child. Let the original call
    // finish journaling, including any retry delay, before the new parent
    // reads the result or takes over a retry. Only a fresh activation
    // should treat an outstanding child as cut off.
    const { key } = identity;
    const running =
      key === undefined ? undefined : this.#runningChildren.get(key);
    if (running !== undefined) {
      await running;
      if (hasEnded(attempts.getStore())) {
        return undefined;
      }
      const latest = this.#write(() => readStep(this.#storage.sql, identity));
      if (latest === failed) {
        return await this.#never();
      }
      journaled = latest;
    }
    if (journaled?.state === "succeeded" && journaled.value !== null) {
      // What this step's work returned, through the codec or from storage,
      // as the attempt that journaled it returned it.
      let value: unknown;
      try {
        value = await this.#result(journaled.ordinal, journaled.value);
      } catch (error) {
        this.#forgo(owed);
        throw error;
      }
      await this.#inTurn(identity);
      return value;
    }
    if (journaled?.state === "failed" && journaled.error !== null) {
      await this.#inTurn(identity);
      throw rebuild(journaled.error);
    }
    if (journaled?.state === "fatal" && journaled.error !== null) {
      // The step's result couldn't be kept, and the run ends with that,
      // however this replay got here: never to the definition.
      return await this.#halt(rebuild(journaled.error));
    }
    return await this.#driveStep(identity, config, work);
  }

  async #driveStep(
    identity: StepIdentity,
    config: StepConfig,
    work: StepWork
  ): Promise<unknown> {
    const { key } = identity;
    if (key === undefined) {
      return await this.#attempts(identity, config, work);
    }
    const done = Promise.withResolvers<true>();
    this.#runningChildren.set(key, done.promise);
    try {
      return await this.#attempts(identity, config, work);
    } finally {
      this.#runningChildren.delete(key);
      done.resolve(true);
    }
  }

  #clockAdvanced?: AbortController;

  /** Recheck absolute retry times after the host advances the run clock. */
  wakeNestedRetries(): void {
    this.#clockAdvanced?.abort();
    this.#clockAdvanced = undefined;
  }

  // A caller out at its effect prevents suspension. Wait within its
  // attempt, cancelling a detached retry as soon as the caller ends.
  async #waitForAttempt(next: Extract<Next, { park: number }>): Promise<void> {
    const parent = attempts.getStore();
    if (parent === undefined) {
      return await this.#park(next.park);
    }
    if (next.retry !== true) {
      throw waitTimedOut(null);
    }
    parent.retries ??= new AbortController();
    this.#clockAdvanced ??= new AbortController();
    const advanced = this.#clockAdvanced.signal;
    try {
      await scheduler.wait(Math.max(0, next.park - this.#now()), {
        signal: AbortSignal.any([parent.retries.signal, advanced]),
      });
    } catch (error) {
      if (parent.live && !advanced.aborted) {
        throw error;
      }
    }
  }

  /** The step's attempts to its outcome, parking a top-level retry due later. */
  async #attempts(
    identity: StepIdentity,
    config: StepConfig,
    work: StepWork
  ): Promise<unknown> {
    if (hasEnded(attempts.getStore())) {
      return undefined;
    }
    const next = this.#write(() => this.#nextAttempt(identity, config));
    if (next === failed) {
      return await this.#never();
    }
    if (next === null) {
      return await this.#refuse();
    }
    if ("park" in next) {
      await this.#waitForAttempt(next);
      return await this.#attempts(identity, config, work);
    }
    let journaled: Landing | Landed | null;
    if ("claim" in next) {
      const { claim } = next;
      const outcome = await this.#runAttempt(identity, config, claim, work);
      if ("fault" in outcome) {
        this.#fault(outcome.fault);
        return await this.#never();
      }
      if ("superseded" in outcome) {
        // Superseded mid-upload: recorded as an answer ignored, like a
        // late one.
        this.#write(() => {
          this.#storage.transactionSync(() => {
            this.#ignore(claim, this.#now());
          });
        });
        return await this.#refuse();
      }
      if ("fatal" in outcome) {
        return await this.#fail(claim, outcome.fatal);
      }
      const committed = this.#write(() =>
        this.#commit(identity, claim, config, outcome)
      );
      if (committed === failed) {
        return await this.#never();
      }
      if (committed === "incomplete") {
        return await this.#fail(
          claim,
          fatalOf(identity, config, {
            detail: "Its stream output was stored incompletely",
            reason: "returned a ReadableStream output that couldn't be kept.",
            detailInRun: true,
          }).fatal
        );
      }
      journaled = committed;
    } else {
      journaled = next;
    }
    const landed: Settled | Landed | null =
      typeof journaled === "object" && journaled !== null && "ask" in journaled
        ? await this.#askDelay(identity, config, journaled.ask)
        : journaled;
    if (landed === null) {
      return await this.#refuse();
    }
    if (landed === "retry") {
      return await this.#attempts(identity, config, work);
    }
    // Owed from the turn it is journaled in, before anything else is
    // awaited, as a replay owes it from the turn it is called in: a step
    // journaled earlier is handed over earlier, however long its result
    // takes to read back (a stream's digest, say), so a race between steps
    // has the winner the journal holds, the first time as on every replay.
    const owed = this.#write(() => this.#owe(identity));
    if (owed === failed) {
      return await this.#never();
    }
    await this.#renewWatchdog();
    if ("failed" in landed) {
      await this.#inTurn(identity);
      throw rebuild(landed.failed);
    }
    let value: unknown;
    try {
      value = await this.#result(landed.ordinal, landed.value);
    } catch (error) {
      this.#forgo(owed);
      throw error;
    }
    await this.#inTurn(identity);
    return value;
  }

  /**
   * Suspends this activation: the run waits, with no activation, until
   * `wake`, the deadline of the wait it suspends on. Called in the
   * transaction that found the wait not due.
   */
  #suspendIn(sql: SqlStorage, now: number, wake: number): number {
    // A run rolling back stays so while its rollback waits for a retry.
    sql.exec(
      "UPDATE run SET status = ?, lease_until = NULL, wake_at = ?",
      this.#compensating ? "rollingBack" : "waiting",
      wake
    );
    sql.exec(
      "UPDATE activations SET ended_at = ?, ended = 'suspended' WHERE generation = ?",
      now,
      this.#generation
    );
    return wake;
  }

  /**
   * Lets go of the run as paused: nothing of this activation is out but
   * parked steps, and a pause was asked for. Called in the transaction
   * that found it so; the alarm is removed after it (#disarm).
   */
  #pauseIn(sql: SqlStorage, now: number): void {
    sql.exec(
      "UPDATE run SET status = 'paused', paused_at = ?, lease_until = NULL, wake_at = NULL",
      now
    );
    sql.exec(
      "UPDATE activations SET ended_at = ?, ended = 'paused' WHERE generation = ?",
      now,
      this.#generation
    );
  }

  /**
   * Removes the alarm, right after the write that paused the run: a paused
   * run has none. A failure faults the activation; the watchdog left
   * behind finds the run paused, and does nothing.
   */
  async #disarm(): Promise<void> {
    try {
      await this.#storage.deleteAlarm();
    } catch (error) {
      this.#fault(error);
      await this.#never();
    }
  }

  /**
   * Brings the wait `plan` describes to its outcome if it's due, or
   * suspends the activation on it: one transaction. The deadline is
   * journaled the first time the wait is reached and read back after; an
   * event is taken, if one is there to take, in the same write as the
   * outcome, so no event is taken twice and no wait takes two.
   */
  #resolveWait(identity: StepIdentity, plan: WaitPlan): WaitOutcome {
    return this.#storage.transactionSync((): WaitOutcome => {
      if (!this.#current()) {
        return null;
      }
      const { sql } = this.#storage;
      const now = this.#now();
      if (this.#pausing()) {
        // The safe boundary, before the wait is journaled or takes an
        // event: it parks, due at once, and the run pauses once nothing
        // else of this activation is out (`#suspendIfParked`). Should the
        // pause be called off first, the next activation reaches it again.
        return { park: now, eventType: null, eventMatch: null, deadline: now };
      }
      let step = readStep(sql, identity);
      // Checked before anything is written: a replay that strayed leaves
      // the journal as it found it.
      const mismatch = mismatchIn(identity, step, plan);
      if (mismatch !== undefined) {
        return { mismatch };
      }
      if (step === undefined) {
        sql.exec(
          "INSERT INTO steps (type, name, occurrence, idempotency_key, state, attempt, deadline, event_type, event_match, duration_ms) VALUES (?, ?, ?, ?, 'waiting', 1, ?, ?, ?, ?)",
          identity.type,
          identity.name,
          identity.occurrence,
          stepKey(this.#run.execution_uid, identity),
          plan.deadline(now),
          plan.eventType,
          plan.eventMatch,
          plan.durationMs
        );
        step = readStep(sql, identity);
      }
      if (step === undefined || step.deadline === null) {
        throw new Error(`The journal lost the wait ${identity.name}`);
      }
      if (step.state === "succeeded") {
        return { ok: true, event: readConsumedEvent(sql, step.ordinal) };
      }
      if (step.state === "failed" && step.error !== null) {
        return { ok: false, error: step.error };
      }
      // An event accepted before the deadline is on time, however late the
      // activation that hands it over runs.
      const event = eventFor(sql, step, step.deadline);
      if (event !== undefined) {
        sql.exec(
          "UPDATE events SET consumed_by = ? WHERE seq = ?",
          step.ordinal,
          event.seq
        );
        sql.exec(
          "UPDATE steps SET state = 'succeeded' WHERE ordinal = ?",
          step.ordinal
        );
        this.#renewLease(now);
        return { ok: true, event: { ...event, consumed_by: step.ordinal } };
      }
      if (now < step.deadline) {
        return {
          park: step.deadline,
          eventType: step.event_type,
          eventMatch: step.event_match,
          deadline: step.deadline,
        };
      }
      if (step.type === "sleep") {
        sql.exec(
          "UPDATE steps SET state = 'succeeded' WHERE ordinal = ?",
          step.ordinal
        );
        this.#renewLease(now);
        return { ok: true, event: undefined };
      }
      const error = JSON.stringify(errorRecord(waitTimedOut(step.duration_ms)));
      sql.exec(
        "UPDATE steps SET state = 'failed', error = ? WHERE ordinal = ?",
        error,
        step.ordinal
      );
      this.#renewLease(now);
      return { ok: false, error };
    });
  }

  /** A sleep or an event wait, from the definition's call to its outcome. */
  async #wait(plan: WaitPlan): Promise<EventRow | undefined> {
    if (this.#compensating) {
      return await this.#replayWait(plan);
    }
    // From inside a step's callback, a wait would hold its step out at its
    // effect for as long as it waits: never quiet, never suspended.
    if (attempts.getStore()?.live === true) {
      return await this.#halt(waitInStep(plan.type, plan.name));
    }
    // A wait that isn't due parks, as a step's retry does: the
    // activation suspends only once everything still out is parked, so
    // no step out at its effect is suspended under, and every sleep or
    // wait raced or awaited together is reached and journaled first.
    this.#waitsOut += 1;
    try {
      return await this.#waitAlone(plan);
    } finally {
      // Never reached by a wait that parked: its call never settles.
      this.#waitsOut -= 1;
      // What is still out may all be parked now, once the continuation
      // this outcome goes to has had its turn to reach its next call.
      this.#checkWhenQuiet();
    }
  }

  async #waitAlone(plan: WaitPlan): Promise<EventRow | undefined> {
    const current = this.#write(() => this.#current());
    if (current === failed) {
      return await this.#never();
    }
    if (!current) {
      return await this.#refuse();
    }
    const identity = this.#occurrence(plan.type, plan.name);
    // Its outcome, if it has one now (read back, or due now), is owed from
    // this turn on: before anything is awaited.
    const outcome = this.#write(() => {
      const resolved = this.#resolveWait(identity, plan);
      if (resolved !== null && "ok" in resolved) {
        this.#owe(identity);
      }
      return resolved;
    });
    if (outcome === failed) {
      return await this.#never();
    }
    if (outcome === null) {
      return await this.#refuse();
    }
    if ("mismatch" in outcome) {
      return await this.#halt(replayMismatch(outcome.mismatch));
    }
    if ("park" in outcome) {
      this.#parkedWaits += 1;
      this.#parkedWake = Math.min(this.#parkedWake, outcome.park);
      if (outcome.eventType !== null || outcome.eventMatch !== null) {
        this.#parkedEventWaits.push({
          eventType: outcome.eventType,
          eventMatch: outcome.eventMatch,
          deadline: outcome.deadline,
        });
      }
      this.#checkWhenQuiet();
      return await this.#never();
    }
    await this.#renewWatchdog();
    await this.#inTurn(identity);
    if (!outcome.ok) {
      throw rebuild(outcome.error);
    }
    return outcome.event;
  }

  async #sleep(name: string, duration: WorkflowDuration): Promise<void> {
    assertStepName(name);
    const ms = parseDuration(duration, "A sleep's duration");
    await this.#wait({
      type: "sleep",
      name,
      deadline: (now) => now + ms,
      eventType: null,
      eventMatch: null,
      durationMs: ms,
    });
  }

  async #sleepUntil(name: string, timestamp: Date | number): Promise<void> {
    assertStepName(name);
    const time = timeOf(timestamp);
    if (
      time === undefined ||
      !Number.isFinite(time) ||
      time - this.#now() > maxWaitMs
    ) {
      throw new TypeError(
        `sleepUntil takes a Date or a time in milliseconds, at most 365 days ahead: ${String(timestamp)}`
      );
    }
    const until = Math.ceil(time);
    await this.#wait({
      type: "sleep",
      name,
      // A time already past is due at once.
      deadline: () => until,
      eventType: null,
      eventMatch: null,
      durationMs: null,
    });
  }

  async #waitForEvent<Payload>(
    name: string,
    options: { type: string; timeout?: WorkflowDuration }
  ): Promise<WorkflowStepEvent<Payload>> {
    assertStepName(name);
    if (typeof options !== "object" || options === null) {
      throw new TypeError("waitForEvent takes a name and { type, timeout? }");
    }
    const eventType = assertEventType(options.type);
    // As Cloudflare's reference: any falsy timeout (0, "", null, none at
    // all) is the default.
    const timeoutGiven = Boolean(options.timeout);
    const timeoutMs = timeoutGiven
      ? parseDuration(options.timeout, "An event wait's timeout")
      : defaultEventTimeoutMs;
    const event = await this.#wait({
      type: "waitForEvent",
      name,
      deadline: (now) => now + timeoutMs,
      eventType,
      eventMatch: null,
      durationMs: timeoutMs,
    });
    if (event === undefined) {
      throw new Error(`The journal holds no event for the wait ${name}`);
    }
    return stepEvent<Payload>(event);
  }

  async #waitForMatch<Payload>(
    name: string,
    options: { match: readonly EventMatch[]; until: Date | number }
  ): Promise<WorkflowStepEvent<Payload>> {
    assertStepName(name);
    if (typeof options !== "object" || options === null) {
      throw new TypeError("waitForMatch takes a name and { match, until }");
    }
    const eventMatch = eventMatchOf(options.match);
    const time = timeOf(options.until);
    if (
      time === undefined ||
      !Number.isFinite(time) ||
      time - this.#now() > maxWaitMs
    ) {
      throw new TypeError(
        `waitForMatch waits until a Date or a time in milliseconds, at most 365 days ahead: ${String(options.until)}`
      );
    }
    const until = Math.ceil(time);
    const event = await this.#wait({
      type: "waitForEvent",
      name,
      deadline: () => until,
      eventType: null,
      eventMatch,
      durationMs: null,
    });
    if (event === undefined) {
      throw new Error(`The journal holds no event for the wait ${name}`);
    }
    return stepEvent<Payload>(event);
  }

  /**
   * Counts a journaled step as reached by a compensating replay; the
   * replay is done once it has reached as many as it is to.
   */
  #reach(row: StepRow): void {
    if (row.nested === 0) {
      this.#reached.add(row.ordinal);
    }
    if (this.#replayDone()) {
      this.#replayed.resolve(true);
    }
  }

  /**
   * Whether a compensating replay is done: every rollback still to run is
   * got back, or it reached every step the journal holds. A rollback it
   * hasn't got back by then it never will. A definition that settled
   * first isn't done: what failed outside any step may not fail again.
   */
  #replayDone(): boolean {
    if (this.#reached.size >= this.#replayTotal) {
      return true;
    }
    for (const ordinal of this.#awaited) {
      if (!this.#registry.has(ordinal)) {
        return false;
      }
    }
    return true;
  }

  /**
   * A `do` step in a compensating replay: never run. Its rollback, if it
   * registered one when it started, is got back; its journaled outcome is
   * returned, or thrown; one with none never settles, as one never
   * started.
   */
  async #replayDo(name: string, rest: unknown[]): Promise<unknown> {
    assertStepName(name);
    const call = readCall(rest);
    const read = this.#write(() => this.#readDo(name));
    if (read === failed || read.step === undefined) {
      return await this.#never();
    }
    const { identity, step: row } = read;
    if (row.config !== call.config.journal) {
      return await this.#halt(
        replayMismatch(
          `the do ${JSON.stringify(name)} was configured ${String(row.config)}, and is now configured ${call.config.journal}`
        )
      );
    }
    if (row.has_rollback === 1 && call.rollback !== undefined) {
      const ends = this.#write(() =>
        readAttemptEnds(this.#storage.sql, row.ordinal, row.attempt)
      );
      if (ends === failed) {
        return await this.#never();
      }
      this.#registry.set(row.ordinal, {
        work: call.rollback.work,
        config: call.rollback.config,
        context: contextOf(
          identity,
          {
            ordinal: row.ordinal,
            attempt: row.attempt,
            key: row.idempotency_key,
            timeoutMs: 0,
            deadline: 0,
            failedAttempts: ends.failed,
          },
          call.config
        ),
        value: row.state === "succeeded" ? row.value : null,
      });
    }
    // Checks the replay done too: the registration may have been the last.
    this.#reach(row);
    if (row.state === "succeeded" && row.value !== null) {
      return await this.#result(row.ordinal, row.value);
    }
    if (row.state === "failed" && row.error !== null) {
      throw rebuild(row.error);
    }
    return await this.#never();
  }

  /**
   * A sleep or a wait in a compensating replay: its journaled outcome,
   * never a new deadline, nor an event taken.
   */
  async #replayWait(plan: WaitPlan): Promise<EventRow | undefined> {
    const identity = this.#occurrence(plan.type, plan.name);
    const { sql } = this.#storage;
    const read = this.#write(() => {
      const row = readStep(sql, identity);
      return row === undefined
        ? undefined
        : {
            row,
            mismatch: mismatchIn(identity, row, plan),
            event: readConsumedEvent(sql, row.ordinal),
          };
    });
    if (read === failed || read === undefined) {
      return await this.#never();
    }
    if (read.mismatch !== undefined) {
      return await this.#halt(replayMismatch(read.mismatch));
    }
    this.#reach(read.row);
    if (read.row.state === "succeeded") {
      return read.event;
    }
    if (read.row.state === "failed" && read.row.error !== null) {
      throw rebuild(read.row.error);
    }
    return await this.#never();
  }

  /** Resolves when the compensating replay is done, or after `ms`. */
  async #replayedWithin(ms: number): Promise<void> {
    const timer = new AbortController();
    try {
      await Promise.race([
        this.#replayed.promise,
        (async (): Promise<void> => {
          try {
            await scheduler.wait(ms, { signal: timer.signal });
          } catch {
            // The replay was done first.
          }
        })(),
      ]);
    } finally {
      timer.abort();
    }
  }

  /**
   * Runs one step's rollback as a step of its own, `rollback`, to its
   * outcome: its value, or its failure thrown. A retry not due parks it.
   */
  async #compensateOne(
    item: RollbackItem,
    registration: Registration,
    trigger: string
  ): Promise<void> {
    const identity: StepIdentity = {
      type: "rollback",
      name: item.name,
      occurrence: item.occurrence,
      // Never the step's own: undoing an effect isn't making it again.
      key: `rollback:${item.idempotency_key}`,
    };
    const work: StepWork = async (context) => {
      const output =
        registration.value === null
          ? undefined
          : await this.#result(item.ordinal, registration.value);
      await registration.work({
        ctx: structuredClone(registration.context),
        error: rebuild(trigger),
        output,
        // oxlint-disable-next-line typescript/no-deprecated -- given as Cloudflare gives it
        stepName: `${item.name}-${item.occurrence}`,
        idempotencyKey: context.idempotencyKey,
        attempt: context.attempt,
      });
      // What a rollback returns is nobody's: nothing of it is kept, so
      // the work returns nothing.
    };
    // Counted as `#do` counts a step: a parked retry suspends the run once
    // it is all that is out.
    this.#callsOut += 1;
    try {
      await this.#attempts(identity, registration.config, work);
    } finally {
      this.#callsOut -= 1;
      this.#checkWhenQuiet();
    }
  }

  /**
   * Journals that a rollback the replay didn't get back failed, so every
   * later activation finds the rolling back ended the same way. Null when
   * this activation is no longer current.
   */
  #journalMissing(item: RollbackItem, error: Error): boolean | null {
    return this.#storage.transactionSync(() => {
      if (!this.#current()) {
        return null;
      }
      this.#storage.sql.exec(
        "INSERT INTO steps (type, name, occurrence, idempotency_key, state, attempt, error) VALUES ('rollback', ?, ?, ?, 'failed', 0, ?) ON CONFLICT (type, name, occurrence) DO UPDATE SET state = 'failed', error = excluded.error",
        item.name,
        item.occurrence,
        `rollback:${item.idempotency_key}`,
        JSON.stringify(errorRecord(error))
      );
      return true;
    });
  }

  /**
   * Lets go of a run whose replay wasn't done: it stays rolling back, and
   * a fresh activation replays it again after `rollbackReplayMs`. Nothing
   * is journaled of the rollbacks the replay hadn't got back; the replay
   * itself was counted before it began (compensate).
   */
  async #replayLater(): Promise<never> {
    const wake = this.#now() + this.#limits.rollbackReplayMs;
    const letGo = this.#write(() =>
      this.#storage.transactionSync(() => {
        if (!this.#current()) {
          return false;
        }
        this.#suspendIn(this.#storage.sql, this.#now(), wake);
        return true;
      })
    );
    if (letGo === failed) {
      return await this.#never();
    }
    if (!letGo) {
      return await this.#refuse();
    }
    this.#over = true;
    // The wake goes with the write that suspended the run.
    await this.#arm(wake);
    this.#stop(suspended);
    return await this.#never();
  }

  /**
   * Rolls the run back: replays `definition` to get back its steps'
   * rollbacks, then runs those still to run, latest started first, to
   * the first that fails. Settles with how that came out; never settles
   * when the activation stops first (a retry not due, a later generation,
   * a fault), as `execute` doesn't.
   */
  async compensate(definition: WorkflowDefinition): Promise<RollbackResult> {
    const plan = this.#write(() =>
      this.#storage.transactionSync((): ReplayPlan | null => {
        const { sql } = this.#storage;
        const run = readRun(sql);
        if (!this.#current() || run === undefined) {
          return null;
        }
        const worklist = readRollbackWorklist(sql);
        // Each replay is counted before it begins, in this write: one cut
        // off (the process killed, the handler out of time in code outside
        // any step) counts as surely as one that ran out of time. Past the
        // limit, none begins. One cut short by a duplicate alarm counts too:
        // accepted, as duplicate alarms are rare.
        const giveUp = run.rollback_replays >= this.#limits.rollbackReplays;
        if (worklist.length > 0 && !giveUp) {
          sql.exec(
            "UPDATE run SET rollback_replays = ?",
            run.rollback_replays + 1
          );
        }
        return {
          giveUp,
          total: sql
            .exec<{ steps: number }>(
              "SELECT COUNT(*) AS steps FROM steps WHERE type <> 'rollback' AND nested = 0"
            )
            .one().steps,
          trigger: run.rollback_trigger,
          worklist,
        };
      })
    );
    if (plan === failed) {
      return await this.#never();
    }
    if (plan === null) {
      return await this.#refuse();
    }
    if (plan.trigger === null) {
      return {
        status: "errored",
        error: new Error("The journal holds a run rolling back with no reason"),
      };
    }
    if (plan.worklist.length === 0) {
      // Every rollback ran already: nothing to replay for.
      return { status: "complete" };
    }
    if (plan.giveUp) {
      return {
        status: "errored",
        error: namedError(
          "RollbackReplayTimedOut",
          `The run's definition didn't replay to the steps to roll back in ${this.#limits.rollbackReplays} tries`
        ),
      };
    }
    const replayed = await this.#replay(definition, plan);
    if (replayed !== null) {
      return replayed;
    }
    return await this.#runWorklist(plan.worklist, plan.trigger);
  }

  /**
   * Replays `definition` to get back the rollbacks `plan` holds still to
   * run. Null once it did; how the rolling back ended, if replays that
   * didn't ran out; never settles when the run waits to replay again.
   */
  async #replay(
    definition: WorkflowDefinition,
    plan: ReplayPlan
  ): Promise<RollbackResult | null> {
    this.#replayTotal = plan.total;
    // The rollbacks to get back: those to run before one that ended the
    // rolling back already, which ends it again.
    for (const item of plan.worklist) {
      if (item.rollback_state === "failed" || item.rollback_state === "fatal") {
        break;
      }
      this.#awaited.add(item.ordinal);
    }
    if (this.#replayDone()) {
      this.#replayed.resolve(true);
    }
    void (async (): Promise<void> => {
      // Its outcome is nobody's: the run's end is journaled already.
      await this.execute(definition);
      // Done or not, there is nothing more to wait for.
      this.#replayed.resolve(true);
    })();
    await this.#replayedWithin(this.#limits.rollbackReplayMs);
    if (!this.#replayDone()) {
      return await this.#replayLater();
    }
    // A replay that got the rollbacks back: the count starts again. A run
    // whose replays alternate between done and not never reaches the
    // limit so, but each done replay runs a rollback attempt, and those
    // are bounded by each rollback's own retries and by `maxCutOffs`:
    // such a run still ends.
    const reset = this.#write(() =>
      this.#storage.transactionSync(() => {
        if (!this.#current()) {
          return false;
        }
        this.#storage.sql.exec("UPDATE run SET rollback_replays = 0");
        return true;
      })
    );
    if (reset === failed) {
      return await this.#never();
    }
    if (!reset) {
      return await this.#refuse();
    }
    return null;
  }

  /**
   * Runs the rollbacks still to run, latest started first, once a replay
   * got them back: to the first that fails, or that it didn't get back.
   */
  async #runWorklist(
    worklist: RollbackItem[],
    trigger: string
  ): Promise<RollbackResult> {
    for (const item of worklist) {
      if (item.rollback_state === "failed" || item.rollback_state === "fatal") {
        // Ended the rolling back before: the same end again.
        return {
          status: "errored",
          error:
            item.rollback_error === null
              ? rollbackMissing(item)
              : rebuild(item.rollback_error),
        };
      }
      const registration = this.#registry.get(item.ordinal);
      if (registration === undefined) {
        // The replay is done (#replayDone) without it: it reached every
        // step it was to, and never will get it back, so the rolling back
        // ends here, in every activation, as journaled, an attempt of it
        // still open or not.
        const missing = rollbackMissing(item);
        const journaled = this.#write(() =>
          this.#journalMissing(item, missing)
        );
        if (journaled === failed) {
          // oxlint-disable-next-line no-await-in-loop -- ends the loop
          return await this.#never();
        }
        if (journaled === null) {
          // oxlint-disable-next-line no-await-in-loop -- ends the loop
          return await this.#refuse();
        }
        return { status: "errored", error: missing };
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- one rollback at a time, in order
        await this.#compensateOne(item, registration, trigger);
      } catch (error) {
        return {
          status: "errored",
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    }
    return { status: "complete" };
  }

  /**
   * Journals how the run's rolling back ended, and the run's end with it:
   * errored or terminated, as it began, unless a later activation took
   * over (only the generation decides: the activation may be over on a
   * `Halt`), and removes the run's alarm. Never throws: a failed write
   * faults the activation (journaled, if storage lets it), and the
   * watchdog alarm, left as it was, brings a compensating activation back
   * to the same end.
   */
  async endCompensation(result: RollbackResult): Promise<void> {
    const outcome =
      result.status === "complete"
        ? { status: "complete" }
        : { status: "errored", error: errorRecord(result.error) };
    const ended = this.#write(() =>
      this.#storage.transactionSync((): number | null => {
        if (!this.#holdsGeneration()) {
          return null;
        }
        const now = this.#now();
        this.#storage.sql.exec(
          "UPDATE run SET status = COALESCE(rollback_end, 'errored'), rollback = ?, ended_at = ?, lease_until = NULL, wake_at = NULL",
          JSON.stringify(outcome),
          now
        );
        this.#storage.sql.exec(
          "UPDATE activations SET ended_at = ?, ended = 'settled' WHERE generation = ?",
          now,
          this.#generation
        );
        return startRetentionIn(this.#storage.sql);
      })
    );
    if (ended === failed) {
      // Faulted, logged and (if storage lets it) journaled: the watchdog
      // alarm, left as it was, brings the run back to end it again.
      return;
    }
    if (ended === null) {
      this.#letGo();
      return;
    }
    this.#over = true;
    await this.#armPurge(ended);
  }

  /**
   * Sets the alarm to purge the ended run, in the same turn as the write
   * that ended it. Never throws: the run's end is journaled, and an alarm
   * left as it was (the watchdog) finds it ended and sets this one again
   * (run.ts).
   */
  async #armPurge(purgeAt: number): Promise<void> {
    try {
      await this.#storage.setAlarm(purgeAt);
    } catch (error) {
      warnRecovered("workflow_alarm_set_failed", error);
    }
  }

  /** Runs the definition; resolves when it returns or throws. */
  async execute(definition: WorkflowDefinition): Promise<Settlement> {
    try {
      const event: WorkflowEvent = {
        payload: decode(this.#run.params),
        timestamp: new Date(this.#run.created_at),
        instanceId: this.#run.instance_id,
        workflowName: this.#run.definition,
        // Only a run a schedule started has it, as on the reference.
        ...(this.#run.schedule === null
          ? {}
          : { schedule: scheduleOf(this.#run.schedule) }),
      };
      return { ok: true, output: await definition.run(event, this.step) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  /**
   * Journals the run's end, unless a later activation took over, and
   * removes the run's alarm. `halted`: the activation stopped on a `Halt`,
   * so it is over already, and only the generation decides. Never throws:
   * a failed write faults the activation (journaled, if storage lets it),
   * and the watchdog alarm, left as it was, brings the run back to the
   * same end.
   */
  async settle(settlement: Settlement, halted = false): Promise<void> {
    let output: string | null = null;
    let failure: string | null = null;
    if (settlement.ok) {
      try {
        output = encode(settlement.output);
      } catch (error) {
        failure = JSON.stringify(errorRecord(error));
      }
    } else {
      failure = JSON.stringify(errorRecord(settlement.error));
    }
    const settled = this.#write(() =>
      this.#storage.transactionSync((): number | "rollingBack" | null => {
        if (!(halted ? this.#holdsGeneration() : this.#current())) {
          return null;
        }
        const now = this.#now();
        const { sql } = this.#storage;
        // The definition threw, and steps of it registered rollbacks: the
        // run rolls back before it ends (a halt doesn't, as on the
        // reference).
        if (
          !settlement.ok &&
          !halted &&
          failure !== null &&
          readRollbackWorklist(sql).length > 0
        ) {
          sql.exec(
            "UPDATE run SET status = 'rollingBack', error = ?, rollback_trigger = ?, rollback_end = 'errored', lease_until = NULL, wake_at = ?",
            failure,
            failure,
            now
          );
          sql.exec(
            "UPDATE activations SET ended_at = ?, ended = 'settled' WHERE generation = ?",
            now,
            this.#generation
          );
          return "rollingBack";
        }
        this.#storage.sql.exec(
          "UPDATE run SET status = ?, output = ?, error = ?, ended_at = ?, lease_until = NULL, wake_at = NULL",
          failure === null ? "complete" : "errored",
          output,
          failure,
          now
        );
        this.#storage.sql.exec(
          "UPDATE activations SET ended_at = ?, ended = 'settled' WHERE generation = ?",
          now,
          this.#generation
        );
        return startRetentionIn(sql);
      })
    );
    if (settled === failed) {
      // Faulted, logged and (if storage lets it) journaled: the watchdog
      // alarm, left as it was, brings the run back to write its end again.
      return;
    }
    if (settled === null) {
      this.#letGo();
      return;
    }
    this.#over = true;
    if (settled === "rollingBack") {
      try {
        // In the same write: the rolling back runs at once.
        await this.#storage.setAlarm(this.#now());
      } catch (error) {
        // The run is rolling back, journaled: the watchdog alarm, left as
        // it was, brings a compensating activation a lease from now.
        warnRecovered("workflow_alarm_set_failed", error);
      }
      return;
    }
    // In the same write as the outcome: what is left is its purge.
    await this.#armPurge(settled);
  }
}

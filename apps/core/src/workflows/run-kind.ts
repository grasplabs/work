import type { AuditEntry } from "@grasp-os/shared/audit";
import { identifierSchema } from "@grasp-os/shared/ids";
import type { RunId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import type { Authority } from "@grasp-os/shared/permissions";
import type { StepUse } from "@grasp-os/shared/workflows";
import type {
  EventMatch,
  WorkflowDuration,
  WorkflowStepConfig,
} from "@grasp-os/workerflow/contracts";
import type { AttemptLease } from "@grasp-os/workerflow/run";
import type { Email } from "postal-mime";
import { z } from "zod";

import type { DecisionOutcome, DecisionRun } from "../decisions/decisions.ts";
import type { AiWait, AiWaitRun } from "./ai-waits.ts";
import type { AttemptHost } from "./attempt-host.ts";
import type { AttemptAdmission, QuotaAttempt } from "./quotas.ts";
import type { Settled, StepError } from "./sealed-isolate.ts";

// What the run host (host.ts, `RunHost`) and a kind of run (sealed-run.ts)
// are to each other: the run and its attempts, what the host asks of the
// kind and of the dispatcher, and what the kind may ask of the host.

/**
 * The run a host serves, as the dispatcher loaded it: what every kind of
 * run has (`RunKind`). What its code may call is its kind's.
 */
export interface HostedRun {
  runId: RunId;
  /**
   * The root of its lineage, for a run another run started: from its
   * row, read on every load, so a restart or replay keeps it. None for a
   * run that is its own root.
   */
  rootRunId?: RunId;
  /**
   * The run its work is charged to, when another than its lineage root
   * (quotas.ts, `triggeredAccountClaimed`): from its row, as the root is. None for a run charged to its lineage's
   * own.
   */
  accountRunId?: RunId;
  /** Who the run acts for in this execution. */
  authority: Authority;
}

/**
 * The engine's `step`, as far as core uses it. Values are `unknown` here,
 * and checked as JSON where they are used.
 */
export interface RunStep {
  do: (
    name: string,
    config: WorkflowStepConfig,
    fn: (context?: unknown) => Promise<unknown>
  ) => Promise<unknown>;
  sleep: (name: string, duration: number) => Promise<void>;
  /** Sleeps until `timestamp`, in ms since the epoch: at once once past. */
  sleepUntil: (name: string, timestamp: number) => Promise<void>;
  waitForEvent: (
    name: string,
    options: { type: string; timeout: WorkflowDuration }
  ) => Promise<{ payload: unknown }>;
  /**
   * Waits until `until`, in ms since the epoch, for the oldest event of the
   * run's inbox that matches an entry of `match`: its type, and every
   * attribute it names (@grasp-os/workerflow's `waitForMatch`).
   */
  waitForMatch: (
    name: string,
    options: { match: readonly EventMatch[]; until: number }
  ) => Promise<{ payload: unknown; timestamp: Date }>;
}

/**
 * One attempt of a step, from when the engine claims it: who it is (its
 * number, its step's key in the engine, the generation of the activation
 * that claimed it, its deadline and a lease ID of core's own), and what
 * it met on its way (its provider's trouble, the waits its calls named, a
 * refusal). Its code reaches core only through the host minted for it
 * (`AttemptHost`), whose every call acts as this attempt, and only while
 * it holds (`RunHost.#holds`).
 */
export interface StepAttempt {
  /**
   * Its lease ID, drawn here and never sent to the isolate: what tells this
   * attempt from another of the same step.
   */
  leaseId: string;
  /** Its number, from 1, as the engine counts the step's attempts. */
  number: number;
  /**
   * Its step's attempts before it that failed, as the engine counts them
   * (`ctx.failedAttempts`): what its retries and the quota's attempts per
   * step count. One cut off (its activation died) isn't counted.
   */
  failedAttempts: number;
  /** Its step's place among the run's steps (`countedStep`), if counted. */
  ordinal?: number;
  /** Its step's idempotency key in the engine, which names its lease. */
  key: string;
  /** The generation of the activation that claimed it. */
  generation: number;
  /**
   * When the engine gives up on it, by the step's timeout: none of its
   * calls acts after it.
   */
  deadline: number;
  /** Whether its function has returned: its host acts no more. */
  over: boolean;
  /** Whether a call of it was refused as stale, and audited so, already. */
  staleAudited?: boolean;
  step: string;
  /**
   * What its model call's provider showed when the call failed on the
   * organization's own key (`aiWaitOf`): it refused the key, isn't
   * answering, or is limiting requests. The step then waits for it
   * (`keyMarkerOf`), whatever its code made of the failure.
   */
  aiTrouble?: AiWait;
  /**
   * How long, in ms, connect said its failed connector call should wait
   * before it is tried again (`retryWaitMsOf`): the step waits it out
   * (`throttledMarker`) when the attempt fails.
   */
  namedWaitMs?: number;
  /**
   * The first of its calls refused as one its review doesn't show, or
   * made from another attempt's code that had one refused: the attempt
   * fails with it, whatever its code made of the refusal.
   */
  refused?: Error;
  /**
   * What its kind failed it with for good (a sealed run's later attempt
   * of a step whose call went out once): the step fails with it, never
   * retried, whatever its code, and whatever its code made of it.
   */
  final?: Error;
  /** Whether a call of it was refused past its lineage's host calls, and audited so. */
  hostCallsAudited?: boolean;
  keptMessages?: Map<string, Email>;
  /** Whether the step has no retry left after it, as far as core can tell. */
  last: boolean;
}

/**
 * Why a run waits before running a step again: its model call failed on
 * the organization's own AI provider key (`ai_provider`, `keyRound`).
 */
type WaitReason = { reason: "ai_provider" } & AiWait;

export const decisionWaitSchema = z.object({
  decision: identifierSchema,
  timeout: z
    .int()
    .min(0)
    .max(365 * 86_400_000),
  last: z.boolean(),
});

/** What a decision's wait step asks: which decision, how long, whether last. */
export type DecisionWait = z.infer<typeof decisionWaitSchema>;

/** Where a test run's decisions are kept (`RunKind.decisionsKept`). */
export interface DecisionsKept {
  outcome: (decision: string, close: boolean) => Promise<DecisionOutcome>;
  deadline: (decision: string) => Promise<number>;
  lookMs: number;
}

/** How a host reaches back into the dispatcher (dispatcher.ts). */
export interface HostHooks {
  /**
   * Hears of each call of an attempt's function into the run's isolate as
   * it starts, with a promise that settles once the attempt's step ends in
   * this activation (done, or failed for good): so the run can tell, once
   * the Loader stops the isolate past its CPU time, whether an attempt was
   * cut off, and whether its step is to be retried (dispatcher.ts).
   */
  attemptCall?: (call: Promise<unknown>, stepDone: Promise<unknown>) => void;
  /**
   * The engine's lease of a step's attempt, while it holds, as the journal
   * says now (run-object.ts): none once the attempt has ended, a newer one
   * was claimed, or its activation is over.
   */
  leaseOf: (key: string, attempt: number) => AttemptLease | undefined;
  /**
   * The run's time, as the engine measures it (run-object.ts): what its
   * waits, decisions and attempts' deadlines are timed by here too. The
   * wall clock unless a test's run moved its clock on; the wall
   * clock without it.
   */
  now?: () => number;
  /**
   * For a draft's test run that simulates its waits: hears that it begins
   * to wait (`true`), so its object passes the wait as soon as it suspends
   * the run (run-object.ts), and that it waits no more.
   */
  simulatedWait?: (waits: boolean) => void;
  /**
   * Hears, once, that the run's isolate asked for what only code that
   * gets past the SDK could (a step its review doesn't show): the run
   * fails with `error`, whatever its code makes of the refusal.
   */
  tampered: (error: StepError) => void;
  /** Records that the run waits, and why. */
  waiting: (why: WaitReason) => Promise<void>;
  /**
   * Admits a step's attempt against its run lineage's quotas before its
   * code runs (quotas.ts, `admitAttempt`), throwing the refusal, or
   * answering what settles the attempt once its function has returned.
   * The dispatcher's always does; none only for a test's host of its own.
   */
  admitAttempt?: (attempt: QuotaAttempt) => Promise<AttemptAdmission>;
}

/**
 * What a run of one kind may do on the host (`RunHost`), and how the host
 * names it: the host runs any kind's steps, waits, holds and retries alike,
 * and leaves to its kind which steps it may run, who must still be there,
 * what its attempts' code may call, and the records that name the run.
 * A sealed run is the one kind (sealed-run.ts).
 */
export interface RunKind {
  /** The run, as every kind has it. */
  readonly run: HostedRun;
  /** Who the run is in its steps' audit entries, on what, and what each carries. */
  readonly audit: Required<Pick<AuditEntry, "actor" | "target">> & {
    detail: Readonly<Record<string, Json>>;
  };
  /** The run as its decisions name it (decisions.ts). */
  readonly decisionRun: DecisionRun;
  /**
   * Where the run's decisions are kept, for a test run's, which are never
   * the organization's (sealed-run.ts): how one stands, closing it with
   * `close`; its deadline; and how often the run looks at it besides its
   * wake, which a test's answer doesn't owe. Unset, decisions.ts keeps
   * them, under `decisionRun`.
   */
  readonly decisionsKept?: DecisionsKept | undefined;
  /** The run as its waits for its AI provider name it (ai-waits.ts). */
  readonly aiWaitRun: AiWaitRun;
  /**
   * Whether its steps and calls are audited: not a test's run, which
   * leaves nothing in the organization's audit log (fixture-runs.ts). A
   * refusal is audited either way, as tampering's evidence.
   */
  readonly stepsAudited: boolean;
  /**
   * Why step `step` may not run as `use` (a `do`, a sleep, a decision's
   * wait, a sleep until a deadline, a catch), or nothing when it may; for
   * a sleep, `time` is its length, and for a sleep until, its deadline.
   * The name is the isolate's to say, so a refusal is tampering
   * (`RunHost.#refuseStep`).
   */
  stepRefusal: (
    step: string,
    use: HostStepUse,
    time?: number
  ) => Error | undefined;
  /**
   * Refuses once the person the run acts for has left: checked before
   * every step, and wherever its kind's calls check it.
   */
  requirePerson: () => Promise<void>;
  /**
   * The host `attempt`'s code reaches core through, every call as it, and
   * each admitted against its lineage's host calls (`admission`).
   */
  attemptHost: (
    attempt: StepAttempt,
    admission: AttemptAdmission
  ) => AttemptHost;
  /**
   * Hears what `attempt` failed with, as its code reported it, while it
   * still held: a sealed run keeps it for a later attempt of a step whose
   * call goes out once (sealed-run.ts).
   */
  attemptFailed: (attempt: StepAttempt, error: StepError) => void;
  /**
   * Step `step`'s limits in place of what its code declared: a sealed
   * run's engine retries, and the longest an attempt may take, its task's
   * timeout or its catch's retry policy's attempt duration
   * (sealed-run.ts).
   */
  limitsOf: (step: string) => StepLimits;
  /**
   * What `attempt` settled with, as the host takes it, from what its
   * code reported (`result`): a sealed run's checks of what its step
   * records, and of the failures only its code reports (sealed-run.ts).
   */
  attemptSettled: (
    attempt: StepAttempt,
    result: Settled<unknown>,
    /** Whether the Loader cut it off past its CPU time: `result` is core's. */
    cut?: boolean
  ) => Promise<Settled<unknown>>;
  /**
   * Asked as `attempt`'s step is about to be recorded, its record accepted
   * (`attemptSettled`) and past every check of the host's, its lease held
   * and its code done: a sealed run writes what the step keeps in its
   * workflow's state (sealed-run.ts), only while `stillHolds` answers
   * true. The failure it answers fails the step instead.
   */
  stepRecording: (
    attempt: StepAttempt,
    stillHolds: () => boolean
  ) => Promise<StepError | undefined>;
  /**
   * Hears how step `step`, one it let start (`stepRefusal`), ended, fresh
   * or replayed, as every activation reaches it, in order: what it
   * recorded, or what it failed with in the end, past its retries, as the
   * engine journaled it.
   */
  stepEnded: (step: string, outcome: Settled<unknown>) => void;
  /**
   * What step `step`'s code is answered with when it failed with `error`
   * (a sealed run's: the failure's code and the platform's words for it,
   * never what its message held).
   */
  failureForCode: (step: string, error: StepError) => StepError;
  /**
   * The retry the host may run of step `step` after its round `round`
   * failed with `error`, under a catch's retry policy (sealed-run.ts);
   * none when it may not.
   */
  retryOffer: (
    step: string,
    error: StepError,
    round: number
  ) => RetryOffer | undefined;
  /**
   * The wait step `step` makes for one of the run's decisions, in place of
   * what its code asked (`wait`), or a refusal of it: a sealed run waits
   * only for the decision its task opened, until that decision's deadline
   * (sealed-run.ts).
   */
  decisionWait: (step: string, wait: DecisionWait) => DecisionWait | Error;
  /**
   * The outcome wait step `step` answers, from how its decision ended
   * (`outcome`), inside the step that records it: a sealed run takes an
   * answer only as its decision binding still allows it (sealed-run.ts),
   * and fails the step otherwise.
   */
  decisionTaken: (
    step: string,
    outcome: DecisionOutcome
  ) => Promise<DecisionOutcome>;
  /**
   * Refuses a durable wait the run may not wait, before it starts: a
   * sleep, a sleep until a deadline, an event wait, or a retry's backoff.
   * A test run's are held to its limit (sealed-run.ts).
   */
  requireWait: (wait: WaitLength) => void;
  /**
   * Whether the waits `requireWait` hears of pass at once, the run's clock
   * moved on by them: a draft's test run that asked for it. Never a wait
   * for load, nor for its AI provider: those are the platform's own.
   */
  readonly simulatesWaits: boolean;
  /**
   * What event wait step `step` takes from the run's own inbox, and how
   * long it waits from when it is first reached, decided by the kind
   * alone, its authority to take them checked first: a sealed run's
   * (sealed-run.ts).
   */
  eventWait: (step: string) => Promise<EventWaitPlan>;
}

/** What an event wait takes, and for how long (`RunKind.eventWait`). */
export interface EventWaitPlan {
  /** Engine types and attributes, any of which an event must match. */
  readonly match: readonly EventMatch[];
  /** How long it waits from when it was first reached, in ms. */
  readonly timeoutMs: number;
  /**
   * What reaching it does, once, before it waits, until its deadline
   * (`until`): a wait by a match registering for its events and taking a
   * kept one (event-waits.ts). Run as a step the engine journals, so a
   * replay does it no more.
   */
  readonly enter?: (until: number) => Promise<void>;
  /** What its end does, however it ends: it takes no more events. */
  readonly left?: () => Promise<void>;
}

/**
 * How an event wait ended (`RunHost.listen`), as `@grasp-os/sdk/workflow`'s
 * `EventWait` has it: the event it took, its envelope as the host minted
 * it, or that none came in time.
 */
export type EventWaitOutcome =
  | {
      timedOut: false;
      event: {
        id: string;
        type: string;
        source: string;
        subject?: string;
        time: string;
        data: Json;
      };
    }
  | { timedOut: true };

/** A durable wait as `RunKind.requireWait` hears of it: a length, or an end. */
export type WaitLength = { readonly ms: number } | { readonly until: number };

/** A step's engine retries, as a step's config has them. */
export interface StepRetries {
  limit: number;
  delay: number;
  backoff: "constant" | "linear" | "exponential";
}

/** A kind's own limits of a step (`RunKind.limitsOf`). */
export interface StepLimits {
  /** Its engine retries, whatever its code declared. */
  retries?: StepRetries;
  /** The longest an attempt may take, below what its code declared. */
  timeout?: number;
}

/**
 * How the host is asked to run a step: as the SDK's steps are
 * (`StepUse`), or as a sleep until the deadline its step recorded
 * (`sleepUntil`) or an event wait (`listen`).
 */
export type HostStepUse = StepUse | "sleepUntil" | "listen";

/** What a retry's decision step records (`RunHost.#retried`). */
export interface RetryDecision {
  /** Whether the step runs again. */
  retry: boolean;
  /** After how long. */
  delayMs: number;
}

/**
 * A retry the host may run of a failed step (`RunKind.retryOffer`): the
 * error its code's retry function decides on, and what the host decides
 * of what it chose, by the policy's limits (throwing a refusal of a
 * choice the build's code never makes).
 */
export interface RetryOffer {
  readonly error: Json;
  /** `choice` is `undefined` when its code failed to choose. */
  decided: (choice: unknown) => RetryDecision;
}

/**
 * The host's checks of a run's attempts, for its kind's calls (`RunKind`):
 * each as `RunHost`'s own of the same name. A plain object, never the
 * host's methods: the host is the isolate's RPC target, and these aren't
 * the isolate's to call.
 */
export interface HostControls {
  /** Fails once the run's isolate was caught tampering. */
  requireUntampered: () => void;
  /** Whether `attempt` may still act. */
  holds: (attempt: StepAttempt) => boolean;
  /** Refuses, as stale, a call of `attempt` that no longer holds. */
  requireCurrent: (attempt: StepAttempt, call: string) => Promise<void>;
  /** The refusal of a call of `attempt` once it no longer holds. */
  leaseRefusal: (
    attempt: StepAttempt,
    call: string
  ) => Promise<Settled<never> | undefined>;
  /** The refusal of a call of `attempt` past its lineage's host calls. */
  hostCallRefusal: (
    attempt: StepAttempt,
    admission: AttemptAdmission,
    call: string
  ) => Promise<Settled<never> | undefined>;
  /** The attempt running now, else `attempt` (`RunHost.#live`). */
  running: (attempt: StepAttempt) => StepAttempt;
  /** The run's time (`HostHooks.now`): what its deadlines are timed by. */
  now: () => number;
  /** Fails `attempt` and the one running now, as tampering. */
  refuseIn: (
    attempt: StepAttempt,
    error: Error,
    call: string,
    step?: string,
    binding?: string
  ) => Promise<never>;
  /** Records a refusal of a run's call, or of its step. */
  auditRefusal: (refusal: Refusal) => Promise<void>;
}

/** A refused call of a run, or step, as its audit entry names it. */
export interface Refusal {
  step: string | null;
  call: string | null;
  errorCode: string;
  binding?: string;
}

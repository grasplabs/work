import { isExpectedError } from "@grasp-os/shared/errors";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import {
  coreStepPrefix,
  executionErrors,
  isRetryable,
  paramsStep,
  maxAttemptTimeoutMs,
  maxStepRetries,
  workflowErrors,
} from "@grasp-os/shared/workflows";
import type { WorkflowStepConfig } from "@grasp-os/workerflow/contracts";
import { namedError } from "@grasp-os/workerflow/errors";
import { RpcTarget } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed } from "../audit/outbox.ts";
import { forSandbox } from "../bindings/bindings.ts";
import {
  decisionDeadline,
  decisionEventType,
  decisionOutcome,
} from "../decisions/decisions.ts";
import type { DecisionOutcome } from "../decisions/decisions.ts";
import { aiWaitEnded, aiWaitStarted } from "./ai-waits.ts";
import type { AiWait } from "./ai-waits.ts";
import type { AttemptHost } from "./attempt-host.ts";
import { storedEventSchema } from "./event-envelopes.ts";
import { quotaLimits } from "./quotas.ts";
import type { AttemptAdmission } from "./quotas.ts";
import { requireOwnEvidenceReadable } from "./resource-reads.ts";
import { recordEventPins } from "./run-evidence.ts";
import { decisionWaitSchema } from "./run-kind.ts";
import type {
  EventWaitOutcome,
  HostControls,
  HostHooks,
  HostStepUse,
  HostedRun,
  Refusal,
  RetryDecision,
  RetryOffer,
  RunKind,
  RunStep,
  StepAttempt,
  StepLimits,
  StepRetries,
} from "./run-kind.ts";
import type { Settled, StepError } from "./sealed-isolate.ts";
import {
  busyMarker,
  busyOf,
  isCoreMarker,
  isTimeout,
  keyRound,
  keyTimedOut,
  keyWaitStart,
  loadWaitAfter,
  loadWaitStart,
  markerOf,
  queueTimedOut,
  uncountedWaits,
  waitKeyOf,
  waitMarkerOf,
  waitStep,
  waitStepOf,
  waitStepPrefix,
} from "./step-waits.ts";
import type { Busy, CoreMarker, KeyWait, NamedWaits } from "./step-waits.ts";

// The engine a run's workflow code runs on, as core's side of it: the SDK's
// `WorkflowEngine` (its engine.ts) on the engine's `step` API
// (Workerflow, engine.ts). The
// run's main module (sealed-isolate.ts) sends each engine call here over RPC. The
// isolate is untrusted, so everything it sends is checked, and what it can
// do is only this run's: steps, waits and model calls, all as this
// run and this workflow, for the person it acts for while they are there.
//
// Errors cross as plain data both ways (`Settled`). The engine keeps only
// a failed step's name, message and a well-formed code, and RPC carries
// errors' fields as the runtime sees fit; the SDK recovers its error codes from the
// name, so the name must come back as it was sent. Core's own errors reach
// the isolate as the sandbox sees them: expected ones as they are, anything
// else as `internal.unexpected`.

/**
 * An admission that admits every attempt, with nothing to settle: a test's
 * host of its own, and a run an App's test started (fixture-runs.ts),
 * which counts nothing against the organization's quotas.
 */
export const unadmitted: AttemptAdmission = {
  attemptsAllowed: platformLimits.workflowAttemptsPerStep,
  hostCall: async () => {
    // Nothing is counted.
  },
  settle: async () => {
    // Nothing was held.
  },
};

/** What a step waited for load before an attempt (`#admit`). */
interface WaitedSoFar {
  /**
   * How long its rounds waited since it was last admitted: none if it
   * wasn't refused for load since (`LoadWait`).
   */
  waitedMs: number | undefined;
  /** How long a step may wait in all, in ms. */
  maxWaitMs: number;
}

/** A round of a step's wait (`#waitBefore`). */
interface WaitRound {
  round: number;
  /**
   * How long a busy step sleeps this round (admission.ts, `askAgainMs`),
   * or a throttled one (`throttledMarker`).
   */
  sleepMs: number;
}

/** Longest step name taken: a key and a decision's part fit well within. */
const maxStepName = 256;

/** Control characters, which the engine refuses in a step's name. */
const controlCharacter = /\p{Cc}/u;

const stepNameSchema = z
  .string()
  .min(1)
  .max(maxStepName)
  .refine((name) => !name.startsWith(coreStepPrefix), {
    message: `Step names starting with "${coreStepPrefix}" are core's`,
  })
  .refine((name) => !controlCharacter.test(name), {
    message: "Step names can't hold control characters",
  });

/**
 * The most a step may return, as JSON in UTF-8: a step's result limit
 * (spec 18.1), which is also what the engine records at most, failing the
 * whole run past it.
 */
const maxStepResultBytes = platformLimits.stepPayloadBytes;

const milliseconds = z
  .int()
  .positive()
  .max(365 * 86_400_000);

// What a step may declare: no more retries, and no longer an attempt,
// than the platform allows (spec 18.1). The SDK refuses wider ones where
// the step is written; code that gets past it is refused here, never
// held to less without saying so.
const doOptionsSchema = z.object({
  retries: z
    .object({
      limit: z.int().min(0).max(maxStepRetries),
      delay: milliseconds.optional(),
      backoff: z.enum(["constant", "linear", "exponential"]).optional(),
    })
    .optional(),
  timeout: z.int().positive().max(maxAttemptTimeoutMs).optional(),
});

/** A time, in ms since the epoch, as a sleep until it takes it. */
const timestampSchema = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

/** What an event wait recorded when it was first reached. */
const reachedAtSchema = z.strictObject({ at: timestampSchema });

/** What a decision wait recorded when it was first reached. */
const reachedSchema = z.object({ at: z.number(), answered: z.boolean() });

/** How a decision wait ended, as recorded (`DecisionOutcome`). */
const outcomeSchema = z.discriminatedUnion("answered", [
  z.object({
    answered: z.literal(true),
    approved: z.boolean(),
    by: z.string(),
    payload: z.json().nullable(),
  }),
  z.object({ answered: z.literal(false) }),
]);

/**
 * An error code the audit log may name: shaped like the platform's
 * (`permission.denied`), and short. Workflow code can put anything in an
 * error's `code`, and the log keeps no free text.
 */
const codePattern = /^[a-z][a-z_]*(?:\.[a-z][a-z_]*)+$/u;
const maxCodeLength = 64;
const auditableCode = (code: unknown): string | undefined =>
  typeof code === "string" &&
  code.length <= maxCodeLength &&
  codePattern.test(code)
    ? code
    : undefined;

/** The most of an isolate's error that is kept. */
const maxErrorName = 100;
const maxErrorMessage = 2000;

/** An error the isolate sent, cut to size, with only a well-formed code. */
const isolateErrorSchema = z
  .object({
    name: z.string(),
    message: z.string(),
    code: z.unknown().optional(),
  })
  .transform(({ name, message, code }): StepError => {
    const kept = auditableCode(code);
    return {
      name: name.slice(0, maxErrorName),
      message: message.slice(0, maxErrorMessage),
      ...(kept === undefined ? {} : { code: kept }),
    };
  });

/** How a step's function ended, as the isolate reports it. */
const settledSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), error: isolateErrorSchema }),
]);

/**
 * What the isolate sent, as `schema` has it; `workflow.invalid` when it
 * doesn't fit (a step name of core's, say).
 */
const checked = <Schema extends z.ZodType>(
  schema: Schema,
  value: unknown
): z.output<Schema> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw workflowErrors.create("workflow.invalid");
  }
  return parsed.data;
};

/**
 * How a call into the isolate ended, as it reports it; a report that isn't
 * one is a failure.
 */
export const fromIsolate = (value: unknown): Settled<unknown> => {
  const parsed = settledSchema.safeParse(value);
  return parsed.success
    ? parsed.data
    : {
        ok: false,
        error: {
          name: "Error",
          message: workflowErrors.create("workflow.invalid").message,
          code: "workflow.invalid",
        },
      };
};

/** The delay before a step's first retry when the SDK names none. */
const defaultRetryDelayMs = 10_000;

/**
 * A step's retries when the SDK names none: the platform's, never the
 * engine's own default (5, one attempt more than a step may have, which
 * its admission would refuse after minutes of backoff, failing the step
 * with that refusal instead of its own error).
 */
const defaultRetryLimit = maxStepRetries;

/**
 * The step config the engine takes: what the SDK gave, its defaults
 * where it gave none, as the engine journals it.
 *
 * An attempt always runs under a timeout of the platform's, a minute when
 * the step declares none (spec 18.1's active wall time): the engine's own
 * default is ten minutes, and the engine ends an attempt at its timeout,
 * whatever its code still does. The engine journals a step's config, and
 * a replay must give it the same, so any change to what this returns for
 * a step (a clamp, another default, another `defaultRetryDelayMs`) halts
 * the runs in flight that journaled the old one on replay.
 *
 * Its retries are always given too: what the step declared, at most
 * `maxStepRetries` (`doOptionsSchema`), or `defaultRetryLimit`. The
 * ceiling on its failed attempts (spec 18.1's five, or the operator's
 * lower one) is enforced as each attempt is admitted (quotas.ts,
 * `admitAttempt`), which refuses an attempt past it, and `#admit` takes
 * it into account for `StepAttempt.last`. An attempt cut off (its
 * activation died) counts against neither, as it spends none of the
 * engine's retries: the engine fails the step at its `maxCutOffs`th
 * cut-off (10), or at its first when its retry limit is 0. A step that
 * waits runs again in steps of core's own (`#waitBefore`), each with
 * these retries afresh: the ceiling is per round, and every
 * round is still held to its lineage's active time.
 */
const stepConfig = (
  { retries: declared, timeout }: z.output<typeof doOptionsSchema>,
  /** The kind's own, in place of the step's (`RunKind.limitsOf`). */
  limits: StepLimits = {}
): WorkflowStepConfig & { retries: StepRetries } => {
  const retries = limits.retries ?? declared;
  return {
    retries: {
      limit: retries?.limit ?? defaultRetryLimit,
      delay: retries?.delay ?? defaultRetryDelayMs,
      backoff: retries?.backoff ?? "exponential",
    },
    timeout: Math.min(
      timeout ?? maxAttemptTimeoutMs,
      limits.timeout ?? maxAttemptTimeoutMs
    ),
  };
};

/** What core reads of the context the engine gives a step's attempt. */
const attemptContextSchema = z.object({
  attempt: z.int().positive(),
  /** Its step's attempts before it that failed: cut-offs aren't counted. */
  failedAttempts: z.int().min(0),
  idempotencyKey: z.string().min(1),
  /** Its step's place among the run's steps, as `countedStep` counts them. */
  stepOrdinal: z.int().positive().optional(),
  config: z
    .object({
      retries: z.object({ limit: z.int().min(0) }).optional(),
    })
    .optional(),
});

/**
 * Whether an attempt has no retry after it, should it fail: the step's
 * failures before it, as the engine's context says, have used its
 * retries, as the engine says them, else `configured`. Counted by
 * failures, as the engine counts retries: an attempt cut off (its
 * activation died) spends none, so it never makes a later one the last
 * too soon. The attempts the quota limits admit are its admission's to
 * say (`RunHost.#admit`).
 */
export const isLastAttempt = (
  told: z.output<typeof attemptContextSchema>,
  configured: number
): boolean =>
  told.failedAttempts >= (told.config?.retries?.limit ?? configured);

/**
 * The attempt's own timeout, as the engine ends an attempt that ran out of
 * time (`isTimeout`): a step tried again as far as its retries allow,
 * rather than one that stops the run.
 */
const attemptTimedOut = (): Error => {
  const error = new Error("Execution timed out: the step's attempt ran out");
  error.name = "WorkflowTimeoutError";
  return error;
};

/**
 * The steps a run may take (spec 18.1's logical steps, 1000 a run), as
 * the quota limits have them: so a run whose code loops on steps without
 * end can't journal without bound. Counted over each activation's replay
 * of the run's journal (`countedStep`), so a restart, a retry or a new
 * activation counts every step the run took before. Every attempt of a
 * step is held to them again as it is admitted (quotas.ts,
 * `admitAttempt`).
 */
const stepLimitOf = (env: Env): number => quotaLimits(env).workflowSteps;

/**
 * The model calls a run may make, as the quota limits have them
 * (`lineageModelRequests`): the ceiling a run's host holds its model calls
 * to (`maxModelCalls`). Each is a host call too, so a lineage's are held
 * together by its host calls (quotas.ts, `lineageHostCalls`).
 */
export const modelCallLimitOf = (env: Env): number =>
  quotaLimits(env).lineageModelRequests;

/**
 * `step`, counting the run's own steps (`stepLimit` is the allowance
 * of them) and refusing one past it, as a failure of that step.
 * Core's own steps (`$grasp:…`, but for a wait's, which the run's code
 * causes without bound: {@link waitStepPrefix}) and the SDK's first
 * `$params` step are outside the allowance: a run of one step fits an
 * allowance of one. So are the steps of a wait that aren't the run's own
 * (`uncountedWaits`),
 * and a step run again after one has no place of its own: it is the step
 * that already took its place, which its attempts are told
 * (`roundsOf`), so the policy's steps hold every round of it. A
 * catch's retry of a step (`#retried`) is the run's own, as its workflow
 * chose it: three steps a round (its decision, its sleep and the step's
 * run again), each a place of its own. Counted over every replay, so each
 * step keeps its place.
 */
export const countedStep = (step: RunStep, stepLimit: number) => {
  let own = 0;
  let params = false;
  /** The step's place among the run's own steps; none for core's own. */
  const take = (name: string): number | undefined => {
    const core =
      (name.startsWith(coreStepPrefix) && !name.startsWith(waitStepPrefix)) ||
      uncountedWaits.has(waitStepOf(name)?.kind);
    const sdk = name === paramsStep && !params;
    params ||= sdk;
    if (core || sdk) {
      return undefined;
    }
    own += 1;
    if (own > stepLimit) {
      throw workflowErrors.create("workflow.too_many_steps");
    }
    return own;
  };
  // One place per occurrence, even on replay when the first callback
  // is skipped. A hold resumes this occurrence under a new journal name.
  const roundsOf = (...[base, config, fn]: Parameters<RunStep["do"]>) => {
    const ordinal = take(base);
    return async (name = base) =>
      await step.do(
        name,
        config,
        async (context) =>
          await fn(
            ordinal !== undefined &&
              typeof context === "object" &&
              context !== null
              ? { ...context, stepOrdinal: ordinal }
              : context
          )
      );
  };
  return {
    roundsOf,
    do: async (...args) => await roundsOf(...args)(),
    sleep: async (name, duration) => {
      take(name);
      await step.sleep(name, duration);
    },
    sleepUntil: async (name, timestamp) => {
      take(name);
      await step.sleepUntil(name, timestamp);
    },
    waitForEvent: async (name, options) => {
      take(name);
      return await step.waitForEvent(name, options);
    },
    waitForMatch: async (name, options) => {
      take(name);
      return await step.waitForMatch(name, options);
    },
  } satisfies RunStep & { roundsOf: typeof roundsOf };
};

/**
 * How the Loader stops an isolate past its `limits.cpuMs`: it throws, as
 * Cloudflare documents, "Worker exceeded CPU time limit." to whoever
 * called into it. Known by its message, which is all that survives RPC.
 * The run's own code can't make a call into its isolate reject so: every
 * entrypoint and step function settles what its code threw into a report
 * (sealed-isolate.ts, `settled`).
 */
const cpuLimit = /\bCPU time limit\b/u;
export const isCpuLimitKill = (error: unknown): boolean =>
  error instanceof Error && cpuLimit.test(error.message);

/**
 * A CPU-limit kill as the Loader throws it (`isCpuLimitKill`): for a call
 * into an isolate already so stopped, and for the on-prem sandbox's `cpu`
 * verdict (sealed-isolate.ts), so both go the way the Loader's own kill does.
 */
export const cpuLimitKill = (cause?: unknown): Error =>
  new Error("Worker exceeded CPU time limit.", { cause });

/**
 * One of core's errors as the isolate, and the run's own record, may see
 * it: an expected error as it is, a timeout as one (the Loader's CPU limit
 * too), anything else as `internal.unexpected`, with the cause only in
 * the log.
 */
export const forIsolate = (error: unknown): StepError => {
  if (isTimeout(error)) {
    return { name: "TimeoutError", message: "The step ran out of time." };
  }
  if (isCpuLimitKill(error)) {
    return { name: "TimeoutError", message: "The step ran out of CPU time." };
  }
  const seen = forSandbox(error);
  return {
    name: "Error",
    message: seen.message,
    ...(isExpectedError(seen) ? { code: seen.code } : {}),
  };
};

/**
 * What an attempt the engine gave up on is refused with, as its step is
 * recorded (`RunKind.stepRecording`): `execution.stale_attempt`.
 */
export const staleAttempt = (): StepError =>
  forIsolate(executionErrors.create("execution.stale_attempt"));

/**
 * What a step failed with as the engine journaled it (`forIsolate`), a
 * step's timeout included, however the engine named it: so a sealed run
 * reads a failure the same fresh and replayed.
 */
const journaledFailure = (error: unknown): StepError =>
  error instanceof Error && error.name === "TimeoutError"
    ? { name: "TimeoutError", message: "The step ran out of time." }
    : forIsolate(error);

/** How `run` ended, as plain data. */
export const settle = async <T>(run: () => Promise<T>): Promise<Settled<T>> => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error: forIsolate(error) };
  }
};

/**
 * A step's error as the engine gets it: retried, with the step's retry
 * settings, only when trying again may fix it (`isRetryable`: a rate
 * limit, a server that took nothing, a timeout); anything else is
 * non-retryable, and stops the run. The engine knows a non-retryable error
 * by its name, so it keeps that name. Either keeps the error's code, which
 * the engine journals with its attempt, so a run's history tells by it
 * what failed.
 */
const toStepError = (error: StepError): Error =>
  namedError(
    isRetryable(error) ? error.name : "NonRetryableError",
    error.message,
    error.code
  );

const retryDecisionSchema = z.strictObject({
  retry: z.boolean(),
  delayMs: z.int().min(0),
});

/**
 * One execution of a run, as its workflow code's engine. Every method
 * answers `Settled`, never throws, so the error the isolate sees is the
 * one sent.
 */
export class RunHost extends RpcTarget {
  readonly #env: Env;
  readonly #step: ReturnType<typeof countedStep>;
  readonly #run: HostedRun;
  /** What the run, as its kind, may do (`RunKind`). */
  readonly #kind: RunKind;
  readonly #hooks: HostHooks;
  /**
   * The refusal that caught the run's isolate tampering
   * (`#refuseTampering`): once set, every later call of this execution
   * fails with it at once.
   */
  #tampered: Error | undefined;
  /**
   * The attempts whose functions run now, in the order they began: the
   * last is the step running now, which every reviewed call and kind is
   * checked against as well as the step whose host it came through
   * (`HostControls.running`).
   *
   * The SDK runs steps one after another, never inside or next to one
   * another (`exclusive`, workflow.ts), so a workflow it runs has one
   * attempt live at a time (and, at most, attempts the engine gave up on,
   * whose calls fail as stale first). Two live at once is code past the
   * SDK; the host can't tell which attempt's code made a call (a step
   * arrives as `do` alone, saying nothing of what started it), so a call
   * that either attempt's review doesn't allow is refused: it fails
   * closed. Steps run side by side would need the SDK to allow them and
   * each call to carry its caller first.
   */
  readonly #live: StepAttempt[] = [];
  /**
   * Whether the Loader stopped the run's isolate past its CPU time: no
   * later attempt of this execution calls into it (`do`).
   */
  #isolateStopped = false;

  /**
   * A host for the run `kind` makes of the host's checks of it
   * (`HostControls`): a sealed run (sealed-run.ts, `sealedRun`).
   */
  constructor(
    env: Env,
    step: RunStep,
    kind: (host: HostControls) => RunKind,
    hooks: HostHooks
  ) {
    super();
    this.#env = env;
    this.#step = countedStep(step, stepLimitOf(env));
    this.#hooks = hooks;
    this.#kind = kind({
      requireUntampered: () => {
        this.#requireUntampered();
      },
      holds: (attempt) => this.#holds(attempt),
      requireCurrent: async (attempt, call) => {
        await this.#requireCurrent(attempt, call);
      },
      leaseRefusal: async (attempt, call) =>
        await this.#leaseRefusal(attempt, call),
      hostCallRefusal: async (attempt, admission, call) =>
        await this.#hostCallRefusal(attempt, admission, call),
      running: (attempt) => this.#live.at(-1) ?? attempt,
      now: () => this.#now(),
      refuseIn: async (attempt, error, call, refused, binding) =>
        await this.#refuseIn(attempt, error, call, refused, binding),
      auditRefusal: async (refusal) => {
        await this.#auditRefusal(refusal);
      },
    });
    this.#run = this.#kind.run;
  }

  /** The run's time (`HostHooks.now`), the wall clock without it. */
  #now(): number {
    return this.#hooks.now?.() ?? Date.now();
  }

  /**
   * Records how a step went, through the outbox, unless its run is a
   * test's (`RunKind.stepsAudited`). Every step the host ran is recorded,
   * the SDK's own (`$params`) too: the isolate
   * names them, so a name is no reason to leave one out. A record that
   * can't be stored is logged, and the run goes on: the step happened.
   */
  async #audited(
    step: string,
    outcome: "completed" | "failed",
    errorCode?: string
  ): Promise<void> {
    if (!this.#kind.stepsAudited) {
      return;
    }
    const { runId } = this.#run;
    const { actor, target, detail: runDetail } = this.#kind.audit;
    const db = drizzle(this.#env.DB);
    try {
      await auditedBatch(this.#env, db, [
        outboxed(db, {
          actor,
          action: `workflow.step.${outcome}`,
          target,
          detail: {
            ...runDetail,
            step,
            ...(errorCode === undefined ? {} : { errorCode }),
          },
        }),
      ]);
    } catch (error) {
      log.error("workflow.step.audit_failed", {
        runId,
        step,
        ...errorFields(error),
      });
    }
  }

  /**
   * Records, once in a step named after its last round, that step `step`
   * waits for its AI provider no more (ai-waits.ts).
   */
  async #keyWaitEnded(step: string, wait: KeyWait): Promise<void> {
    await this.#step.do(`${wait.prefix}:ended`, {}, async () => {
      await aiWaitEnded(this.#env, this.#run.runId, step);
      return null;
    });
  }

  /**
   * `#keyWaitEnded` for a step that is ending in a throw, when it waited:
   * never in the way of the step's own error, which is what the run sees.
   */
  async #keyWaitEndedQuietly(step: string, wait: KeyWait): Promise<void> {
    if (wait.since === undefined) {
      return;
    }
    try {
      await this.#keyWaitEnded(step, wait);
    } catch (error) {
      log.error("workflow.ai_wait_end_failed", {
        runId: this.#run.runId,
        ...errorFields(error),
      });
    }
  }

  /**
   * Admits `attempt` against its run lineage's quotas (`admitAttempt`),
   * throwing the refusal; nothing to settle for a host of its own. A step
   * that has waited for load as long as a step may is refused
   * (`workflow.queue_timeout`): by the admission, against the policy as
   * it is now, or, with none, before it asks.
   */
  async #admit(
    attempt: StepAttempt,
    { waitedMs, maxWaitMs }: WaitedSoFar
  ): Promise<AttemptAdmission | Busy> {
    if (this.#hooks.admitAttempt === undefined) {
      // Waited as long as a step may: it fails, though a slot came free
      // as it slept, and none of its code runs. With an admission, the
      // admission decides (quotas.ts), by the cap as it is now, not the
      // one the step's last refusal named: an operator may have raised it
      // as the step slept.
      if (waitedMs !== undefined && waitedMs >= maxWaitMs) {
        throw workflowErrors.create("workflow.queue_timeout", { maxWaitMs });
      }
      return unadmitted;
    }
    try {
      const admission = await this.#hooks.admitAttempt({
        key: attempt.key,
        ...(waitedMs === undefined ? {} : { waitedMs }),
        number: attempt.number,
        failedAttempts: attempt.failedAttempts,
        ...(attempt.ordinal === undefined ? {} : { ordinal: attempt.ordinal }),
        generation: attempt.generation,
        deadline: attempt.deadline,
      });
      // No attempt after it is admitted should it fail: it is the step's
      // last. One cut off is tried again whatever this says.
      if (attempt.failedAttempts + 1 >= admission.attemptsAllowed) {
        attempt.last = true;
      }
      return admission;
    } catch (error) {
      const busy = busyOf(error);
      if (busy === undefined) {
        throw error;
      }
      return busy;
    }
  }

  /**
   * Waits durably before the step `step` runs again, its attempt having
   * answered `marker`, in round `round`: busy or throttled, as long as
   * `sleepMs` (a sleep, which holds no attempt). Answers the prefix of the
   * steps it waited in, which the step's next run is named after.
   */
  async #waitBefore(
    step: string,
    /** What its rounds are named after: the step's name, or a retry's. */
    base: string,
    marker: Exclude<CoreMarker, { kind: "key" }>,
    { round, sleepMs }: WaitRound
  ): Promise<string> {
    const prefix = waitStep(await waitKeyOf(base), marker.kind, round);
    await this.#step.sleep(prefix, sleepMs);
    return prefix;
  }

  /**
   * Runs `fn` (in the isolate) as a durable step, with the SDK's retries
   * and timeout. A replay answers the recorded result, or throws the
   * recorded error, without calling it. Its outcome is audited only
   * when it was attempted in this activation: a failure workflow code
   * caught is replayed on every later activation, and was recorded when it
   * happened. A step the engine fenced (a pause, a cancel, a newer
   * activation) never settles here, so nothing is recorded for it in an
   * activation that is over. Nor is a step that fails before it starts
   * (options that don't parse, a person who has left): the run's own
   * failure records it.
   */
  async do(
    name: unknown,
    options: unknown,
    fn: (attempt: AttemptHost) => Promise<unknown>,
    /**
     * A sealed run's choice of a retry after a failure, its code's
     * (`RunKind.retryOffer`, `#retried`).
     */
    retry?: unknown
  ): Promise<Settled<unknown>> {
    return await this.#doStep(
      name,
      options,
      "do",
      async (host) => await fn(host),
      typeof retry === "function"
        ? async (error: Json): Promise<unknown> =>
            // SAFETY: the isolate's function, over RPC, answering
            // `Settled` as every one of its functions does (sealed-isolate.ts).
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            await (retry as (error: Json) => Promise<unknown>)(error)
        : undefined
    );
  }

  /**
   * `do`'s work, run as `use`: `call` is the
   * attempt's function in the isolate. A failure a catch's retry policy
   * may try again runs the step again in its place (`#retried`), each
   * round under steps of its own, its call under the same key.
   */
  async #doStep(
    name: unknown,
    options: unknown,
    use: "do",
    call: (host: AttemptHost, attempt: StepAttempt) => Promise<unknown>,
    retry?: (error: Json) => Promise<unknown>
  ): Promise<Settled<unknown>> {
    let attempted = false;
    // Whether its kind let it start: only such a step's end is its to hear.
    let started = false;
    let step = "";
    // Its wait for its AI provider, over its rounds in a row: ended however
    // the step ends, a throw included, so no run reads as waiting on.
    let keyWait = keyWaitStart();
    const stepDone = Promise.withResolvers<null>();
    try {
      this.#requireUntampered();
      step = checked(stepNameSchema, name);
      await this.#requireStep(step, use);
      started = true;
      const parsed = checked(doOptionsSchema, options);
      const config = stepConfig(parsed, this.#kind.limitsOf(step));
      await this.#kind.requirePerson();
      // The step's wait for load since its last admission (`LoadWait`).
      let load = loadWaitStart;
      // The waits the step's calls named, over its rounds and its catch's
      // retries of it alike, so a retry gets no more time than the step
      // had left (`NamedWaits`): every replay counts them again, the
      // same, off the journaled markers.
      let named: NamedWaits = { rounds: 0, sleptMs: 0 };
      const attemptStep = async (context?: unknown): Promise<unknown> => {
        attempted = true;
        // Who this attempt is, as the engine claimed it: its number, its
        // step's key and its lease, which an activation that is over no
        // longer has. Its code acts only through the host minted for it.
        const attempt = this.#attemptOf(
          step,
          context,
          isLastAttempt(
            attemptContextSchema.parse(context),
            config.retries.limit
          )
        );
        // Admitted before its code runs, or failed with the refusal: a
        // limit reached fails the step; a lineage whose time attempts
        // under way hold ends the step as busy, and the run waits
        // (`busyMarker`).
        const admitted = await settle(
          async () =>
            await this.#admit(attempt, {
              waitedMs: load.rounds === 0 ? undefined : load.waitedMs,
              maxWaitMs: load.maxWaitMs,
            })
        );
        if (!admitted.ok) {
          throw toStepError(admitted.error);
        }
        const { value: admission } = admitted;
        if ("busyFor" in admission) {
          return busyMarker(admission);
        }
        let result: Settled<unknown>;
        // Whether the attempt still held its lease as its function
        // returned: one the engine gave up on (it timed out, or its
        // activation is over) answers for nothing.
        let current = false;
        this.#live.push(attempt);
        try {
          result = await this.#callAttempt(
            attempt,
            admission,
            async (host) => await call(host, attempt),
            stepDone.promise
          );
        } finally {
          current = this.#holds(attempt);
          // Its function has returned: its host acts no more, whatever
          // the attempt's code still has out.
          attempt.over = true;
          this.#live.splice(this.#live.indexOf(attempt), 1);
          // What it held of its lineage's time turns into what it used.
          await admission.settle();
        }
        // A call its review doesn't show fails the step for good, even
        // when its code caught the refusal and carried on.
        if (attempt.refused !== undefined) {
          throw toStepError(forIsolate(attempt.refused));
        }
        if (attempt.final !== undefined) {
          const failed = forIsolate(attempt.final);
          throw namedError("NonRetryableError", failed.message, failed.code);
        }
        // Its model call was refused for the organization's AI provider
        // key, or its call named how long to wait before it is tried
        // again: the step waits, not failed, using no retry.
        if (current) {
          const waits = waitMarkerOf(
            attempt,
            result,
            named,
            quotaLimits(this.#env).workflowQueuedStepMs,
            this.#now()
          );
          if (waits !== undefined) {
            return waits;
          }
        }
        if (!result.ok) {
          if (current) {
            this.#kind.attemptFailed(attempt, result.error);
          }
          throw toStepError(result.error);
        }
        if (isCoreMarker(result.value)) {
          throw toStepError({
            name: "Error",
            message: `Step "${step}" returned a value core keeps for itself`,
          });
        }
        if (!z.json().optional().safeParse(result.value).success) {
          throw toStepError({
            name: "Error",
            message: `Step "${step}" returned something that isn't JSON`,
          });
        }
        const recorded = JSON.stringify(result.value) ?? "";
        if (
          new TextEncoder().encode(recorded).byteLength > maxStepResultBytes
        ) {
          throw toStepError({
            name: "Error",
            message: `Step "${step}" returned more than 1 MiB`,
          });
        }
        // Audited here, before the engine stores the result, so a stop
        // between the two can't lose it: at least once, as a stop before
        // the result is stored runs the step, and audits it, again.
        if (current) {
          // Its lease checked again as its state is written and as it is
          // audited: past the awaits since `current` was read, the engine
          // may have given up on it, or its run been stopped.
          const stillHolds = () => this.#stillHolds(attempt);
          const refused =
            (await this.#kind.stepRecording(attempt, stillHolds)) ??
            (stillHolds() ? undefined : staleAttempt());
          if (refused !== undefined) {
            this.#kind.attemptFailed(attempt, refused);
            throw toStepError(refused);
          }
          await this.#audited(step, "completed");
        }
        return result.value;
      };
      const keyWaitStarted = async (
        since: number,
        aiWait: AiWait
      ): Promise<void> => {
        await aiWaitStarted(
          this.#env,
          this.#kind.aiWaitRun,
          step,
          aiWait,
          since
        );
        await this.#hooks.waiting({ reason: "ai_provider", ...aiWait });
      };
      // The step run under `base` (its own name, or a retry's), then run
      // again while its lineage is busy or its call named a wait: wait as
      // long as the wait, then run the step again under the same key, in a step of its own each time,
      // its names `base`'s, so every execution replays the same steps.
      const rounds = async (base: string): Promise<unknown> => {
        load = loadWaitStart;
        const run = this.#step.roundsOf(base, config, attemptStep);
        let value = await run();
        let round = 0;
        for (
          let marker = markerOf(value);
          marker !== undefined;
          marker = markerOf(value)
        ) {
          round += 1;
          if (marker.kind !== "key" && keyWait.since !== undefined) {
            // oxlint-disable-next-line no-await-in-loop -- once per wait
            await this.#keyWaitEnded(step, keyWait);
            keyWait = keyWaitStart();
          }
          // Read off the markers alone, journaled as the step's results,
          // so every replay counts the same.
          load = loadWaitAfter(load, marker);
          if (marker.kind === "throttled") {
            named = {
              rounds: named.rounds + 1,
              sleptMs: named.sleptMs + marker.sleepMs,
            };
          }
          if (marker.kind === "busy" && load.sleepMs <= 0) {
            throw toStepError(queueTimedOut(step, marker.maxWaitMs));
          }
          let prefix: string;
          if (marker.kind === "key") {
            // oxlint-disable-next-line no-await-in-loop -- one round at a time
            prefix = waitStep(await waitKeyOf(base), "key", round);
            // oxlint-disable-next-line no-await-in-loop -- one round at a time
            const ended = await keyRound(
              this.#step,
              this.#env,
              prefix,
              marker,
              keyWait,
              keyWaitStarted
            );
            if (ended === "timed_out") {
              // oxlint-disable-next-line no-await-in-loop -- once
              await this.#keyWaitEnded(step, keyWait);
              keyWait = keyWaitStart();
              const waitedOut = keyTimedOut(step, marker.trouble);
              // Its failure a step of its own (`<round>:timed_out`), failed
              // as the engine fails any step: journaled with its error, as
              // a trace reads a step's failure, and failed again on replay.
              // oxlint-disable-next-line no-await-in-loop -- once
              await this.#step.do(
                `${prefix}:timed_out`,
                { ...config, retries: { ...config.retries, limit: 0 } },
                () => {
                  throw toStepError(waitedOut);
                }
              );
              throw toStepError(waitedOut);
            }
          } else {
            // oxlint-disable-next-line no-await-in-loop -- one round at a time
            prefix = await this.#waitBefore(step, base, marker, {
              round,
              sleepMs:
                marker.kind === "throttled" ? marker.sleepMs : load.sleepMs,
            });
          }
          // oxlint-disable-next-line no-await-in-loop -- one round at a time
          value = await run(`${prefix}:run`);
        }
        if (keyWait.since !== undefined) {
          await this.#keyWaitEnded(step, keyWait);
          keyWait = keyWaitStart();
        }
        return value;
      };
      let value: unknown;
      for (let round = 1; ; round += 1) {
        const base =
          round === 1
            ? step
            : // oxlint-disable-next-line no-await-in-loop -- one round at a time
              `${waitStep(await waitKeyOf(step), "retry", round)}:run`;
        try {
          // oxlint-disable-next-line no-await-in-loop -- one round at a time
          value = await rounds(base);
          break;
        } catch (error) {
          // As the engine journaled it, so a replay decides the same.
          const roundError = journaledFailure(error);
          // oxlint-disable-next-line no-await-in-loop -- one round at a time
          const retried = await this.#retried(step, roundError, round, {
            retry,
            stepDone: stepDone.promise,
          });
          if (retried?.retry !== true) {
            throw error;
          }
          // It runs again: it waits for its AI provider no more.
          // oxlint-disable-next-line no-await-in-loop -- one round at a time
          await this.#keyWaitEndedQuietly(step, keyWait);
          keyWait = keyWaitStart();
        }
      }
      this.#kind.stepEnded(step, { ok: true, value });
      return { ok: true, value };
    } catch (error) {
      // The step ran again after its wait and threw: it waits no more.
      await this.#keyWaitEndedQuietly(step, keyWait);
      // The kind hears, and its code is answered, what the step failed with
      // as the engine journaled it, fresh or replayed alike.
      const failed = journaledFailure(error);
      if (started) {
        this.#kind.stepEnded(step, { ok: false, error: failed });
      }
      if (attempted) {
        await this.#audited(
          step,
          "failed",
          failed.code ?? "workflow.step_failed"
        );
      }
      return {
        ok: false,
        error: this.#kind.failureForCode(step, failed),
      };
    } finally {
      stepDone.resolve(null);
    }
  }

  /**
   * The attempt of step `step` the engine claimed (`context`): its
   * number, its step's key and its lease, which an activation that is
   * over no longer has, and whether it is the step's `last`.
   */
  #attemptOf(step: string, context: unknown, last: boolean): StepAttempt {
    const told = attemptContextSchema.parse(context);
    const lease = this.#hooks.leaseOf(told.idempotencyKey, told.attempt);
    if (lease === undefined) {
      throw new Error(`Step "${step}"'s attempt holds no lease`);
    }
    return {
      leaseId: crypto.randomUUID(),
      number: told.attempt,
      failedAttempts: told.failedAttempts,
      ...(told.stepOrdinal === undefined ? {} : { ordinal: told.stepOrdinal }),
      key: told.idempotencyKey,
      generation: lease.generation,
      deadline: lease.deadline,
      over: false,
      step,
      last,
    };
  }

  /**
   * Whether step `step`, whose round `round` failed with `error`, runs
   * again in its place: only as its kind offers
   * (`RunKind.retryOffer`: a sealed run's step in the list of a `try`
   * whose catch retries, while its policy has rounds left and the
   * failure may be tried again), and its code's `retry` chooses, the
   * kind holding that choice to the policy. Decided in a step of its own
   * that records it (`#decideRetry`), then a durable sleep of the backoff
   * it decided, each named after the round it leads to. Answers the
   * decision; `undefined` when it doesn't run again, and the step fails as its round did,
   * whatever a decision itself failed with; a backoff its kind refuses
   * (`RunKind.requireWait`) fails it with that refusal. Fresh or replayed
   * alike.
   */
  async #retried(
    step: string,
    error: StepError,
    round: number,
    {
      retry,
      stepDone,
    }: {
      retry: ((error: Json) => Promise<unknown>) | undefined;
      stepDone: Promise<unknown>;
    }
  ): Promise<RetryDecision | undefined> {
    const offer = this.#kind.retryOffer(step, error, round);
    if (offer === undefined) {
      return undefined;
    }
    // Asked of its code, if it gave a way to ask.
    const decide =
      retry === undefined
        ? undefined
        : async (context: unknown): Promise<RetryDecision> =>
            await this.#decideRetry(step, context, offer, { retry, stepDone });
    if (decide === undefined) {
      // Its policy asks its code, which gave no way to ask: code past the
      // SDK, skipping what its policy says.
      const refusal = workflowErrors.create("workflow.invalid");
      refusal.message = `Step "${step}" gives no retry for its policy to ask.`;
      await settle(
        async () => await this.#refuseTampering(refusal, { step, call: null })
      );
      return undefined;
    }
    const prefix = waitStep(await waitKeyOf(step), "retry", round + 1);
    let decided: RetryDecision;
    try {
      decided = retryDecisionSchema.parse(
        await this.#step.do(`${prefix}:decide`, stepConfig({}), decide)
      );
    } catch {
      // The round's failure goes on unchanged, whatever its decision
      // failed with: a refusal of it was recorded as tampering already,
      // which ends the run (`#refuseTampering`).
      return undefined;
    }
    if (!decided.retry) {
      return decided;
    }
    if (decided.delayMs > 0) {
      // Past what the run may wait, the step fails with that refusal
      // instead of its round's failure.
      this.#kind.requireWait({ ms: decided.delayMs });
      await this.#waits(async () => {
        await this.#step.sleep(`${prefix}:wait`, decided.delayMs);
      });
    }
    await this.#kind.requirePerson();
    return decided;
  }

  /**
   * The decision step of a retry of step `step`, as the engine claimed its
   * attempt (`context`): the error `offer` names handed to the isolate's
   * `retry`, outside any step's attempt (so nothing it calls is made), and
   * its choice held to the policy by the kind (`RetryOffer.decided`): a
   * choice the build's code never makes is tampering. A failure of its
   * own (an expression that failed) retries nothing. Not admitted as an
   * attempt: it calls nothing, and its rounds are (a refusal for load
   * here would skip the policy, where a round waits it out); a step has
   * at most four. Recorded, so a replay sleeps as long and decides the
   * same.
   */
  async #decideRetry(
    step: string,
    context: unknown,
    offer: RetryOffer,
    {
      retry,
      stepDone,
    }: {
      retry: (error: Json) => Promise<unknown>;
      stepDone: Promise<unknown>;
    }
  ): Promise<RetryDecision> {
    const attempt = this.#attemptOf(step, context, false);
    if (this.#tampered !== undefined) {
      throw toStepError(forIsolate(this.#tampered));
    }
    try {
      const call = this.#isolateStopped
        ? Promise.reject(cpuLimitKill())
        : retry(offer.error);
      this.#hooks.attemptCall?.(call, stepDone);
      let chosen: Settled<unknown>;
      try {
        chosen = fromIsolate(await call);
      } catch (error) {
        if (!isCpuLimitKill(error)) {
          // Rejected rather than reported: the engine decides again,
          // journaling words of core's, never the isolate's.
          throw new Error("The retry's decision failed.", { cause: error });
        }
        this.#isolateStopped = true;
        throw toStepError(forIsolate(error));
      }
      if (!this.#holds(attempt)) {
        throw attemptTimedOut();
      }
      try {
        // A choice its code failed to make is the kind's to judge too.
        return offer.decided(chosen.ok ? chosen.value : undefined);
      } catch (error) {
        // Tampering: the decision fails for good, and with it the step.
        const refused = await settle(
          async () =>
            await this.#refuseTampering(
              error instanceof Error
                ? error
                : workflowErrors.create("workflow.invalid"),
              { step, call: null }
            )
        );
        throw toStepError(
          refused.ok
            ? forIsolate(workflowErrors.create("workflow.invalid"))
            : refused.error
        );
      }
    } finally {
      attempt.over = true;
    }
  }

  /**
   * How a wait step `step` that started ended, as its code hears it: a
   * failure as its kind words it for a catch (`RunKind.failureForCode`),
   * one no catch may take named so, as a call's failure is.
   */
  #forCode<T>(step: string, settled: Settled<T>): Settled<T> {
    return settled.ok
      ? settled
      : {
          ok: false,
          error: this.#kind.failureForCode(step, settled.error),
        };
  }

  /**
   * Calls `attempt`'s function in the run's isolate, through a host whose
   * every call `admission` admits as one of its lineage's host calls,
   * `stepDone` settling
   * once its step ends in this activation: what it settled with, or, once
   * the Loader (on-prem, the sandbox: sealed-isolate.ts, `stepCodeFailure`) stopped
   * the isolate past its CPU time while it ran, a timeout, which its step's retries retry in a fresh activation with a
   * fresh isolate (dispatcher.ts, `afterCpuKill`). An isolate so stopped
   * runs nothing more: an attempt that comes after it in this activation
   * (a retry due at once) times out as the one cut off did.
   */
  async #callAttempt(
    attempt: StepAttempt,
    admission: AttemptAdmission,
    fn: (attempt: AttemptHost) => Promise<unknown>,
    stepDone: Promise<unknown>
  ): Promise<Settled<unknown>> {
    const call = this.#isolateStopped
      ? Promise.reject(cpuLimitKill())
      : fn(this.#kind.attemptHost(attempt, admission));
    this.#hooks.attemptCall?.(call, stepDone);
    let reported: Settled<unknown>;
    try {
      reported = fromIsolate(await call);
    } catch (error) {
      const cut = isCpuLimitKill(error);
      if (cut) {
        this.#isolateStopped = true;
      }
      // Cut off, or its function rejected rather than reported: its kind
      // checks this too, as what its attempts settle with, so nothing
      // gets past it.
      return await this.#kind.attemptSettled(
        attempt,
        { ok: false, error: forIsolate(error) },
        cut
      );
    }
    return await this.#kind.attemptSettled(attempt, reported);
  }

  /**
   * Makes the engine's durable wait `wait`, one the run's own steps ask
   * for: as it is, or passed at once by a run that simulates its waits.
   * One that suspends the run never settles here, so its object still
   * knows what it waits for as it passes it (`HostHooks.simulatedWait`).
   */
  async #waits<Result>(wait: () => Promise<Result>): Promise<Result> {
    if (!this.#kind.simulatesWaits) {
      return await wait();
    }
    const { simulatedWait } = this.#hooks;
    if (simulatedWait === undefined) {
      throw new Error("The run has no object to simulate its waits");
    }
    simulatedWait(true);
    try {
      return await wait();
    } finally {
      simulatedWait(false);
    }
  }

  async sleep(name: unknown, duration: unknown): Promise<Settled<null>> {
    let step = "";
    let started = false;
    const slept = await settle(async () => {
      this.#requireUntampered();
      step = checked(stepNameSchema, name);
      await this.#requireStep(
        step,
        "sleep",
        typeof duration === "number" ? duration : undefined
      );
      started = true;
      const ms = checked(milliseconds, duration);
      this.#kind.requireWait({ ms });
      await this.#waits(async () => {
        await this.#step.sleep(step, ms);
      });
      return null;
    });
    if (started) {
      this.#kind.stepEnded(step, slept);
    }
    return started ? this.#forCode(step, slept) : slept;
  }

  /**
   * Sleeps durably until `until`, in ms since the epoch: at once once
   * past. Only a sealed run's sleeping task sleeps so, until exactly the
   * deadline its step recorded (`RunKind.stepRefusal`).
   */
  async sleepUntil(name: unknown, until: unknown): Promise<Settled<null>> {
    let step = "";
    let started = false;
    const slept = await settle(async () => {
      this.#requireUntampered();
      step = checked(stepNameSchema, name);
      await this.#requireStep(
        step,
        "sleepUntil",
        typeof until === "number" ? until : undefined
      );
      started = true;
      const at = checked(timestampSchema, until);
      this.#kind.requireWait({ until: at });
      await this.#kind.requirePerson();
      await this.#waits(async () => {
        await this.#step.sleepUntil(step, at);
      });
      return null;
    });
    if (started) {
      this.#kind.stepEnded(step, slept);
    }
    return started ? this.#forCode(step, slept) : slept;
  }

  /**
   * Waits durably for an event of the run's own inbox, holding no
   * isolate: only a sealed run's event wait does. What it takes, and until
   * when, are its kind's
   * (`RunKind.eventWait`), never its code's. When it was first reached is
   * recorded, so its deadline is the same on every replay; the engine
   * journals the event it took, so a replay answers that event, and no
   * other wait takes it again. Past its deadline, `{ timedOut: true }`.
   */
  async listen(name: unknown): Promise<Settled<EventWaitOutcome>> {
    let step = "";
    let started = false;
    const waited = await settle(async (): Promise<EventWaitOutcome> => {
      this.#requireUntampered();
      step = checked(stepNameSchema, name);
      await this.#requireStep(step, "listen");
      started = true;
      await this.#kind.requirePerson();
      const plan = await this.#kind.eventWait(step);
      const { match, timeoutMs } = plan;
      const reached = reachedAtSchema.parse(
        await this.#step.do(
          `${waitStepPrefix}${await waitKeyOf(step)}:reached`,
          {},
          async () => await Promise.resolve({ at: this.#now() })
        )
      );
      const until = reached.at + timeoutMs;
      this.#kind.requireWait({ until });
      const { enter, left } = plan;
      if (enter !== undefined) {
        await this.#step.do(
          `${waitStepPrefix}${await waitKeyOf(step)}:entered`,
          {},
          async () => {
            await enter(until);
            return { at: this.#now() };
          }
        );
      }
      let taken: { payload: unknown; timestamp: Date };
      try {
        taken = await this.#waits(
          async () => await this.#step.waitForMatch(step, { match, until })
        );
      } catch (error) {
        if (isTimeout(error)) {
          await left?.();
          return { timedOut: true };
        }
        throw error;
      }
      await left?.();
      // As the host minted it when the run accepted it (run-events.ts).
      const stored = storedEventSchema.parse(taken.payload);
      const { runId, authority } = this.#run;
      if (await recordEventPins(this.#env, runId, stored.id)) {
        if (authority.subject.type !== "workflow") {
          throw workflowResourceErrors.create("workflow.event_denied");
        }
        await requireOwnEvidenceReadable(this.#env, {
          runId,
          workflowId: authority.subject.workflowId,
          principal: authority.onBehalfOf,
        });
      }
      return {
        timedOut: false,
        event: {
          id: stored.id,
          type: stored.type,
          source: stored.source,
          ...(stored.subject === undefined ? {} : { subject: stored.subject }),
          time: taken.timestamp.toISOString(),
          data: stored.data,
        },
      };
    });
    if (started) {
      this.#kind.stepEnded(step, waited);
    }
    return started ? this.#forCode(step, waited) : waited;
  }

  /**
   * Whether `attempt` may still act: its function hasn't returned, its
   * deadline hasn't passed, and the engine's journal still has it holding
   * its lease, under the generation that claimed it. Read at every call,
   * so a call that lands late is judged as its own attempt is now.
   */
  #holds(attempt: StepAttempt): boolean {
    return !attempt.over && this.#stillHolds(attempt);
  }

  /**
   * `#holds`, but for an attempt whose function has returned
   * (`StepAttempt.over`): its deadline hasn't passed, and the engine's
   * journal still has it holding its lease, under its generation.
   */
  #stillHolds(attempt: StepAttempt): boolean {
    if (this.#now() >= attempt.deadline) {
      return false;
    }
    const lease = this.#hooks.leaseOf(attempt.key, attempt.number);
    return lease?.generation === attempt.generation;
  }

  /**
   * Refuses a call of `attempt` that no longer holds (`#holds`) with
   * `execution.stale_attempt`: the engine gave up on it (it timed out, or
   * its activation is over) while its code went on. The call does
   * nothing, whatever it asked; the first refusal of each attempt is
   * audited.
   */
  async #requireCurrent(attempt: StepAttempt, call: string): Promise<void> {
    if (this.#holds(attempt)) {
      return;
    }
    if (attempt.staleAudited !== true) {
      attempt.staleAudited = true;
      await this.#auditRefusal({
        step: attempt.step,
        call,
        errorCode: "execution.stale_attempt",
      });
    }
    throw executionErrors.create("execution.stale_attempt");
  }

  /**
   * The refusal of a call of `attempt` past its lineage's host calls
   * (quotas.ts, `hostCallsOf`), or nothing once it is admitted: the
   * check `AttemptHost` makes once before each call. The first refusal
   * for the limit of each attempt is audited: its code may catch it and
   * carry on, though nothing it calls is admitted any more.
   */
  async #hostCallRefusal(
    attempt: StepAttempt,
    admission: AttemptAdmission,
    call: string
  ): Promise<Settled<never> | undefined> {
    try {
      await admission.hostCall();
      return undefined;
    } catch (error) {
      if (
        isExpectedError(error) &&
        error.code === "workflow.lineage_limit" &&
        attempt.hostCallsAudited !== true
      ) {
        attempt.hostCallsAudited = true;
        await this.#auditRefusal({
          step: attempt.step,
          call,
          errorCode: error.code,
        });
      }
      return { ok: false, error: forIsolate(error) };
    }
  }

  /**
   * The refusal of a call of `attempt` once it no longer holds
   * (`#requireCurrent`, audited once), or nothing while it holds: the one
   * check `AttemptHost` makes before each call and again as it returns.
   */
  async #leaseRefusal(
    attempt: StepAttempt,
    call: string
  ): Promise<Settled<never> | undefined> {
    if (this.#holds(attempt)) {
      return undefined;
    }
    return await settle(async (): Promise<never> => {
      await this.#requireCurrent(attempt, call);
      throw executionErrors.create("execution.stale_attempt");
    });
  }

  /**
   * Fails every call once the run's isolate was caught tampering
   * (`#refuseTampering`).
   */
  #requireUntampered(): void {
    if (this.#tampered !== undefined) {
      throw this.#tampered;
    }
  }

  /**
   * Refuses a step its kind doesn't let the run run as `use`
   * (`RunKind.stepRefusal`): a `do`, a sleep or a decision's wait alike.
   * No code runs, and no wait is journaled, under a name of the isolate's
   * own making. Caught or not, it ends the run (`#refuseTampering`).
   */
  async #requireStep(
    step: string,
    use: HostStepUse,
    time?: number
  ): Promise<void> {
    const error = this.#kind.stepRefusal(step, use, time);
    if (error !== undefined) {
      await this.#refuseStep(step, error);
    }
  }

  /**
   * Refuses step `step` as tampering (`#refuseTampering`). Asked for from
   * inside another step's attempt, that attempt fails too
   * (`StepAttempt.refused`), so a step that catches the refusal of a step
   * nested in it and returns still fails, never completes.
   */
  async #refuseStep(step: string, error: Error): Promise<never> {
    const running = this.#live.at(-1);
    if (running !== undefined) {
      running.refused = error;
    }
    return await this.#refuseTampering(error, { step, call: null });
  }

  /**
   * Fails `attempt` (and the one running now) with `error`, as tampering
   * audited under `step`.
   */
  async #refuseIn(
    attempt: StepAttempt,
    error: Error,
    call: string,
    step = attempt.step,
    binding?: string
  ): Promise<never> {
    const running = this.#live.at(-1) ?? attempt;
    running.refused = error;
    attempt.refused = error;
    return await this.#refuseTampering(error, { step, call, binding });
  }

  /**
   * Refuses what only code that gets past the SDK in the run's isolate
   * asks for: a step its review doesn't show. The SDK never sends one for
   * a workflow whose review reads its steps (one whose steps can't be read
   * runs any step name, held to all its calls), so code that does has got
   * past it, or past what the review read, and may catch the refusal and
   * carry on. So it ends the run, whatever its code makes of it: the step
   * fails, every later call of this activation fails at once
   * (`#requireUntampered`), and the run fails with it (`tampered`).
   * Audited once per activation, which the run's failure ends.
   */
  async #refuseTampering(
    error: Error,
    {
      step,
      call,
      binding,
    }: {
      step: string | null;
      call: string | null;
      /** The model binding a refused model call named. */
      binding?: string | undefined;
    }
  ): Promise<never> {
    if (this.#tampered === undefined) {
      this.#tampered = error;
      const refusal = forIsolate(error);
      this.#hooks.tampered(refusal);
      await this.#auditRefusal({
        step,
        call,
        errorCode: refusal.code ?? "workflow.invalid",
        ...(binding === undefined ? {} : { binding }),
      });
    }
    throw error;
  }

  /**
   * Records a refusal of a run's call, or of its step, through the outbox.
   * One that can't be recorded is logged: refused all the same, and the
   * step or run fails with it, which is audited.
   */
  async #auditRefusal(refusal: Refusal): Promise<void> {
    const { runId } = this.#run;
    const { actor, target, detail } = this.#kind.audit;
    const db = drizzle(this.#env.DB);
    try {
      await auditedBatch(this.#env, db, [
        outboxed(db, {
          actor,
          action: "workflow.call.refused",
          target,
          detail: { ...detail, ...refusal },
        }),
      ]);
    } catch (auditError) {
      log.error("workflow.call.audit_failed", {
        runId,
        step: refusal.step ?? undefined,
        call: refusal.call ?? undefined,
        errorCode: refusal.errorCode,
        ...errorFields(auditError),
      });
    }
  }

  /** How the run's decision `decision` stands (`RunKind.decisionsKept`). */
  async #decisionOutcome(
    decision: string,
    close: boolean
  ): Promise<DecisionOutcome> {
    const kept = this.#kind.decisionsKept;
    return kept === undefined
      ? await decisionOutcome(
          this.#env,
          this.#kind.decisionRun,
          decision,
          close
        )
      : await kept.outcome(decision, close);
  }

  /**
   * Waits up to `timeout` for an answer to one of this run's decisions,
   * and answers how it stands then, read from the decision itself: the
   * event that wakes the run carries nothing it takes. With `last`, a
   * decision still open is closed, timed out, unless an answer lands
   * first. An answer that came before the wait began is taken at once.
   * A wake that finds nothing answered (an event of the decision's type
   * sent by anyone else) ends nothing: the run looks, and waits again for
   * the time it had left.
   */
  async waitForDecision(
    name: unknown,
    options: unknown
  ): Promise<Settled<DecisionOutcome>> {
    let step = "";
    let started = false;
    const waited = await settle(async () => {
      this.#requireUntampered();
      step = checked(stepNameSchema, name);
      await this.#requireStep(step, "waitForDecision");
      started = true;
      const asked = checked(decisionWaitSchema, options);
      const held = this.#kind.decisionWait(step, asked);
      if (held instanceof Error) {
        return await this.#refuseStep(step, held);
      }
      const { decision, timeout, last } = held;
      // Whether it was answered when the run looked, and when that was:
      // recorded, so every replay decides as the first activation did
      // whether to wait, and for how long. The engine journals a wait's
      // timeout when it is first reached, and stops a run whose replay
      // asks for another (or skips a wait it holds).
      const prefix = `${waitStepPrefix}${await waitKeyOf(step)}`;
      const look = async (lookStep: string) =>
        reachedSchema.parse(
          await this.#step.do(lookStep, {}, async () => {
            const at = this.#now();
            const { answered } = await this.#decisionOutcome(decision, false);
            return { at, answered };
          })
        );
      const reached = await look(`${prefix}:reached`);
      // The SDK worked `timeout` out from when it asked, but a pause or a
      // restart may have outlasted that: so never wait past the decision's
      // deadline, as its row has it, from when the wait was first reached.
      // Once that has passed, the decision is closed as timed out at once.
      const kept = this.#kind.decisionsKept;
      const deadline =
        kept === undefined
          ? await decisionDeadline(this.#env, this.#kind.decisionRun, decision)
          : await kept.deadline(decision);
      const end = Math.min(reached.at + timeout, deadline);
      let seen = reached;
      for (let round = 0; !seen.answered && seen.at < end; round += 1) {
        // A test run's decision is looked at again every so often as well:
        // its answer owes no wake, so one is read at the next look.
        const left = end - seen.at;
        try {
          // oxlint-disable-next-line no-await-in-loop -- one wait at a time
          await this.#step.waitForEvent(
            round === 0 ? step : `${prefix}:again:${round}`,
            {
              type: decisionEventType(decision),
              timeout: kept === undefined ? left : Math.min(left, kept.lookMs),
            }
          );
        } catch (error) {
          if (!isTimeout(error)) {
            throw error;
          }
          if (kept === undefined) {
            break;
          }
        }
        // oxlint-disable-next-line no-await-in-loop -- one look per wake
        seen = await look(`${prefix}:woken:${round}`);
      }
      // Recorded too: an answer that comes after this can't change what a
      // replay of the run hears it ended with.
      return outcomeSchema.parse(
        await this.#step.do(`${prefix}:outcome`, {}, async () => {
          const outcome = await this.#decisionOutcome(
            decision,
            last || this.#now() >= deadline
          );
          return await this.#kind.decisionTaken(step, outcome);
        })
      );
    });
    if (started) {
      this.#kind.stepEnded(step, waited);
    }
    return started ? this.#forCode(step, waited) : waited;
  }
}

import { providerTroubles } from "@grasp-os/shared/ai-providers";
import type { ProviderTrouble } from "@grasp-os/shared/ai-providers";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { coreStepPrefix } from "@grasp-os/shared/workflows";
import { z } from "zod";

import { askAgainMs, askAgainSeconds } from "./admission.ts";
import { aiWakeType } from "./ai-waits.ts";
import type { AiWait } from "./ai-waits.ts";
import type { RunStep, StepAttempt } from "./run-kind.ts";
import type { Settled, StepError } from "./sealed-isolate.ts";

// How a step waits before it runs again: for load, for its AI provider, or
// for as long as its call named. What an attempt answers in place of a
// result is a marker, journaled as one, and each round's steps are core's
// own, named here and read back here.

/**
 * The field of what an attempt answered when connect held a side effect
 * of its step for its person, which only restricted mode (GRA-1940) had
 * it do: refused where a run recorded it (`markerOf`).
 */
const heldField = `${coreStepPrefix}held`;

/** The field of a step's result that says its lineage was busy (`busyMarker`). */
const busyField = `${coreStepPrefix}busy`;

/** The field of a busy step's result that says how long a step may wait. */
const busyMaxField = `${coreStepPrefix}busyMaxMs`;

/**
 * What an attempt of a step answers when its run lineage's active time is
 * all held by attempts under way (quotas.ts, `workflow.lineage_busy`), or
 * no slot of the attempts running at once is free for it (admission.ts,
 * `workflow.queued`): recorded as the step's result, with
 * the seconds to wait, so the run waits durably, holding no compute, and
 * runs the step again under a step of its own. The
 * refusal spends none of the step's attempts, and its wait none of the
 * run's steps (`uncountedWaits`): the load is others' as much as the
 * run's. Its rounds wait a day in all at most (`workflowQueuedStepMs`,
 * `LoadWait`), then fail (`workflow.queue_timeout`). Workflow code can't
 * return it (`do` refuses it).
 */
export const busyMarker = ({ busyFor, maxWaitMs }: Busy) => ({
  [busyField]: busyFor,
  [busyMaxField]: maxWaitMs,
});

/**
 * An attempt refused for now: the seconds to wait, and how long a step
 * may wait in all, as the quota limits said then.
 */
export interface Busy {
  busyFor: number;
  maxWaitMs: number;
}

/** The field of a step's result that says its call named a wait (`throttledMarker`). */
const throttledField = `${coreStepPrefix}throttled`;

/**
 * What an attempt of a step answers when its connector call failed with
 * a failure trying again may fix, naming how long to wait first
 * (`StepAttempt.namedWaitMs`): a connection its vendor
 * paused (`connect.rate_limited`), or a call its vendor turned away
 * asking to wait (`connect.server_unavailable`), an hour at most either
 * way. Recorded as the step's result, with how long the run sleeps, in
 * ms, so the run waits it out durably, holding no compute, and runs the
 * step again under a step of its own, as a busy step does. The wait spends
 * none of the step's retries, which a pause longer than their backoff
 * would otherwise use up on calls that never reach the vendor, and none
 * of the run's steps (`uncountedWaits`): the vendor ends it, not the
 * run's code. Each round sleeps the wait named or a busy step's backoff,
 * whichever is longer (`askAgainSeconds`), so a vendor that asks for a
 * second again and again costs a round a minute at most; a step's rounds,
 * its catch's retries' included, sleep the quota limits'
 * `workflowQueuedStepMs` in all at most, past which its failure is
 * retried as any other. Workflow code can't return it (`do` refuses it).
 */
const throttledMarker = (sleepMs: number) => ({ [throttledField]: sleepMs });

/**
 * A step's waits its calls named, over its rounds and its catch's retries
 * of it: how many it slept, and how long in all, read off the journaled
 * markers alone.
 */
export interface NamedWaits {
  rounds: number;
  sleptMs: number;
}

/** The field of a step's result that says its AI provider failed it (`keyMarkerOf`). */
const keyField = `${coreStepPrefix}aiWait`;

/** What a step waiting for its AI provider recorded (`keyMarkerOf`). */
const aiWaitRecordSchema = z.object({
  at: z.number(),
  provider: z.string(),
  trouble: z.enum(providerTroubles),
});

/**
 * What an attempt of a step answers when its model call failed on the
 * organization's own key for what its provider showed (`AiWait`), with
 * when: recorded as the step's result, so the run waits durably, holding
 * no compute, and runs the step again once calls work (`keyRound`),
 * rather than spend the step's retries, or fail the run, on a provider
 * that refuses the key, isn't answering or limits requests. Workflow code
 * can't return it (`do` refuses it).
 */
export const keyMarkerOf = (at: number, { provider, trouble }: AiWait) => ({
  [keyField]: { at, provider, trouble },
});

/**
 * What an attempt that still holds its lease answers in place of how it
 * settled (`settled`), when its step waits before it runs again: its
 * model call failed for what its AI provider showed (`keyMarkerOf`),
 * whatever its code made of that; or it failed with what its connector
 * call failed with, naming a wait (`throttledMarker`), and the step's
 * rounds, having slept `waits` so already, may sleep this one too within
 * `maxWaitMs`. None otherwise.
 */
export const waitMarkerOf = (
  attempt: StepAttempt,
  settled: Settled<unknown>,
  waits: NamedWaits,
  maxWaitMs: number,
  now: number
) => {
  if (attempt.aiTrouble !== undefined) {
    return keyMarkerOf(now, attempt.aiTrouble);
  }
  const named = attempt.namedWaitMs;
  const sleepMs = Math.max(named ?? 0, askAgainSeconds(waits.rounds) * 1000);
  const waitsOut =
    !settled.ok && named !== undefined && waits.sleptMs + sleepMs <= maxWaitMs;
  return waitsOut ? throttledMarker(sleepMs) : undefined;
};

/**
 * The schema of what the gateway tells of a provider's trouble
 * (models/models.ts, `troubleError`).
 */
const aiWaitSchema = z.object({
  provider: z.string(),
  trouble: z.enum(providerTroubles),
});

/**
 * What a model call's failure tells of its provider, when it failed on
 * the organization's own key for what the provider showed; none else.
 */
const aiWaitOf = (error: unknown): AiWait | undefined =>
  isExpectedError(error) && modelErrors.codeOf(error) !== undefined
    ? aiWaitSchema.safeParse(error.details).data
    : undefined;

/**
 * `aiWaitOf`, for a call tried once: only when the gateway saw that it
 * provably billed nothing (models/models.ts, `provablyUnbilled`), so running it
 * again can't send anything twice that may have been taken on.
 */
export const unbilledAiWaitOf = (error: unknown): AiWait | undefined =>
  isExpectedError(error) && error.details?.unbilled === true
    ? aiWaitOf(error)
    : undefined;

/** Whether `value` is one of core's markers, which workflow code can't return. */
export const isCoreMarker = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  (Object.hasOwn(value, heldField) ||
    Object.hasOwn(value, busyField) ||
    Object.hasOwn(value, keyField) ||
    Object.hasOwn(value, throttledField));

const busyRecordSchema = z.object({
  busyFor: z.number(),
  maxWaitMs: z.number(),
});

/**
 * One of core's markers, as a step's recorded result says it: refused for
 * load (`busyMarker`), with the seconds to wait and how long a step may
 * wait in all; or its model call failed
 * for what its AI provider showed (`keyMarkerOf`), and when; or its call
 * named a wait (`throttledMarker`), with how long the run sleeps, in ms.
 */
export type CoreMarker =
  | { kind: "throttled"; sleepMs: number }
  | ({ kind: "key" } & z.infer<typeof aiWaitRecordSchema>)
  | ({ kind: "busy" } & z.infer<typeof busyRecordSchema>);

/**
 * The marker `value` is, as recorded; none when it is a step's own result.
 * A marker core recorded always reads: one that doesn't is refused. A
 * step held for its person (`heldField`) is of a format this release
 * doesn't run: its step fails, and no catch takes it
 * (`workflow.run_format_unsupported`).
 */
export const markerOf = (value: unknown): CoreMarker | undefined => {
  if (!isCoreMarker(value) || typeof value !== "object" || value === null) {
    return undefined;
  }
  if (Object.hasOwn(value, heldField)) {
    throw workflowResourceErrors.create("workflow.run_format_unsupported");
  }
  const field = (name: string): unknown => Reflect.get(value, name);
  if (Object.hasOwn(value, keyField)) {
    return { kind: "key", ...aiWaitRecordSchema.parse(field(keyField)) };
  }
  if (Object.hasOwn(value, throttledField)) {
    return {
      kind: "throttled",
      sleepMs: z.int().positive().parse(field(throttledField)),
    };
  }
  return {
    kind: "busy",
    ...busyRecordSchema.parse({
      busyFor: field(busyField),
      maxWaitMs: field(busyMaxField),
    }),
  };
};

/**
 * What a `workflow.lineage_busy` or `workflow.queued` refusal says: the
 * seconds to wait, at least one, and how long a step may wait in all.
 */
export const busyOf = (error: unknown): Busy | undefined => {
  if (
    !isExpectedError(error) ||
    (error.code !== "workflow.lineage_busy" && error.code !== "workflow.queued")
  ) {
    return undefined;
  }
  const seconds = error.details?.retryAfterSeconds;
  const busyFor = typeof seconds === "number" && seconds >= 1 ? seconds : 1;
  const most = error.details?.maxWaitMs;
  const maxWaitMs =
    typeof most === "number" ? most : platformLimits.workflowQueuedStepMs;
  return { busyFor, maxWaitMs };
};

/**
 * A step's wait for load since its last admission: the rounds it was
 * refused for load in a row, what they wait in all (their sleeps, this
 * round's included, never the time between them), how long a step may
 * wait in all as the last refusal said, and how long this round sleeps.
 * A pause or a restart between rounds counts for none of it. Any other
 * marker means an attempt was admitted: the wait starts over
 * (`loadWaitAfter`).
 *
 * Only an admission that ended in a hold is journaled as one. An attempt
 * admitted that then fails, whose retry by the engine in the same round is
 * refused for load, keeps counting from before its admission. That errs
 * safe: such a step times out sooner, never later.
 */
interface LoadWait {
  rounds: number;
  waitedMs: number;
  maxWaitMs: number;
  sleepMs: number;
}

/** No wait for load yet. */
export const loadWaitStart: LoadWait = {
  rounds: 0,
  waitedMs: 0,
  maxWaitMs: 0,
  sleepMs: 0,
};

/**
 * The step's wait for load once its attempt answered `marker`: after a
 * refused key or a named wait, none (an attempt was admitted);
 * after a refusal for load, one round more, sleeping as long as
 * `askAgainMs` says, added to what its rounds wait in all. A round left nothing to sleep (`sleepMs` 0) has
 * waited as long as a step may.
 */
export const loadWaitAfter = (wait: LoadWait, marker: CoreMarker): LoadWait => {
  if (marker.kind !== "busy") {
    return loadWaitStart;
  }
  const sleepMs = askAgainMs({
    waited: wait.rounds,
    waitedMs: wait.waitedMs,
    maxWaitMs: marker.maxWaitMs,
  });
  return {
    rounds: wait.rounds + 1,
    waitedMs: wait.waitedMs + sleepMs,
    maxWaitMs: marker.maxWaitMs,
    sleepMs,
  };
};

/**
 * The failure of step `step`, which waited for load as long as a step may
 * (`maxWaitMs`, the quota limits' `workflowQueuedStepMs`): no retry of
 * its own is spent, and none tried.
 */
export const queueTimedOut = (step: string, maxWaitMs: number): StepError => ({
  name: "Error",
  code: "workflow.queue_timeout",
  message: `Step "${step}" waited its turn to run for ${String(Math.round(maxWaitMs / 1000))} seconds, as long as a step may wait`,
});

/**
 * How a wait or an attempt that ran out of time ends in the engine: a
 * `WorkflowTimeoutError` ("Execution timed out after 500ms"), recognised
 * by its message too, which survives every way to core.
 */
const timedOut = /^(?:WorkflowTimeoutError: )?Execution timed out\b/u;
export const isTimeout = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "WorkflowTimeoutError" || timedOut.test(error.message));

/**
 * The steps a run waits in before a step runs again (`waitStep`). They
 * are core's (workflow code can't name one), but count as the run's own
 * against the reserve, so waiting can't use up the steps core's end
 * needs.
 */
export const waitStepPrefix = `${coreStepPrefix}wait:`;

/**
 * How long a run first waits before it tries a step again (`waitMsOf`);
 * each wait after doubles, up to {@link maxWaits} times this.
 */
const defaultWaitMs = 60_000;

/** The longest wait between checks, in first waits: 15 minutes. */
const maxWaits = 15;

/**
 * What a round of a step's wait waits for (`#waitBefore`), or, for a
 * catch's retry of it, decides and sleeps before (`#retried`).
 */
type WaitKind = "busy" | "key" | "throttled" | "retry";

/**
 * The prefix of the steps of round `round` of the wait of the step keyed
 * `key` (`waitKeyOf`) for `kind`, which `waitStepOf` reads back.
 */
export const waitStep = (key: string, kind: WaitKind, round: number): string =>
  `${waitStepPrefix}${key}:${kind}:${round}`;

/** A step of a wait, its name read back (`waitStepOf`). */
interface WaitStepName {
  /** The key of the step it is of (`waitKeyOf`). */
  readonly key: string;
  /**
   * What it is: a round of a wait (`WaitKind`); a decision's or an event's
   * wait first reached, or entered; a decision's wait again (`again`), its
   * look after a wake (`woken`), or its recorded outcome.
   */
  readonly kind:
    | WaitKind
    | "again"
    | "woken"
    | "reached"
    | "entered"
    | "outcome";
  /** Which round, for a step that has them; 0 for any other. */
  readonly round: number;
  /**
   * Which step of its round, as the host named it: none for its sleep;
   * its record of waiting, of its end (`ended`) or of its time running out
   * (`timed_out`), or its step's run again (`run`); for a retry, its
   * decision (`decide`), its backoff (`wait`) and its step's run again.
   * Any other is read too, so a step the host adds to a round still
   * counts as the round's (`uncountedWaits`).
   */
  readonly part: string | undefined;
}

const waitStepName =
  /^\$grasp:wait:(?<key>[0-9a-f]{16}):(?<kind>busy|key|throttled|retry|again|woken|reached|entered|outcome)(?::(?<round>\d+)(?::(?<part>.+))?)?$/u;

/**
 * The step of a wait `name` is, read back: the one reader of the names
 * the run host gives them. Undefined for any other step.
 */
export const waitStepOf = (name: string): WaitStepName | undefined => {
  const groups = waitStepName.exec(name)?.groups;
  if (groups === undefined) {
    return undefined;
  }
  // SAFETY: the pattern takes these kinds alone, and a key and a kind
  // always.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const { key, kind, part } = groups as Pick<
    WaitStepName,
    "key" | "kind" | "part"
  >;
  return { key, kind, part, round: Number(groups.round ?? 0) };
};

/**
 * The kinds of a wait's steps (`waitStepOf`) that are not the run's own:
 *
 * - a wait for load (`busy`): its sleep, its record of waiting and the
 *   step's run again. Others' load causes it, so it counts against no
 *   allowance, or a run queued long enough behind other Apps' work would
 *   fail for it; `workflowQueuedStepMs` bounds how long it waits
 *   (quotas.ts, admission.ts);
 * - a wait its call named (`throttled`): its sleep and the step's run
 *   again. The vendor ends it, not the run's code; a round a minute at
 *   most, `workflowQueuedStepMs` in all (`throttledMarker`);
 * - a wait for its AI provider (`key`): its record, its wait,
 *   the step's run again and its end, bounded by its hold
 *   (`aiKeyHoldMsOf`) and the timed tries between (`keyRound`): the key is
 *   the organization's to replace, not the run's code;
 * - a decision's wait again, and its look, after a wake that answered
 *   nothing (`again:<round>`, `woken:<round>`, `waitForDecision`): an
 *   event of its type sent by someone else causes them, not the run's
 *   code, bounded by the engine's inbox (`maxInboxEvents`); for a test
 *   run (`RunKind.decisionsKept`), its own looks every so often too,
 *   bounded by its decision's deadline and its test's lifetime.
 */
export const uncountedWaits: ReadonlySet<string | undefined> = new Set([
  "again",
  "busy",
  "key",
  "throttled",
  "woken",
]);

/**
 * A short, stable key for the step `name` a wait holds, as the wait's own
 * step names take it: a step's name can be as long as a step name may be.
 */
export const waitKeyOf = async (name: unknown): Promise<string> => {
  const hash = await sha256Hex(String(name));
  return hash.slice(0, 16);
};

/** The first wait between checks for this deployment; tests shorten it. */
const waitMsOf = (env: Env): number => {
  const set = Number(env.WORKFLOW_OFF_WAIT_MS);
  return Number.isInteger(set) && set > 0 && set < defaultWaitMs
    ? set
    : defaultWaitMs;
};

/**
 * How long a step waits, from its model call's first refusal for the
 * organization's AI provider key, for a key that works: 7 days, then it
 * fails with `model.provider_key_failed`. Tests shorten it.
 */
const aiKeyHoldMs = 7 * 24 * 60 * 60 * 1000;

const aiKeyHoldMsOf = (env: Env): number => {
  const set = Number(env.WORKFLOW_AI_KEY_HOLD_MS);
  return Number.isInteger(set) && set > 0 && set < aiKeyHoldMs
    ? set
    : aiKeyHoldMs;
};

/** A step's wait for its AI provider, over its rounds in a row. */
export interface KeyWait {
  /** When its call first failed so; none while it isn't held. */
  since: number | undefined;
  /** What the provider showed last round, recorded; none before. */
  last: ProviderTrouble | undefined;
  /** Its rounds in a row so far. */
  rounds: number;
  /** The last round's prefix (`waitStep`), which its end is named after. */
  prefix: string;
}

/** No wait for a key yet. */
export const keyWaitStart = (): KeyWait => ({
  since: undefined,
  last: undefined,
  rounds: 0,
  prefix: "",
});

/** The code a step fails with once it waited as long as it may, by what its provider showed. */
const troubleCodes = {
  refused: "model.provider_key_failed",
  not_answering: "model.provider_unavailable",
  limiting: "model.rate_limited",
} as const satisfies Record<ProviderTrouble, ModelErrorCode>;

/**
 * The failure of step `step`, which waited for its AI provider as long as
 * a step may (`aiKeyHoldMsOf`), by what the provider showed last.
 */
export const keyTimedOut = (
  step: string,
  trouble: ProviderTrouble
): StepError => {
  const code = troubleCodes[trouble];
  return {
    name: "Error",
    code,
    message: `Step "${step}" waited for its AI provider as long as a step may. ${modelErrors.create(code).message}`,
  };
};

/**
 * Round `prefix` of a step's wait for its AI provider, its
 * attempt having answered `marker`: past its hold (`aiKeyHoldMsOf`, from
 * the first failure, as the markers recorded it), `"timed_out"`; else the
 * wait recorded on its first round and whenever what the provider shows
 * changes (`started`, in a step of its own), then a durable wait that
 * replacing a key ends (`aiWakeType`, ai-waits.ts), or else the next timed
 * try: a minute first (`waitMsOf`), doubling up to 15 minutes, for a
 * provider that answers again or lifts its limit. Read off the recorded
 * markers alone, so every replay waits the same.
 */
export const keyRound = async (
  run: Pick<RunStep, "do" | "waitForEvent">,
  env: Env,
  prefix: string,
  marker: { at: number } & AiWait,
  wait: KeyWait,
  started: (since: number, aiWait: AiWait) => Promise<void>
): Promise<"timed_out" | undefined> => {
  wait.since ??= marker.at;
  const { since } = wait;
  wait.rounds += 1;
  wait.prefix = prefix;
  const ends = since + aiKeyHoldMsOf(env);
  if (marker.at >= ends) {
    return "timed_out";
  }
  if (wait.last !== marker.trouble) {
    wait.last = marker.trouble;
    const { provider, trouble } = marker;
    await run.do(`${prefix}:waiting`, {}, async () => {
      await started(since, { provider, trouble });
      return null;
    });
  }
  const first = waitMsOf(env);
  try {
    await run.waitForEvent(prefix, {
      type: aiWakeType,
      timeout: Math.min(
        first * 2 ** (wait.rounds - 1),
        first * maxWaits,
        ends - marker.at
      ),
    });
  } catch (error) {
    if (!isTimeout(error)) {
      throw error;
    }
  }
  return undefined;
};

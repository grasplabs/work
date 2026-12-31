import { modelErrors } from "@grasp-os/shared/models";
import { teammateErrors } from "@grasp-os/shared/teammates";

import { whyFailed } from "../models/failures.ts";
import type { WhyFailed } from "../models/failures.ts";
import { doublingMs } from "../platform/backoff.ts";

/** How often a draft is begun before it counts as one that can't be written. */
export const triesMost = 5;
const minuteMs = 60_000;
export const quarterMs = 15 * minuteMs;
const dayMs = 24 * 60 * minuteMs;

type HoldKind = "provider" | "account" | "asleep" | "stumbled";

/**
 * A teammate that writes nothing for now, as the last thing that stopped it
 * stops whatever comes next too. After `until` it writes one draft, and
 * once one is written the hold is over.
 */
export interface Hold {
  kind: HoldKind;
  since: number;
  until: number;
  /** How often it held in a row, each time longer. */
  times: number;
  /** What it waits for, as a card says it; null where nothing more is known. */
  code: string | null;
}

type Trouble =
  | WhyFailed
  /** The teammate does no work: paused, or without an owner. */
  | { kind: "asleep" }
  /** What it was being written from changed meanwhile. */
  | { kind: "changed" }
  /** Something of our own didn't answer, or broke. */
  | { kind: "stumbled" };

/** Our own refusals that another try may answer; the others say the same again. */
const troubles: Readonly<Record<string, Exclude<Trouble, WhyFailed>["kind"]>> =
  {
    "teammate.unavailable": "stumbled",
    "teammate.paused": "asleep",
    "teammate.no_owner": "asleep",
    "teammate.changed": "changed",
    "teammate.conflict": "changed",
  };
const troubleOf = (error: unknown): Trouble => {
  const why = whyFailed(error);
  if (why !== undefined) {
    return why;
  }
  const code = teammateErrors.codeOf(error);
  return {
    kind: code === undefined ? "stumbled" : (troubles[code] ?? "refused"),
  };
};

/** Said of the teammate or of the page, these would mislead on a card. */
const misleading: ReadonlySet<string> = new Set([
  "teammate.conflict",
  "teammate.forbidden",
  "teammate.not_found",
]);
/** What a card says of a draft that couldn't be written, as a code of `modelErrors` or `teammateErrors`. */
export const failureCodeOf = (error: unknown): string => {
  const code = teammateErrors.codeOf(error) ?? modelErrors.codeOf(error);
  if (code === undefined) {
    return "teammate.unavailable";
  }
  return misleading.has(code) ? "teammate.changed" : code;
};

const holdKindOf = (
  kind: Exclude<Trouble["kind"], "refused" | "broken" | "slow" | "changed">
): HoldKind =>
  kind === "unavailable" || kind === "rate_limited" ? "provider" : kind;

/** The hold after one more failure for `trouble`: one still running stays, so several failing together count once. */
const held = (
  trouble: Trouble,
  holdKind: HoldKind,
  code: string | null,
  hold: Hold | undefined,
  same: boolean,
  now: number
): Hold => {
  if (hold !== undefined && hold.until > now) {
    return hold;
  }
  const kept = same ? hold : undefined;
  const times = (kept?.times ?? 0) + 1;
  const asked =
    trouble.kind === "rate_limited" ? trouble.retryAfterSeconds * 1000 : 0;
  return {
    kind: kept?.kind ?? holdKind,
    since: kept?.since ?? now,
    until: now + Math.max(asked, doublingMs(minuteMs, times, quarterMs)),
    times,
    code: code ?? hold?.code ?? null,
  };
};

/**
 * Whether a draft that failed with `error` is begun again, and what then
 * holds for the teammate; undefined where it ends. `tries` is how often it
 * was begun, this time included, `askedAt` when it was asked for, and
 * `kept` whether an earlier text of it is there to go on with.
 *
 * What stops every draft alike is no fault of this one, so that only counts
 * as a try where the teammate was writing well until then: a draft that
 * fails again and again while others are written has to end.
 */
export const nextTry = (
  error: unknown,
  { tries, askedAt, kept }: { tries: number; askedAt: number; kept: boolean },
  hold: Hold | undefined,
  now: number
): { tries: number; hold: Hold | undefined } | undefined => {
  const trouble = troubleOf(error);
  const { kind } = trouble;
  // The gateway asked for a usable answer a second time already.
  if (kind === "refused" || kind === "broken") {
    return undefined;
  }
  if (kind === "slow" || kind === "changed") {
    // It says nothing of the next draft, and one more try shows whether it
    // was chance. That one still has a try left, so an outage then only
    // makes it wait.
    return tries >= triesMost - 1 ? undefined : { tries: triesMost - 2, hold };
  }
  const longest = {
    asleep: kept ? 0 : Infinity,
    stumbled: Infinity,
    unavailable: dayMs,
    rate_limited: dayMs,
    // Somebody has to see to it, and may be away.
    account: 7 * dayMs,
  }[kind];
  const code = kind === "stumbled" ? null : failureCodeOf(error);
  const holdKind = holdKindOf(kind);
  // Provider failures share one hold clock and wait; one stumble of our own
  // keeps what an account or provider hold says. Switching hold kinds starts
  // afresh and counts as a try so alternating failures still end.
  const same =
    hold !== undefined && (kind === "stumbled" || hold.kind === holdKind);
  // The time a teammate was asleep, or wrote for others, doesn't count.
  if (now - Math.max(askedAt, same ? hold.since : now) >= longest) {
    return undefined;
  }
  const counts = kind === "stumbled" || (kind !== "asleep" && !same);
  if (counts && tries >= triesMost) {
    return undefined;
  }
  return {
    tries: counts ? tries : tries - 1,
    hold: held(trouble, holdKind, code, hold, same, now),
  };
};

const patienceMs = [1000, 5000, 15_000];
/**
 * `ask`, again after a moment where something of our own stumbled: what
 * hangs on its answer is worth more than the wait. Stops when `signal`
 * aborts.
 */
export const patiently = async <T>(
  ask: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> => {
  for (const ms of patienceMs) {
    signal?.throwIfAborted();
    try {
      // oxlint-disable-next-line no-await-in-loop -- each asks only once the one before failed
      return await ask();
    } catch (error) {
      if (signal?.aborted === true || troubleOf(error).kind !== "stumbled") {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop
    await scheduler.wait(ms, signal === undefined ? undefined : { signal });
  }
  signal?.throwIfAborted();
  return await ask();
};

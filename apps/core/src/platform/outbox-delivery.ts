import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import type {
  SubmissionIntent,
  SubmissionIntentKind,
} from "@grasp-os/shared/submissions";

// Handing a committed submission's intents over to whoever takes them,
// the same for every outbox that holds them: each business store's
// (data-stores/data-store.ts). Each outbox leases, settles and retries its own
// entries; what an entry is, who takes it, how long a hand-over may take
// and how failures back off is here, once.

/** An entry as a consumer takes it. */
export interface OutboxEntry {
  /** The same each time it is handed over. */
  id: string;
  /** Commit time in milliseconds, stable across hand-overs. */
  createdAt: number;
  intent: SubmissionIntent;
  /** How many hand-overs of it failed before. */
  attempts: number;
  /** After this many failures, only reconcile an uncertain outcome. */
  maxAttempts?: number;
  /** Keep an uncertain timeout for reconciliation even on the last attempt. */
  reconcileOnTimeout?: () => void;
  /** A refusal or exhaustion awaiting confirmation of any earlier commit. */
  pendingRefusal?: string | undefined;
  /** Save a refusal or exhausted retry budget under the lease before auditing. */
  rememberRefusal?: (code: string) => void;
  /** Hand-over deadline in epoch milliseconds, for writes checked by the database. */
  endsAt: number;
  /** Aborted once the hand-over's time is up. */
  signal: AbortSignal;
}

/**
 * Takes one entry: `delivered`, or settled undeliverable for good with a
 * code (`{ undeliverable }`), such as a run that ended. Throws to have it
 * handed over again later.
 *
 * A consumer must stop once `signal` aborts, and must take each entry ID
 * once: a hand-over that timed out (or whose drain died, or stalled past
 * its lease) is handed over again, under the same ID, possibly while the
 * first call still runs.
 */
export type OutboxConsumer = (
  entry: OutboxEntry
) => Promise<"delivered" | { undeliverable: string }>;

export type OutboxConsumers = Partial<
  Record<SubmissionIntentKind, OutboxConsumer>
>;

/**
 * The consumer `consumers` has for `kind`: only an own property that is a
 * function, so neither an inherited member nor a key set to undefined
 * (a map built from an optional lookup) counts. Each outbox stages and
 * drains by it, so nothing is staged that its drain would find no
 * consumer for.
 */
export const consumerFor = (
  consumers: OutboxConsumers,
  kind: SubmissionIntentKind
): OutboxConsumer | undefined => {
  const consumer = Object.hasOwn(consumers, kind) ? consumers[kind] : undefined;
  return typeof consumer === "function" ? consumer : undefined;
};

/** How a drain goes. */
export interface DrainOptions {
  /** The time it starts at; its clock runs on from there. */
  now?: Date;
  /** How long one hand-over may take. */
  timeoutMs?: number;
  /**
   * How long the drain goes on handing entries over: checked before each
   * entry, so it hands over at least one.
   */
  budgetMs?: number;
  /** How many failed hand-overs settle an entry as undeliverable. */
  maxAttempts?: number;
}

/** How long one hand-over may take, unless a drain says otherwise. */
export const defaultTimeoutMs = 30_000;

/**
 * Refuses a hand-over limit that is not a positive number of milliseconds:
 * a lease lasts twice the limit, and only a positive one makes a lease
 * taken after another ran out end strictly later, which fences the drain
 * that lost it off from settling the entry.
 */
export const assertTimeout = (timeoutMs: number): void => {
  if (!(timeoutMs > 0)) {
    throw new RangeError(
      `A hand-over's limit must be above 0 ms, not ${timeoutMs}.`
    );
  }
};

/** How long a drain goes on handing over, unless it says otherwise. */
export const defaultBudgetMs = 20_000;

/**
 * How many failed hand-overs settle an entry as undeliverable, unless a
 * drain says otherwise: the backoff reaches hourly by the 8th, so this is
 * about a day of hourly retries, enough to outlast a consumer's outage.
 * Its consumers' delivery (GRA-372) is to confirm it.
 */
export const defaultMaxAttempts = 32;

/** How an entry whose hand-overs all failed settles. */
export const attemptsExhausted = "outbox.attempts_exhausted";

/** The longest wait before an entry is handed over again. */
const maxBackoffMs = 60 * 60 * 1000;

/** The wait before the next hand-over, after `attempts` failed ones. */
export const backoffMs = (attempts: number): number =>
  Math.min(maxBackoffMs, 30_000 * 2 ** Math.min(attempts - 1, 20));

/** A failed read cannot establish whether the effect already committed. */
export class UnconfirmedDeliveryError extends Error {
  override name = "UnconfirmedDeliveryError";
  readonly pendingRefusal: string | undefined;

  constructor(
    message: string,
    options?: ErrorOptions & { pendingRefusal?: string | undefined }
  ) {
    super(message, options);
    this.pendingRefusal = options?.pendingRefusal;
  }
}

/** What a hand-over came to. */
export type Handed =
  | { settled: "delivered" | { undeliverable: string } }
  | { failed: unknown };

/** Hands `entry` to `consumer`, within `timeoutMs`. */
export const handOver = async (
  consumer: OutboxConsumer,
  entry: Omit<OutboxEntry, "signal" | "endsAt">,
  timeoutMs: number
): Promise<Handed> => {
  const limit = deadline(timeoutMs);
  let { pendingRefusal } = entry;
  let reconcileOnTimeout = false;
  try {
    return {
      settled: await Promise.race([
        consumer({
          ...entry,
          endsAt: limit.endsAt,
          signal: limit.signal,
          reconcileOnTimeout: () => {
            reconcileOnTimeout = true;
          },
          rememberRefusal: (code) => {
            pendingRefusal = code;
            entry.rememberRefusal?.(code);
          },
        }),
        whenAborted(limit.signal),
      ]),
    };
  } catch (error) {
    return {
      failed:
        (limit.signal.aborted && reconcileOnTimeout) ||
        pendingRefusal !== undefined
          ? new UnconfirmedDeliveryError("Delivery unconfirmed", {
              cause: error,
              pendingRefusal,
            })
          : error,
    };
  } finally {
    limit.clear();
  }
};

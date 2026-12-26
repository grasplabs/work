// How a run object hands its host what the run's outbox holds
// (notifications.ts): soon after each write, beside the run, and from the
// alarm, which every alarm the run object sets is brought forward for
// (shared-alarm.ts). One delivery at a time, a batch at a time, in order;
// a batch is dropped once the host has it, and handed over again, after a
// backoff, when the host fails or doesn't answer in time.
import { notifyDue } from "./journal.ts";
import type { RunRow } from "./journal.ts";
import { warnRecovered } from "./log.ts";
import {
  defaultNotifyTimeoutMs,
  failedIn,
  readPending,
  takenIn,
} from "./notifications.ts";
import type { RunNotification } from "./notifications.ts";

/**
 * Awaits the host's answer, or fails once `ms` have passed without it: a
 * host that never answers counts as one that failed.
 */
const answeredWithin = async (
  answer: Promise<void>,
  ms: number
): Promise<void> => {
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    deadline.reject(
      new Error(`The host didn't take its notifications within ${ms} ms`)
    );
  }, ms);
  try {
    await Promise.race([answer, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The longest a host may give `notify`: a minute, well under an alarm
 * handler's wall time, which an alarm's delivery comes out of.
 */
const maxNotifyTimeoutMs = 60_000;

/** How much one delivery hands over, and whether a backoff holds it. */
interface DeliveryLimits {
  readonly batches: number;
  readonly force: boolean;
}

/**
 * Whether the run's outbox is due: at once whenever it holds anything,
 * whatever time it was stamped with, but not in a failed host's backoff,
 * unless `force`.
 */
const isDue = (run: RunRow, force: boolean, now: number): boolean =>
  run.notify_at !== null &&
  (force || run.notify_failures === 0 || run.notify_at <= now);

/**
 * The host's timeout, checked: whole milliseconds from 1 to a minute
 * (`maxNotifyTimeoutMs`). One the host got wrong refuses a run's start, and
 * fails each delivery (logged), never runs with a value no timer keeps.
 */
export const notifyTimeoutOf = (ms: number): number => {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > maxNotifyTimeoutMs) {
    throw new TypeError(
      `A run's notifyTimeoutMs is a whole number of milliseconds from 1 to ${maxNotifyTimeoutMs}: ${String(ms)}`
    );
  }
  return ms;
};

/** What a delivery needs of the run object. */
interface DeliveryHost {
  /** The object's run, read now, if it has one. */
  run: () => RunRow | undefined;
  /** The time, as the run measures it. */
  now: () => number;
  /** How long `notify` may take (`WorkflowRun.notifyTimeoutMs`), unchecked. */
  timeoutMs: () => number;
  /** The host's own: `WorkflowRun.notify`. */
  notify: (notifications: readonly RunNotification[]) => Promise<void>;
  /** Called once a delivery has ended, however it did: sets the alarm (run.ts, `#settleAlarm`). */
  ended: () => Promise<void>;
}

/** The deliveries of a run object's notifications to its host. */
export class NotificationDelivery {
  readonly #storage: DurableObjectStorage;
  readonly #host: DeliveryHost;
  /** When the batch out to the host was handed over, if one is out. */
  #handedAt: number | undefined;
  /** The delivery out to the host, if one is. */
  #delivery: Promise<void> | undefined;
  /** Whether a delivery is queued for the writes since the last began. */
  #followUp = false;

  constructor(storage: DurableObjectStorage, host: DeliveryHost) {
    this.#storage = storage;
    this.#host = host;
  }

  /**
   * When the outbox next needs the alarm: when it is due, but while a
   * batch is out to the host, not before that batch's timeout, so the
   * alarm doesn't come again and again for what is already out.
   */
  obligation(): number | null {
    const due = notifyDue(this.#storage.sql);
    if (due === null || this.#handedAt === undefined) {
      return due;
    }
    let timeout: number;
    try {
      timeout = notifyTimeoutOf(this.#host.timeoutMs());
    } catch {
      timeout = defaultNotifyTimeoutMs;
    }
    return Math.max(due, this.#handedAt + timeout);
  }

  /**
   * Hands the host one batch of the notifications that are due, before the
   * alarm reads the run, so a long outbox doesn't eat into the wall time
   * of the activation after it: the rest go out after, from the write that
   * dropped the batch. `none`: the host has taken them all. `later`: some
   * wait out a failed host's backoff, or a delivery already out has them.
   * `delivered`: a batch went out. `force`: even in a backoff, before a
   * purge that would drop them. A failure is the delivery's to recover
   * (#deliverDue), never the alarm's.
   */
  async oneBatch(force: boolean): Promise<"none" | "later" | "delivered"> {
    let run: RunRow | undefined;
    try {
      run = this.#host.run();
    } catch {
      return "none";
    }
    if (run?.notify_at === null || run === undefined) {
      return "none";
    }
    if (!isDue(run, force, this.#host.now()) || this.#delivery !== undefined) {
      return "later";
    }
    await this.#deliver({ batches: 1, force });
    return "delivered";
  }

  /**
   * Hands what is due of the outbox to the host (#deliverDue reads what
   * is): once the write that called this has gone with its alarm write,
   * a microtask later, so the host's code never runs inside the run's own
   * turn.
   */
  soon(): void {
    // One read of the outbox's due time: an empty one costs no more.
    try {
      if (notifyDue(this.#storage.sql) === null) {
        return;
      }
    } catch {
      return;
    }
    // One follow-up at most: writes while a delivery is out (or while the
    // follow-up waits for it) are all taken by the follow-up's read.
    if (this.#followUp) {
      return;
    }
    this.#followUp = true;
    queueMicrotask(() => {
      void this.#deliverFollowUp();
    });
  }

  /**
   * The follow-up delivery: once the one out has ended, it reads the
   * outbox afresh; writes from its start on queue the next.
   */
  async #deliverFollowUp(): Promise<void> {
    while (this.#delivery !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one delivery at a time
      await this.#delivery;
    }
    this.#followUp = false;
    await this.#deliver({ batches: Number.POSITIVE_INFINITY, force: false });
  }

  /**
   * Delivers what is due to the host, one delivery at a time: a second
   * waits for the one out, then reads the outbox again.
   */
  async #deliver(limits: DeliveryLimits): Promise<void> {
    while (this.#delivery !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one delivery at a time
      await this.#delivery;
    }
    const delivery = (async (): Promise<void> => {
      try {
        await this.#deliverDue(limits);
      } finally {
        this.#handedAt = undefined;
        this.#delivery = undefined;
      }
      await this.#host.ended();
    })();
    this.#delivery = delivery;
    await delivery;
  }

  /**
   * Hands the host what it hasn't taken, a batch at a time, in order, up
   * to `limits.batches`, and drops each batch once it has. Due at once,
   * whatever time the outbox was stamped with, unless the host failed
   * and its backoff isn't over (`limits.force`: even then, once, before a
   * purge). A failure (the host's, or storage's) is logged, never
   * thrown: the alarm, brought forward to the outbox's due time by the
   * write that filled it, hands it over again.
   */
  async #deliverDue(limits: DeliveryLimits): Promise<void> {
    const storage = this.#storage;
    const { sql } = storage;
    for (let batches = 0; batches < limits.batches; batches += 1) {
      let batch: RunNotification[];
      try {
        const run = this.#host.run();
        if (run === undefined || !isDue(run, limits.force, this.#host.now())) {
          return;
        }
        batch = readPending(sql, run);
      } catch (error) {
        warnRecovered("workflow_notify_read_failed", error);
        return;
      }
      const last = batch.at(-1);
      try {
        if (last !== undefined) {
          // Checked before the host is called: a timeout no timer keeps
          // hands nothing over.
          const timeout = notifyTimeoutOf(this.#host.timeoutMs());
          this.#handedAt = this.#host.now();
          // oxlint-disable-next-line no-await-in-loop -- one batch at a time, in order
          await answeredWithin(this.#host.notify(batch), timeout);
        }
      } catch (error) {
        warnRecovered("workflow_notify_failed", error);
        this.#putOff(last?.runId ?? "");
        return;
      }
      try {
        const taken = storage.transactionSync((): boolean => {
          const run = this.#host.run();
          // The run the host was told of, not one created since under
          // the same ID.
          if (
            run === undefined ||
            (last !== undefined && run.run_uid !== last.runId)
          ) {
            return false;
          }
          takenIn(sql, last?.sequence ?? 0);
          return true;
        });
        if (!taken) {
          return;
        }
      } catch (error) {
        // Handed over again by the alarm: at least once.
        warnRecovered("workflow_notify_take_failed", error);
        return;
      }
    }
  }

  /**
   * Puts the next delivery off after the host failed to take the batch of
   * the run `runId`; the delivery's end then sets the alarm to it
   * (`DeliveryHost.ended`). A run created since under the same ID isn't put off
   * for another run's failure.
   */
  #putOff(runId: string): void {
    const storage = this.#storage;
    try {
      storage.transactionSync(() => {
        if (this.#host.run()?.run_uid === runId) {
          failedIn(storage.sql, this.#host.now());
        }
      });
    } catch (error) {
      warnRecovered("workflow_notify_put_off_failed", error);
    }
  }
}

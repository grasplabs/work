import type { AuditEvent } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";

import { drainObjectOutbox } from "./audit-outbox.ts";

// A Durable Object's audit outbox (its `audit_outbox` table,
// db/object-outbox.ts): what the object audits is stored in the same
// transaction as the change it records (`add`), so both are kept or
// neither; right after, in the same step, the object's alarm is armed and
// the event delivered to the audit log in the background (`deliverSoon`),
// so one that restarts in between delivers at its alarm; the alarm drains
// again while any is left (`drain`), waiting longer each time the log is
// out of reach, and an object that opens with events held delivers them. Delivery is at least
// once: an event keeps the ID it was made with, which the log keeps once.
// Events go oldest first, a bounded number per drain
// (`drainObjectOutbox`). An object that erases what it holds keeps its
// outbox until it is delivered: the record of what it did outlives it.
//
// The one way a SQLite-backed object audits; nothing here knows what the
// object holds.

/** The pauses before a drain that left events is tried again. */
const retryMs = { first: 5000, most: 15 * 60 * 1000 };

/**
 * The most events an outbox holds: past it, a change that audits is
 * refused, so nothing lands unaudited while the log stays out of reach,
 * and an error says the outbox isn't draining. Some 10 MB at most.
 */
const heldMost = 10_000;

export class ObjectOutbox {
  readonly #ctx: DurableObjectState;
  readonly #env: Env;
  #retryMs = retryMs.first;

  /** The object's outbox, delivering at once what it holds as it opens. */
  constructor(ctx: DurableObjectState, env: Env) {
    this.#ctx = ctx;
    this.#env = env;
    const [held] = ctx.storage.sql
      .exec("SELECT 1 FROM audit_outbox LIMIT 1")
      .toArray();
    if (held !== undefined) {
      this.deliverSoon();
    }
  }

  /**
   * Stores `event` to deliver, once by its ID, within the caller's
   * transaction (`transactionSync`). Refused once the outbox holds
   * `heldMost`.
   */
  add(event: AuditEvent): void {
    const { sql } = this.#ctx.storage;
    const [held] = sql
      .exec<{ count: number }>("SELECT count(*) AS count FROM audit_outbox")
      .toArray();
    if ((held?.count ?? 0) >= heldMost) {
      log.error("audit.outbox_full", {
        object: this.#ctx.id.name ?? this.#ctx.id.toString(),
        held: held?.count ?? 0,
      });
      throw new Error(
        "The audit outbox is full: the audit log is out of reach."
      );
    }
    sql.exec(
      "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING",
      event.id,
      JSON.stringify(event),
      Date.now()
    );
  }

  /**
   * Delivers what was added, in the background, right after the change
   * that added it: the alarm armed first, so a restart before delivery
   * leaves it to the alarm.
   */
  deliverSoon(): void {
    this.#ctx.waitUntil(
      (async () => {
        await this.#armBy(Date.now() + retryMs.first);
        await this.drain();
      })()
    );
  }

  /**
   * Delivers the outbox to the audit log, trying at most `loneNotes` of
   * the Brain's notes alone (`drainObjectOutbox`: none beside a change, a
   * share from the alarm, which runs alone). While any is left, the alarm
   * is set to try again, waiting twice as long each time, up to
   * `retryMs.most`.
   */
  async drain(loneNotes = 0): Promise<void> {
    const left = await drainObjectOutbox(
      this.#env,
      this.#ctx.storage.sql,
      loneNotes
    );
    if (left === 0) {
      this.#retryMs = retryMs.first;
      return;
    }
    const wait = this.#retryMs;
    if (wait === retryMs.most) {
      log.error("audit.outbox_not_draining", {
        object: this.#ctx.id.name ?? this.#ctx.id.toString(),
        held: left,
      });
    }
    this.#retryMs = Math.min(wait * 2, retryMs.most);
    await this.#armBy(Date.now() + wait);
  }

  /** Sets the object's alarm for `time`, unless one is set sooner. */
  async #armBy(time: number): Promise<void> {
    const set = await this.#ctx.storage.getAlarm();
    if (set === null || set > time) {
      await this.#ctx.storage.setAlarm(time);
    }
  }
}

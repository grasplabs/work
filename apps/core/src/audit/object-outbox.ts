import { auditOutboxErrors } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";

import { drainObjectOutbox } from "./outbox.ts";

// A Durable Object's audit outbox (its `audit_outbox` table,
// db/object-outbox.ts): what the object audits is stored in the same
// transaction as the change it records (`add`), so both are kept or
// neither. Right after, with no await between, the object's alarm is set
// for the outbox's next delivery (`deliverSoon`, through the object's
// `wake`): writes with no await between are stored atomically, an alarm's
// as any (Cloudflare's storage API), so an object that restarts before
// delivering delivers at its alarm. The delivery then runs in the
// background; the alarm drains again while any is left (`drain`), waiting
// longer each time the log is out of reach, and an object that opens with
// events held delivers them. Delivery is at least once: an event keeps
// the ID it was made with, which the log keeps once. Events go oldest
// first, a bounded number per drain (`drainObjectOutbox`). An object that
// erases what it holds keeps its outbox until it is delivered: the record
// of what it did outlives it.
//
// The one way a SQLite-backed object audits, but for a chat's own, which
// delivers its events beside its turn records, by the same rule
// (chat/assistant/conversation.ts `deliverAudit`). Nothing here knows what the
// object holds. Its alarm is one duty of its object's (platform/alarms.ts): the
// outbox says when it next needs waking (`nextWake`), and the object sets
// its one alarm for the soonest of its duties.

/** The pauses before a drain that left events is tried again. */
const retryMs = { first: 5000, most: 15 * 60 * 1000 };

/**
 * The most events an outbox holds: past it, a change its object is asked
 * for is refused (`refuseWhenFull`), so nothing new lands unaudited while
 * the log stays out of reach. Some 10 MB at most.
 */
const heldMost = 10_000;

export class ObjectOutbox {
  readonly #ctx: DurableObjectState;
  readonly #env: Env;
  /**
   * Sets the object's alarm for the soonest of its duties (platform/alarms.ts).
   */
  readonly #wake: () => void;
  #retryMs = retryMs.first;
  /** When the next delivery is due; null while nothing is held. */
  #dueAt: number | null = null;

  /**
   * The object's outbox, delivering at once what it holds as it opens. It
   * is due from then on, yet doesn't set the alarm here: its object is
   * still being built and can't say its duties yet, so the alarm the
   * change set stays as it is until the object wakes (once it holds the
   * outbox) or the delivery ends.
   */
  constructor(ctx: DurableObjectState, env: Env, wake: () => void) {
    this.#ctx = ctx;
    this.#env = env;
    this.#wake = wake;
    if (this.#held() > 0) {
      this.#dueAt = Date.now() + retryMs.first;
      this.#ctx.waitUntil(this.drain());
    }
  }

  /**
   * Refuses a change its object is asked for (`audit.outbox_full`, to try
   * again later) once the outbox holds `heldMost`: called before the
   * change, never for what the object does by itself (a read that follows
   * a publish), which the outbox always takes.
   */
  refuseWhenFull(): void {
    const held = this.#held();
    if (held >= heldMost) {
      log.error("audit.outbox_full", {
        object: this.#ctx.id.name ?? this.#ctx.id.toString(),
        held,
      });
      throw auditOutboxErrors.create("audit.outbox_full");
    }
  }

  /** Stores `event` to deliver, once by its ID, within the caller's transaction. */
  add(event: AuditEvent): void {
    this.#ctx.storage.sql.exec(
      "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING",
      event.id,
      JSON.stringify(event),
      Date.now()
    );
  }

  /** When the outbox next needs its object woken; null while it holds nothing. */
  nextWake(): number | null {
    return this.#dueAt;
  }

  /**
   * Right after the change that added events, with no await between: the
   * alarm set for their delivery, stored with the change; then delivered
   * in the background.
   */
  deliverSoon(): void {
    this.#dueAt = Date.now() + retryMs.first;
    this.#wake();
    this.#ctx.waitUntil(this.drain());
  }

  /**
   * Delivers the outbox to the audit log, trying at most `loneNotes` of
   * the Brain's notes alone (`drainObjectOutbox`: none beside a change, a
   * share from the alarm, which runs alone). While any is left it is due
   * again, twice as late each time, up to `retryMs.most`; once none is,
   * it needs no waking.
   */
  async drain(loneNotes = 0): Promise<void> {
    const left = await drainObjectOutbox(
      this.#env,
      this.#ctx.storage.sql,
      loneNotes
    );
    if (left === 0) {
      this.#retryMs = retryMs.first;
      this.#dueAt = null;
    } else {
      const wait = this.#retryMs;
      if (wait === retryMs.most) {
        log.error("audit.outbox_not_draining", {
          object: this.#ctx.id.name ?? this.#ctx.id.toString(),
          held: left,
        });
      }
      this.#retryMs = Math.min(wait * 2, retryMs.most);
      this.#dueAt = Date.now() + wait;
    }
    this.#wake();
  }

  #held(): number {
    const [held] = this.#ctx.storage.sql
      .exec<{ count: number }>("SELECT count(*) AS count FROM audit_outbox")
      .toArray();
    return held?.count ?? 0;
  }
}

import { errorFields, log } from "@grasp-os/shared/log";
import { storeIntentSchema } from "@grasp-os/shared/stores";
import type { Commit } from "@grasp-os/shared/stores";
import { and, asc, eq, isNull, lte, min, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { outbox } from "../db/data-store/schema.ts";
import {
  assertTimeout,
  attemptsExhausted,
  backoffMs,
  consumerFor,
  defaultBudgetMs,
  defaultMaxAttempts,
  defaultTimeoutMs,
  handOver,
  UnconfirmedDeliveryError,
} from "../platform/outbox-delivery.ts";
import type {
  DrainOptions,
  OutboxConsumers,
} from "../platform/outbox-delivery.ts";

// What a store's commits start or send (`sdk_change_outbox`): written with
// the commit's records, handed over by the store's alarm after it.
//
// So that no entry is lost, and none is acted on twice, an entry commits
// with its records, stays until settled, is leased before each hand-over
// and settled only by the lease holder, and keeps one ID however often it
// is handed over: a drain that dies mid-way, or stalls past its lease (a
// starved isolate, a slow write), leaves the lease to run out, and the
// entry is handed over again under that ID, while the drain that lost the
// lease settles nothing. A kind nothing takes can't be staged; one whose
// consumer is gone fails its attempts like any hand-over, so a rollback
// doesn't drop it, and is settled as `outbox.no_consumer` once they run out
// unless a saved outcome still needs reconciliation. Every commit gives its
// entries IDs of their own (its number in the store's order), so a key that
// commits again after its tombstone went never reuses one.

/** Most entries one pass of a drain reads at a time. */
const page = 100;

/**
 * A form's intent without what the form sent (`app.form_sent`, core's
 * apps/webhook-queue.ts): its values are kept only to hand them to the
 * App's webhooks, and may hold fields no record keeps.
 */
const formValuesCleared = sql`json_set(${outbox.intent}, '$.data.values', json('null'))`;

/**
 * A send to people without what it said (`app.notify`, core's
 * apps/notifications.ts): its title and body are kept only to tell them,
 * and the notifications they got hold them from then on.
 */
const notificationCleared = sql`json_set(${outbox.intent}, '$.data.notification', json('null'))`;

/**
 * An entry's intent once it is settled: a form's without its values, and
 * a send to people without what it said, as nothing hands either over
 * again; any other's as it was.
 */
const settledIntent = sql`CASE ${outbox.kind}
  WHEN 'app.form_sent' THEN ${formValuesCleared}
  WHEN 'app.notify' THEN ${notificationCleared}
  ELSE ${outbox.intent} END`;

/** A stored intent, or undefined if it no longer reads as one. */
const intentOf = (stored: string) => {
  let json: unknown = null;
  try {
    json = JSON.parse(stored);
  } catch {
    // Not JSON: unreadable, as below.
  }
  return storeIntentSchema.safeParse(json).data;
};

/** A store's outbox. */
export class ChangeOutbox {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /**
   * Adds the entries of commit number `commit`, made under receipt
   * `receiptId`, in the commit's transaction.
   */
  add(
    receiptId: string,
    commit: number,
    intents: NonNullable<Commit["intents"]>,
    now: number
  ): void {
    for (const [position, intent] of intents.entries()) {
      this.#db
        .insert(outbox)
        .values({
          // The commit's number makes it unique: a key whose tombstone
          // went can commit again under the same receipt ID, and its
          // entries must not pass for the ones a consumer already took.
          id: `${receiptId}:${commit}:${position}`,
          receiptId,
          position,
          kind: intent.kind,
          intent: JSON.stringify(intent),
          createdAt: now,
          nextAttemptAt: now,
        })
        .run();
    }
  }

  /** Clears what forms `person` sent held, handed over or not. */
  forgetForms(person: string): void {
    this.#db
      .update(outbox)
      .set({ intent: formValuesCleared })
      .where(
        and(
          eq(outbox.kind, "app.form_sent"),
          sql`json_extract(${outbox.intent}, '$.data.userId') = ${person}`
        )
      )
      .run();
  }

  /**
   * Hands the outbox's due entries over to `consumers`, oldest first, one
   * at a time, until none are due or the drain's budget is spent (checked
   * before each entry but the first). Each is leased at the drain's time
   * when its turn comes, and settled, or put back for later when the
   * hand-over failed (settled as `outbox.attempts_exhausted` past
   * `maxAttempts`), only while the drain still holds that lease. An entry
   * whose kind nothing takes any more (its consumer went in a later
   * release, or not yet in one rolling out) fails its attempt, and is
   * settled as `outbox.no_consumer` once its attempts run out. A saved
   * outcome still needs reconciliation, so it waits for its consumer.
   * Run by the alarm.
   */
  async drain(
    consumers: OutboxConsumers,
    {
      now = new Date(),
      timeoutMs = defaultTimeoutMs,
      budgetMs = defaultBudgetMs,
      maxAttempts = defaultMaxAttempts,
    }: DrainOptions = {}
  ): Promise<void> {
    assertTimeout(timeoutMs);
    const started = Date.now();
    const clock = () => now.getTime() + (Date.now() - started);
    const handed = new Set<string>();
    for (;;) {
      const due = this.#db
        .select({ id: outbox.id })
        .from(outbox)
        .where(
          and(isNull(outbox.settledAt), lte(outbox.nextAttemptAt, clock()))
        )
        .orderBy(asc(sql`rowid`))
        .limit(page)
        .all()
        .filter(({ id }) => !handed.has(id));
      if (due.length === 0) {
        return;
      }
      for (const { id } of due) {
        if (handed.size > 0 && Date.now() - started >= budgetMs) {
          return;
        }
        handed.add(id);
        // One after the other: in the order they were committed.
        // oxlint-disable-next-line no-await-in-loop -- see above
        await this.#handOne(id, consumers, clock, timeoutMs, maxAttempts);
      }
    }
  }

  /** Leases, hands over and settles entry `id`, if it is still due. */
  async #handOne(
    id: string,
    consumers: OutboxConsumers,
    clock: () => number,
    timeoutMs: number,
    maxAttempts: number
  ): Promise<void> {
    const leasedAt = clock();
    // The lease outlasts the hand-over, with room for the writes around it.
    const until = leasedAt + timeoutMs * 2;
    const leased = this.#db
      .update(outbox)
      .set({ nextAttemptAt: until })
      .where(
        and(
          eq(outbox.id, id),
          isNull(outbox.settledAt),
          lte(outbox.nextAttemptAt, leasedAt)
        )
      )
      .returning({
        kind: outbox.kind,
        intent: outbox.intent,
        attempts: outbox.attempts,
        createdAt: outbox.createdAt,
        pendingRefusal: outbox.undeliverable,
      })
      .get();
    if (leased === undefined) {
      return;
    }
    const held = and(
      eq(outbox.id, id),
      isNull(outbox.settledAt),
      eq(outbox.nextAttemptAt, until)
    );
    /** Settles the entry, nobody to hand it to, while this drain holds it. */
    const settleUndeliverable = (code: string): void => {
      this.#db
        .update(outbox)
        .set({ settledAt: clock(), intent: settledIntent, undeliverable: code })
        .where(held)
        .run();
    };
    // An entry a later release can't read is settled, not left to stop
    // every drain behind it: no retry would make it readable.
    const intent = intentOf(leased.intent);
    if (intent === undefined) {
      log.warn("outbox.unreadable", { id, kind: leased.kind });
      settleUndeliverable("outbox.unreadable");
      return;
    }
    const { attempts } = leased;
    // No consumer for its kind (a rollback, or a release rolling out) is
    // a failed attempt like any other: the entry waits for one to come
    // back. A missing consumer cannot settle a saved outcome.
    const consumer = consumerFor(consumers, leased.kind);
    const result =
      consumer === undefined
        ? { failed: new Error("Nothing takes this kind of entry") }
        : await handOver(
            consumer,
            {
              id,
              intent,
              createdAt: leased.createdAt,
              attempts,
              maxAttempts,
              pendingRefusal: leased.pendingRefusal ?? undefined,
              rememberRefusal: (code) => {
                const saved = this.#db
                  .update(outbox)
                  .set({ undeliverable: code })
                  .where(held)
                  .returning({ id: outbox.id })
                  .get();
                if (saved === undefined) {
                  throw new UnconfirmedDeliveryError("Outbox lease lost");
                }
              },
            },
            timeoutMs
          );
    const handedAt = clock();
    if ("settled" in result) {
      this.#db
        .update(outbox)
        .set({
          settledAt: handedAt,
          intent: settledIntent,
          undeliverable:
            result.settled === "delivered"
              ? null
              : result.settled.undeliverable,
        })
        .where(held)
        .run();
      return;
    }
    log.warn("outbox.delivery_failed", {
      id,
      kind: leased.kind,
      ...errorFields(result.failed),
    });
    const failed = attempts + 1;
    this.#db
      .update(outbox)
      .set(
        failed >= maxAttempts &&
          leased.pendingRefusal === null &&
          !(result.failed instanceof UnconfirmedDeliveryError)
          ? {
              attempts: failed,
              settledAt: handedAt,
              intent: settledIntent,
              undeliverable:
                consumer === undefined
                  ? "outbox.no_consumer"
                  : attemptsExhausted,
            }
          : {
              attempts: failed,
              nextAttemptAt: handedAt + backoffMs(failed),
              // Provisional until settledAt is set. A receipt clears it.
              undeliverable:
                result.failed instanceof UnconfirmedDeliveryError
                  ? (result.failed.pendingRefusal ?? leased.pendingRefusal)
                  : leased.pendingRefusal,
            }
      )
      .where(held)
      .run();
  }

  /** When the next entry owed is due, if any. */
  nextDue(): number | null {
    return (
      this.#db
        .select({ at: min(outbox.nextAttemptAt) })
        .from(outbox)
        .where(isNull(outbox.settledAt))
        .get()?.at ?? null
    );
  }
}

import { sha256Hex } from "@grasp-os/shared/encoding";
import type { StoreId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { committedSchema } from "@grasp-os/shared/stores";
import type { Committed, Held } from "@grasp-os/shared/stores";
import {
  submissionErrors,
  submissionRetentionDays,
  submissionTombstoneDays,
} from "@grasp-os/shared/submissions";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  min,
  sql,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { outbox, receipts } from "../db/data-store/schema.ts";
import { liveRuns } from "../workflows/live-runs.ts";

// The receipts a store's commits are made under
// (`sdk_mutation_receipts`): what each one answered, kept for its retries,
// then a tombstone for a while. host.ts's threat model says what they
// fence.

const dayMs = 24 * 60 * 60 * 1000;

/** Most receipts or tombstones one pass of a sweep takes at a time. */
const page = 100;

/** How long a receipt is kept from its commit. */
const retentionMs = submissionRetentionDays * dayMs;

/** How long a tombstone is kept, so a key reused late is refused as expired. */
const tombstoneMs = submissionTombstoneDays * dayMs;

/** How much later a receipt kept for its live run is looked at again. */
const liveRunRecheckMs = dayMs;

/** Whether a receipt's outbox owes no entry, which the sweep requires. */
const nothingOwed = sql`NOT EXISTS (SELECT 1 FROM ${outbox} WHERE ${outbox.receiptId} = ${receipts.receiptId} AND ${outbox.settledAt} IS NULL)`;

/** How long a sweep goes on taking pages, at most. */
const sweepBudgetMs = 20_000;

/** What a sweep depends on, which tests choose. */
export interface SweepOptions {
  /** How long it goes on taking pages; the next alarm continues. */
  budgetMs?: number;
  /** Which runs of those named are live. */
  live?: (runIds: readonly string[]) => Promise<Set<string>>;
}

/**
 * A committed receipt's outcome, which `commit` wrote from a `Committed`:
 * one kept by a release before in another form (pre-launch, no
 * compatibility) can't tell what the change did, as an expired one can't
 * (`submission.expired`), never read as though it hadn't been made.
 */
const outcomeOf = (stored: string): Committed => {
  const outcome = committedSchema.safeParse(JSON.parse(stored));
  if (!outcome.success) {
    throw submissionErrors.create("submission.expired");
  }
  return outcome.data;
};

/**
 * A receipt's ID: the hash of its store, its whole scope and its key, so
 * the same key under another store or scope is another receipt.
 */
export const receiptIdOf = async (
  storeId: StoreId,
  { scope, key }: Pick<Held, "scope" | "key">
): Promise<string> =>
  await sha256Hex(
    canonicalJson({ storeId, scope: { ...scope }, key: [...key] })
  );

/** A store's receipts. */
export class MutationReceipts {
  readonly #storage: DurableObjectStorage;
  readonly #env: Env;
  readonly #db: DrizzleSqliteDODatabase;

  constructor(
    storage: DurableObjectStorage,
    env: Env,
    db: DrizzleSqliteDODatabase
  ) {
    this.#storage = storage;
    this.#env = env;
    this.#db = db;
  }

  /**
   * Writes the receipt `receiptId` of the attempt that held `held`, with
   * the outcome of its commit, in the commit's transaction.
   */
  add(receiptId: string, held: Held, outcome: Committed, now: number): void {
    this.#db
      .insert(receipts)
      .values({
        receiptId,
        scope: canonicalJson({ ...held.scope }),
        principal: held.scope.principal,
        runId: held.runId,
        inputHash: held.inputHash,
        createdAt: now,
        retainUntil: now + retentionMs,
        outcome: JSON.stringify(outcome),
        commit: outcome.commit,
      })
      .run();
  }

  /**
   * What a mutation committed under `receiptId` with input `inputHash`
   * answered (call it inside a transaction for a commit): none when
   * nothing committed; `submission.expired` when its receipt expired, and
   * `submission.key_conflict` when it is another input's.
   */
  outcome(receiptId: string, inputHash: string): Committed | undefined {
    const receipt = this.#db
      .select()
      .from(receipts)
      .where(eq(receipts.receiptId, receiptId))
      .get();
    if (receipt === undefined) {
      return undefined;
    }
    if (receipt.expiredAt !== null) {
      throw submissionErrors.create("submission.expired");
    }
    if (receipt.inputHash !== inputHash) {
      throw submissionErrors.create("submission.key_conflict");
    }
    return receipt.outcome === null ? undefined : outcomeOf(receipt.outcome);
  }

  /**
   * Expires the receipts kept long enough by `now`, and deletes the
   * tombstones kept long enough. A receipt whose outbox still owes an
   * entry is not due; one whose run is live is looked at again a day
   * later; the others lose their outcome and settled entries and stay as
   * tombstones. Each page's transaction checks again that each receipt is
   * still due, so a commit landing while the runs were looked up
   * keeps its receipt. Goes on a page at a time until nothing is due or
   * its budget is spent; the next alarm continues. Run by the alarm.
   */
  async sweep(
    now: Date,
    {
      budgetMs = sweepBudgetMs,
      live: liveOf = async (runIds) => await liveRuns(this.#env, runIds),
    }: SweepOptions = {}
  ): Promise<void> {
    const started = Date.now();
    const spent = () => Date.now() - started >= budgetMs;
    const at = now.getTime();
    const stillDue = (ids: readonly string[]) =>
      and(
        inArray(receipts.receiptId, [...ids]),
        isNull(receipts.expiredAt),
        lte(receipts.retainUntil, at),
        nothingOwed
      );
    for (;;) {
      const due = this.#db
        .select({ receiptId: receipts.receiptId, runId: receipts.runId })
        .from(receipts)
        .where(
          and(
            isNull(receipts.expiredAt),
            lte(receipts.retainUntil, at),
            nothingOwed
          )
        )
        .orderBy(asc(receipts.retainUntil), asc(receipts.receiptId))
        .limit(page)
        .all();
      if (due.length === 0) {
        break;
      }
      // One page after the other: each reads what the last left.
      // oxlint-disable-next-line no-await-in-loop -- see above
      const live = await liveOf(
        due.flatMap(({ runId }) => (runId === null ? [] : [runId]))
      );
      const isKept = ({ runId }: { runId: string | null }) =>
        runId !== null && live.has(runId);
      const kept = due.filter(isKept).map(({ receiptId }) => receiptId);
      const expiring = due
        .filter((receipt) => !isKept(receipt))
        .map(({ receiptId }) => receiptId);
      this.#storage.transactionSync(() => {
        if (kept.length > 0) {
          this.#db
            .update(receipts)
            .set({ retainUntil: at + liveRunRecheckMs })
            .where(stillDue(kept))
            .run();
        }
        if (expiring.length === 0) {
          return;
        }
        const expired = this.#db
          .update(receipts)
          .set({
            expiredAt: at,
            outcome: null,
            commit: null,
          })
          .where(stillDue(expiring))
          .returning({ receiptId: receipts.receiptId })
          .all()
          .map(({ receiptId }) => receiptId);
        if (expired.length > 0) {
          this.#db
            .delete(outbox)
            .where(inArray(outbox.receiptId, expired))
            .run();
        }
      });
      if (spent()) {
        return;
      }
      if (due.length < page) {
        break;
      }
    }
    // Tombstones old enough, a page at a time.
    while (!spent()) {
      const gone = this.#storage.sql.exec(
        "DELETE FROM sdk_mutation_receipts WHERE rowid IN (SELECT rowid FROM sdk_mutation_receipts WHERE expired_at IS NOT NULL AND expired_at <= ? LIMIT ?)",
        at - tombstoneMs,
        page
      ).rowsWritten;
      if (gone < page) {
        return;
      }
    }
  }

  /**
   * When the sweep next has something to do, if anything: a receipt it may
   * expire (none whose outbox owes an entry, which it skips) or a
   * tombstone to delete.
   */
  nextDue(): number | null {
    const receipt = this.#db
      .select({ at: min(receipts.retainUntil) })
      .from(receipts)
      .where(and(isNull(receipts.expiredAt), nothingOwed))
      .get();
    const tombstone = this.#db
      .select({ at: min(receipts.expiredAt) })
      .from(receipts)
      .where(isNotNull(receipts.expiredAt))
      .get();
    const times = [
      receipt?.at,
      typeof tombstone?.at === "number" ? tombstone.at + tombstoneMs : null,
    ].filter((time) => typeof time === "number");
    return times.length === 0 ? null : Math.min(...times);
  }
}

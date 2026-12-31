import { log } from "@grasp-os/shared/log";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { catchUpDue, catchUpStep } from "./catch-up.ts";
import { vectorModelNameOf } from "./contract.ts";
import type { Embedders, WorkOverview } from "./contract.ts";
import { embeddingDue, embeddingStep } from "./embedding.ts";
import {
  confirmPending,
  eraseBatch,
  eraseWriterBatch,
  erasureDue,
} from "./erasure.ts";
import type { ErasureStore } from "./erasure.ts";
import { exportsDue, exportsStep } from "./exports.ts";
import { purgeVectorFiles, sweepDueAt, sweepFiles } from "./files.ts";
import { compactTails, repackDue, repackVectors } from "./vectors.ts";
import { reindexWords, wordsRebuilding } from "./word-index.ts";
import { queueDueAt, repackPerTick, workTick } from "./work.ts";
import type { WorkHost, WorkState } from "./work.ts";

// One tick of a store (store.ts `work` and `alarm`): its steps in their
// order, what each does when it fails, and when a tick next has something
// to do.

/** What the steps keep between ticks, in the instance's memory alone. */
export interface TickState {
  /** Each step's last failure, cleared by a later success. */
  readonly stepsFailed: WorkOverview["stepsFailed"];
  /** The time before which no sweep runs again. */
  sweepAfter: number;
}

export const newTickState = (): TickState => ({
  stepsFailed: {
    ledger: null,
    erase: null,
    sweep: null,
    repack: null,
    reindex: null,
    quotes: null,
    embedding: null,
  },
  sweepAfter: 0,
});

/** What the steps work with of their store. */
export interface TickParts {
  readonly ctx: Pick<DurableObjectState, "blockConcurrencyWhile" | "storage">;
  readonly db: DrizzleSqliteDODatabase;
  readonly erasures: ErasureStore;
  readonly work: WorkState;
  readonly state: TickState;
  /** Whether the store was erased whole, as it is now. */
  readonly erased: () => boolean;
}

/** How long sweeping waits after a sweep that timed out or failed. */
const sweepWaitMs = 15 * 60_000;

/**
 * The ledger entries of erasures recorded but not yet written, written
 * (erasure.ts `confirmPending`): an erasure whose write failed or timed
 * out. A failure is kept in the overview until a tick writes them all.
 */
const confirmTick = async (
  { erasures, state }: TickParts,
  at: Date
): Promise<void> => {
  try {
    await confirmPending(erasures);
    state.stepsFailed.ledger = null;
  } catch {
    // Nothing of the error is kept: it may name a key.
    state.stepsFailed.ledger = { at, reason: "failed" };
  }
};

/**
 * One batch of the versions erasures hid, each deleted with everything
 * it holds in a transaction of its own (erasure.ts `eraseBatch`), and one
 * of the memories writers' erasures hid (`eraseWriterBatch`), so a
 * failure or a stop leaves it hidden and whole. First in the tick but
 * the ledger, so the files it lets go are swept the same tick when due.
 * A version that fails goes behind the others and is tried again; the
 * overview shows the failure until a batch deletes all it takes. Never
 * parked: an erasure must finish.
 */
const eraseTick = ({ ctx: { storage }, state }: TickParts, at: Date): void => {
  let failed = false;
  try {
    ({ failed } = eraseBatch(storage));
  } catch {
    // Nothing of the error is kept: the batch stays to do.
    failed = true;
  }
  // Then a batch of the memories writers' and people's erasures hid, on its own, so a
  // failure of either never holds the other back (erasure.ts
  // `eraseWriterBatch`). What it fails to delete stays hidden from every
  // read (memories.ts `unerasedSql`) and is tried again next tick.
  let writers: string | null;
  try {
    writers = eraseWriterBatch(storage).failed;
  } catch (error) {
    writers = error instanceof Error ? error.name : "unknown";
  }
  if (writers !== null) {
    // Its name alone: an error's words may be the database's own.
    log.error("brain.writer_erasure_failed", { error: writers });
  }
  state.stepsFailed.erase =
    failed || writers !== null ? { at, reason: "failed" } : null;
};

/**
 * One batch of the sweep of files nothing points at (files.ts: at most
 * 100, one bulk delete in R2), while the store takes nothing else, so no
 * add notes a file the sweep is deleting. Until the pre-0039 cache is
 * gone it then purges one page of old vectors. Each batch waits up to
 * `sweepDeleteMs` (10 s), together under workerd's 30 s limit.
 * Nothing it throws reaches the tick: inside `blockConcurrencyWhile` a
 * throw would reset the store. A timeout or failure waits a quarter of
 * an hour before the next sweep.
 */
const sweepTick = async (
  { ctx, db, erasures: { bucket }, state }: TickParts,
  at: Date
): Promise<void> => {
  if (at.getTime() < state.sweepAfter) {
    return;
  }
  const outcome = await ctx.blockConcurrencyWhile(async () => {
    try {
      const files = await sweepFiles(db, bucket, at);
      if (files === "timed_out") {
        return files;
      }
      return (await purgeVectorFiles(ctx.storage, bucket)) ? "swept" : files;
    } catch (error) {
      return error instanceof DOMException && error.name === "TimeoutError"
        ? ("timed_out" as const)
        : ("failed" as const);
    }
  });
  // Only a sweep that reached R2 and had its answer clears the last
  // failure; one with nothing due tells nothing of R2.
  if (outcome === "idle") {
    return;
  }
  if (outcome === "swept") {
    state.stepsFailed.sweep = null;
    return;
  }
  state.stepsFailed.sweep = { at, reason: outcome };
  state.sweepAfter = at.getTime() + sweepWaitMs;
};

/** Repack one marked block, if any, in its own transaction. */
const repackOne = (storage: DurableObjectStorage) =>
  storage.transactionSync(() => repackVectors(storage.sql));

/** Whether another block or group waits after this slice. */
const repackSlice = (
  storage: DurableObjectStorage,
  model: string | null,
  limit: number
): boolean => {
  let remaining = limit;
  while (remaining > 0) {
    const result = repackOne(storage);
    if (result !== "none") {
      remaining -= 1;
    }
    if (result !== "more") {
      return compactTails(storage, model, remaining);
    }
  }
  return true;
};

/**
 * Repack marked blocks first, then use the rest of `repackPerTick` to
 * compact tails into partial blocks, one transaction per block or group.
 * A failure leaves that block or group as it was and ends this
 * tick's repacking without stopping the queue: the lowest
 * marked block is taken first, so one that keeps failing would
 * otherwise stop the queue every tick. It is tried again next tick, and
 * the overview shows when it last failed until one succeeds. So a block
 * that fails every time holds back the repacking of the blocks behind it
 * until it is fixed; the queue still runs, searches stay exact (removed
 * codes are skipped, only kept longer), and staff see it.
 */
const repackTick = async (
  { ctx: { storage }, state, work, erased }: TickParts,
  at: Date,
  model: Embedders["model"]
): Promise<void> => {
  try {
    const name = model === null ? null : vectorModelNameOf(model);
    const perSlice = 4;
    for (let left = repackPerTick; left > 0; left -= perSlice) {
      if (
        !repackSlice(storage, name, Math.min(left, perSlice)) ||
        left <= perSlice
      ) {
        break;
      }
      // Never hold a selection across a turn: an erasure can remove a
      // block or cancel a tail while a read gets its turn.
      // oxlint-disable-next-line no-await-in-loop -- yield between committed groups
      await scheduler.wait(0);
      if (erased() || work.restarting) {
        return;
      }
    }
    state.stepsFailed.repack = null;
  } catch {
    // Nothing of the error is kept: the block stays marked.
    state.stepsFailed.repack = { at, reason: "failed" };
  }
};

/**
 * One batch of the rebuild of the word indexes, while they are behind
 * the rules words are indexed by (word-index.ts `reindexWords`: at most
 * `reindexPerTick` chunks), in one transaction with the place it
 * reached, so a failure or a stop leaves every chunk whole and the next
 * tick goes on from there. A failure never reaches the queue: it is
 * tried again next tick, and the overview shows when it last failed
 * until a batch succeeds.
 */
const reindexTick = (
  { ctx: { storage }, state }: TickParts,
  at: Date
): void => {
  try {
    storage.transactionSync(() => {
      reindexWords(storage.sql);
    });
    state.stepsFailed.reindex = null;
  } catch {
    // Nothing of the error is kept: the batch stays to do.
    state.stepsFailed.reindex = { at, reason: "failed" };
  }
};

/**
 * The tick's step of the catch-up of quotes (catch-up.ts): a failure (a
 * file that can't be read) ends it, its source's turn spent, and the
 * next tick goes on with the next source.
 */
const catchUpTick = async (
  { erasures: { storage, bucket }, state }: TickParts,
  at: Date
): Promise<void> => {
  try {
    await catchUpStep(storage, bucket);
    state.stepsFailed.quotes = null;
  } catch {
    // Nothing of the error is kept: it may name a key.
    state.stepsFailed.quotes = { at, reason: "failed" };
  }
};

/**
 * The tick's step of embedding (embedding.ts): a failure ends it and
 * never reaches the queue; it is tried again next tick, and the overview
 * shows when it last failed until a later step runs through, as the
 * repack's and the reindex's.
 */
const embeddingTick = (
  { ctx: { storage }, state }: TickParts,
  at: Date,
  model: Embedders["model"]
): void => {
  try {
    embeddingStep(storage, model);
    state.stepsFailed.embedding = null;
  } catch {
    // Nothing of the error is kept.
    state.stepsFailed.embedding = { at, reason: "failed" };
  }
};

/**
 * The tick's step for exports (exports.ts `exportsStep`), in one
 * transaction: the stuck settled as failed, failed restores given up,
 * the stale retired, and a pass of the sweep of export files the store
 * has no record of started. A
 * failure changes nothing and never reaches the queue: it is due again
 * next tick (`nextWorkAt`), and meanwhile a stale export is served to
 * no one (`exportFile` asks itself).
 */
const exportsTick = (
  storage: DurableObjectStorage,
  builtInSkillPrefix: string | undefined
): void => {
  try {
    exportsStep(storage, builtInSkillPrefix);
  } catch {
    // One fixed event, nothing of the error: it may be the database's
    // own words.
    log.error("brain.exports_step_failed", {});
  }
};

/**
 * One tick at `at`, with what it works with of its `host`: each step in
 * its order, then the queue.
 */
export const tick = async (
  parts: TickParts,
  host: WorkHost,
  at: Date
): Promise<void> => {
  const { ctx, work, erased } = parts;
  const { model } = host.embedders;
  if (work.restarting) {
    // The store restarts in a moment: the next instance's tick works.
    return;
  }
  await confirmTick(parts, at);
  eraseTick(parts, at);
  await sweepTick(parts, at);
  await repackTick(parts, at, model);
  if (erased() || work.restarting) {
    return;
  }
  reindexTick(parts, at);
  await catchUpTick(parts, at);
  embeddingTick(parts, at, model);
  exportsTick(ctx.storage, host.builtInSkillPrefix);
  await workTick(ctx.storage, work, host, at);
};

/**
 * When a tick next has something to do, in milliseconds, or null when
 * nothing is left: the one rule of whether this store has work, made of
 * each step's own rule, beside the code that decides that step (`tick`,
 * in its order):
 *
 * - erasure.ts `erasureDue`: a ledger entry to write, hidden versions to
 *   delete;
 * - files.ts `sweepDueAt`: old vector files or a file nothing holds
 *   past its grace, and the sweep's own wait after a failure;
 * - vectors.ts `repackDue`: removed codes or tails to pack;
 * - word-index.ts `wordsRebuilding`: word indexes behind their rules;
 * - catch-up.ts `catchUpDue`: a source not judged against its current
 *   version, or memories above the mark of those judged;
 * - embedding.ts `embeddingDue`: a walk not over, or a replaced build
 *   still to remove;
 * - exports.ts `exportsDue`: an erasure recorded since the step last
 *   looked (exports it makes stale, and a sweep of export files the store
 *   has no record of), or an export or a restore whose item of the queue
 *   is parked for good or gone (writing an export, restoring one,
 *   deleting files and the sweep are items of the queue, which
 *   `queueDueAt` covers);
 * - work.ts `queueDueAt`: an item of the queue, due or coming back from
 *   parked, once the queue's pause is over.
 *
 * A step that keeps failing stays due, so the store keeps waking for it
 * while staff see the failure in the overview.
 */
export const nextWorkAt = (
  storage: DurableObjectStorage,
  { sweepAfter }: TickState,
  builtInSkillPrefix: string | undefined,
  now: number
): number | null => {
  const { sql } = storage;
  if (
    erasureDue(sql) ||
    repackDue(sql) ||
    wordsRebuilding(sql) ||
    catchUpDue(sql) ||
    embeddingDue(storage) ||
    exportsDue(sql, builtInSkillPrefix)
  ) {
    return now;
  }
  const sweep = sweepDueAt(storage);
  const due = [
    sweep === null ? null : Math.max(sweep, sweepAfter),
    queueDueAt(storage),
  ].filter((at) => at !== null);
  return due.length === 0 ? null : Math.min(...due);
};

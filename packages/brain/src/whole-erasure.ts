import type { BrainBucket } from "./bucket.ts";
import { fileGraceMs, stillDeleting } from "./contract.ts";
import type { ErasureReason } from "./contract.ts";
import {
  deleteStoreObjects,
  ledgerPrefix,
  recordStoreErased,
  storeErasedAt,
} from "./erasure.ts";
import { exportsPrefix } from "./exports.ts";
import { filesPrefix, oldVectorsPrefix } from "./files.ts";
import { restartStore } from "./work.ts";
import type { WorkState } from "./work.ts";

/** What erasing a person's own store whole works with of it. */
export interface WholeErasure {
  readonly ctx: Pick<DurableObjectState, "blockConcurrencyWhile">;
  readonly bucket: BrainBucket;
  readonly work: WorkState;
  /** The store's writes on their way (bucket.ts `countingWrites`). */
  readonly inFlight: ReadonlySet<Promise<unknown>>;
  /** Whether it was erased whole, as it is now. */
  readonly erased: () => boolean;
  /** Whether its schema was ever made. */
  readonly hasSchema: () => boolean;
  /** Deletes all it holds: it refuses every call from then on. */
  readonly forget: () => Promise<void>;
  /** Takes one more step of reading its ledger, while it isn't read through. */
  readonly ledgerStep: () => Promise<unknown>;
  /** Whether its ledger is read through, as it is now. */
  readonly ledgerThrough: () => boolean;
}

/** What erasing a person's own store answers when its record couldn't be written. */
const erasureUnrecorded =
  "The Brain could not record the erasure: erase it again";

/**
 * A person's own store erased whole (erasure.ts): the record of it
 * written first, then all the store holds deleted, while it takes
 * nothing else, so from then on it refuses every call, also after a
 * restore of its storage or when a late add wakes it. Then its files
 * and vectors, a bounded batch a call: until none is left it throws
 * `stillDeleting`, so the caller keeps its erasure pending and calls
 * again. Safe to repeat. Throws, deleting nothing, when the record
 * couldn't be written.
 */
export const eraseWhole = async (
  store: WholeErasure,
  reason: ErasureReason
): Promise<void> => {
  const { bucket, inFlight } = store;
  // Whether the store was never written when this call erased it: no
  // schema, and no record of an earlier erasure (which deleted the schema
  // with all else, and may have left a write on its way). An add makes
  // the schema before it writes a file, so then nothing of it can land.
  let neverWritten = false;
  if (!store.erased()) {
    const recorded = await store.ctx.blockConcurrencyWhile(async () => {
      if (store.erased()) {
        return true;
      }
      try {
        const before = await storeErasedAt(bucket);
        neverWritten = before === null && !store.hasSchema();
        await recordStoreErased(bucket, reason, Date.now());
      } catch {
        // Nothing of the error is kept: nothing is deleted.
        return false;
      }
      await store.forget();
      return true;
    });
    if (!recorded) {
      throw new Error(erasureUnrecorded);
    }
  }
  // Whether it was erased is read again where it couldn't be as the
  // store started: until it can, the erasure is never done.
  await store.ledgerStep();
  // The one rule. Done only when no write of this instance is on its way
  // (bucket.ts `countingWrites`: every put, from the moment it is sent
  // until R2 answers, whoever sent it and whether or not it still waits;
  // after store.ts `#forget` none is sent but the record's), the grace
  // (contract.ts `fileGraceMs`) has passed since the
  // record's moment, and the listing is empty, read in that order, so
  // what lands after the listing is deleted by a later call: the caller
  // calls again until one is done.
  //
  // The assumption, for writes of an instance that has ended (restarted,
  // evicted, crashed), which this store can't count: they land within
  // the grace (`fileGraceMs`, 15 minutes) of a moment after it
  // ended. What the platform says bounds them: pending I/O keeps an
  // object alive up to 15 minutes, in-flight requests may finish (up to
  // 30 s on a runtime update), and an abort ends the instance's own
  // code. Nothing the platform says bounds when R2 commits a put it had
  // already taken: that it does so well inside the grace is assumed, as
  // the grace already is for an add's file (files.ts). The record's
  // moment is such a moment for every instance that ended before it was
  // written; a put of this instance that never answers moves it (below)
  // and ends this instance after, so it is one for that put too. It
  // lives in the bucket, with the record, under the store's prefix:
  // store.ts `#forget` deletes the object's storage, never it, and a
  // restart or an eviction leaves it as it is.
  let done = false;
  try {
    const at = await storeErasedAt(bucket);
    const settled = at !== null && Date.now() - at >= fileGraceMs;
    if (settled && inFlight.size > 0) {
      // A write still on its way a grace after the record: one that may
      // never answer. The grace starts again from now, durably, then the
      // store restarts, which ends it: a later instance, however often
      // evicted, is done a grace on with nothing on its way and nothing
      // listed. Two graces at most, never for ever. Moved first: a
      // restart without it could be done before the write lands.
      await recordStoreErased(bucket, reason, Date.now());
      restartStore(store.work);
      throw new Error(stillDeleting);
    }
    const quiet = inFlight.size === 0;
    const emptied = await deleteStoreObjects(bucket, [
      filesPrefix,
      // Remove with purgeVectorFiles once all pre-0039 caches are empty.
      oldVectorsPrefix,
      ledgerPrefix,
      exportsPrefix,
    ]);
    done =
      quiet && (settled || neverWritten) && store.ledgerThrough() && emptied;
  } catch {
    // Nothing of the error is kept: it may name a key.
  }
  if (!done) {
    throw new Error(stillDeleting);
  }
};

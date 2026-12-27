import { and, eq, isNotNull, lt, sql } from "drizzle-orm";

import { brainSyncItems, brainSyncSources } from "../../db/core/schema.ts";
import { workspace } from "../../platform/durable-objects.ts";
import { personalWorkspaceId } from "../../platform/personal-workspace.ts";
import { eraseSource, sourceKeyOf } from "../index.ts";
import type { SourceReaders } from "../index.ts";
import {
  counted,
  countedIn,
  heldAfter,
  itemWhere,
  stillHere,
} from "./applying.ts";
import type { Applying } from "./applying.ts";
import { erasedPerPage, spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import { keyOf, sourceRefOf } from "./keys.ts";
import { ownerOf } from "./placement.ts";
import { sourceRowOf } from "./rows.ts";
import type { Item, Source, Store } from "./rows.ts";

// Synced items leaving the Brain, or one store for the other.

/** The readers `source`'s person's own store adds with, or the shared store's. */
const readersIn = (source: Source, store: Store): SourceReaders =>
  store === "own"
    ? { kind: "owner", personId: ownerOf(source) }
    : { kind: "none" };

const forgetHomeSource = async (
  env: Env,
  budget: Budget,
  source: Source,
  key: string
): Promise<void> => {
  if (source.personId !== null) {
    spend(budget, 1);
    const person = source.personId;
    await workspace(env, personalWorkspaceId(person)).eraseHomeSources(person, {
      source: sourceKeyOf(sourceRefOf(key)),
    });
  }
};

// The leaving key is the durable obligation for both stores. Never clear
// it between calls. A crash or lost reply replays the same generation,
// which the Brain has closed for good and Home can safely forget again.
export const eraseSyncItem = async (
  env: Env,
  budget: Budget,
  source: Source,
  key: string,
  store: Store
): Promise<void> => {
  const ref = sourceRefOf(key);
  spend(budget, store === "own" ? 2 : 1);
  await eraseSource(env, {
    source: ref,
    readers: readersIn(source, store),
    reason: "deleted",
  });
  if (store === "own") {
    await forgetHomeSource(env, budget, source, key);
  }
};

/**
 * Erases the key `row` is leaving (`leaving`, in `leavingStore`), then
 * forgets that it was: the second half of `leave`, finished on a later
 * read when a stopped run left it (`finishOwedLeaves`). Safe to repeat:
 * erasing an erased key changes nothing.
 */
export const finishLeaving = async (
  applying: Applying,
  row: Item
): Promise<Item> => {
  const { env, write, budget } = applying;
  if (row.leaving === null || row.leavingStore === null) {
    return row;
  }
  await eraseSyncItem(
    env,
    budget,
    applying.source,
    row.leaving,
    row.leavingStore
  );
  spend(budget, 1);
  heldAfter(
    await write
      .update(
        brainSyncItems,
        { leaving: null, leavingStore: null },
        sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.leaving} = ${row.leaving}`
      )
      .returning({ key: brainSyncItems.key })
  );
  return { ...row, leaving: null, leavingStore: null };
};

/**
 * Takes `row`'s item out of the Brain. First, in one batch with the
 * page's removal counted, the row moves to its next key, in no store,
 * naming the key it leaves; only then is that key erased
 * (`finishLeaving`). So a run stopped between the two (its budget, a
 * failed write, a lost lease, a killed isolate) leaves a row that says
 * what is still owed, never one that claims a key the Brain erased, and
 * the next read of the source erases it before anything else. Only while
 * the row is still here (`stillHere`): `undefined`, with nothing erased
 * or counted, for an item another place has taken since it was read.
 */
export const leave = async (
  applying: Applying,
  row: Item
): Promise<Item | undefined> => {
  const { db, write, budget, source } = applying;
  if (row.store === null) {
    return await finishLeaving(applying, row);
  }
  const generation = row.generation + 1;
  const key = await keyOf(row.connectionId, row.feed, row.itemId, generation);
  const left = {
    store: null,
    generation,
    key,
    change: null,
    version: null,
    marker: null,
    leaving: row.key,
    leavingStore: row.store,
  };
  spend(budget, 1);
  // Owed first, which a leave that took nothing leaves harmlessly set;
  // counted only if the row left, by the state the leave wrote.
  const [owed, gone, counter] = await db.batch([
    write
      .update(
        brainSyncSources,
        { leavesOwed: true },
        sourceRowOf(source, source.place)
      )
      .returning({ place: brainSyncSources.place }),
    write
      .update(brainSyncItems, left, stillHere(applying, row))
      .returning({ key: brainSyncItems.key }),
    counted(
      applying,
      "removed",
      sql`EXISTS (SELECT 1 FROM ${brainSyncItems} WHERE ${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${generation} AND ${brainSyncItems.leaving} = ${row.key} AND ${brainSyncItems.place} = ${source.place})`
    ),
  ]);
  heldAfter(owed);
  if (gone.length === 0) {
    return undefined;
  }
  countedIn(applying, "removed", counter);
  return await finishLeaving(applying, { ...row, ...left });
};

/**
 * Finishes every erase a stopped run left owed on the source
 * (`finishLeaving`), before anything of the page is applied: only when
 * the source says one may be (`leavesOwed`), so a page with nothing to
 * do reads nothing for it.
 */
export const finishOwedLeaves = async (applying: Applying): Promise<void> => {
  const { db, budget, source } = applying;
  if (!source.leavesOwed) {
    return;
  }
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const owed = await db
      .select()
      .from(brainSyncItems)
      .where(
        and(
          eq(brainSyncItems.connectionId, source.connectionId),
          eq(brainSyncItems.feed, source.feed),
          eq(brainSyncItems.place, source.place),
          isNotNull(brainSyncItems.leaving)
        )
      )
      .limit(erasedPerPage);
    if (owed.length === 0) {
      return;
    }
    for (const row of owed) {
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      await finishLeaving(applying, row);
    }
  }
};

/**
 * Moves `row` to its next key without erasing anything: for a key the
 * Brain refused as erased already (a restore of the Brain, or an erase
 * whose record a stopped run lost), so the item is added again under a
 * key never erased instead of waiting for good.
 */
export const nextKey = async (applying: Applying, row: Item): Promise<Item> => {
  // Sync itself may have rolled back before a completed erase. Reconcile
  // the refused key before moving its durable row to a new generation.
  if (row.store === "own") {
    await forgetHomeSource(
      applying.env,
      applying.budget,
      applying.source,
      row.key
    );
  }
  const generation = row.generation + 1;
  const key = await keyOf(row.connectionId, row.feed, row.itemId, generation);
  const moved = {
    store: null,
    generation,
    key,
    change: null,
    version: null,
    marker: null,
  };
  spend(applying.budget, 1);
  heldAfter(
    await applying.write
      .update(
        brainSyncItems,
        moved,
        sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${row.generation}`
      )
      .returning({ key: brainSyncItems.key })
  );
  return { ...row, ...moved };
};

/**
 * Erases every item of the listing that just ended (`source.listing`)
 * that it didn't name: a relist names no "gone" for what went away while
 * the cursor was lost. A page of rows at a time, until none is left, in
 * no order: ordered by item, SQLite reads the feed's every place in that
 * order instead of this one's rows (`brain_sync_items_place_idx`).
 */
export const sweep = async (applying: Applying): Promise<void> => {
  const { db, budget, source } = applying;
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const left = await db
      .select()
      .from(brainSyncItems)
      .where(
        and(
          eq(brainSyncItems.connectionId, source.connectionId),
          eq(brainSyncItems.feed, source.feed),
          eq(brainSyncItems.place, source.place),
          isNotNull(brainSyncItems.store),
          lt(brainSyncItems.listing, source.listing)
        )
      )
      .limit(erasedPerPage);
    if (left.length === 0) {
      return;
    }
    for (const row of left) {
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      await leave(applying, row);
    }
  }
};

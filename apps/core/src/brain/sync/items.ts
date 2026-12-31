import type { SyncItem } from "@grasp-os/shared/sync";
import { and, eq, sql } from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";

import { brainSyncItems } from "../../db/core/schema.ts";
import { inList } from "../../db/d1.ts";
import { changeSourceReaders } from "../index.ts";
import { add, readItemText } from "./adding.ts";
import {
  changeOf,
  changedOf,
  counted,
  countedIn,
  itemWhere,
  markerOf,
  readerCalls,
} from "./applying.ts";
import type { Applicable, Applying } from "./applying.ts";
import { SyncStoppedError, spend } from "./budget.ts";
import { sourceRefOf } from "./keys.ts";
import { leave } from "./leaving.ts";
import { planOf } from "./placement.ts";
import type { Plan } from "./placement.ts";
import type { Item } from "./rows.ts";

// A page's items applied: what goes away and who may read less first, then
// what is added.

/**
 * A page names only changes. An attachment not named goes with a
 * deleted message and otherwise stays with the message.
 */
const unnamedParts = (
  applying: Applying,
  page: Applicable,
  rows: ReadonlyMap<string, Item>
): { out: Item[]; kept: Item[] } => {
  const named = new Map(page.items.map((item) => [item.id, item]));
  const out: Item[] = [];
  const kept: Item[] = [];
  for (const row of rows.values()) {
    const parent = row.partOf === null ? undefined : named.get(row.partOf);
    if (parent === undefined || row.store === null || named.has(row.itemId)) {
      continue;
    }
    if (!parent.gone) {
      kept.push(row);
    } else if (row.place === applying.source.place) {
      // Only in the place it is in: a gone elsewhere says nothing of it.
      out.push(row);
    }
  }
  return { out, kept };
};

/**
 * Gives `row`'s item in the shared store the readers `plan` names: a new
 * version with its current text (`changeSourceReaders`), so a narrowing
 * holds for everything the Brain answers before anything of the page is
 * added. Readers its current version has already write nothing, and the
 * row doesn't change: so core keeps no reader list of its own.
 *
 * At the version the row holds, every reader the plan names: how
 * memories are drawn goes along, as an add's, so a reader added at the
 * same version finds what was drawn from it as well as its text (a
 * narrowing draws nothing). At another version or without one (only an
 * ID was reported), the text isn't verified: only those the Brain's current
 * version has already keep it (`narrowOnly`), so one removed loses it
 * now, and one added reads nothing of it until the add of the new text,
 * which gives them that alone.
 */
export const changeReaders = async (
  applying: Applying,
  row: Item,
  item: Extract<SyncItem, { gone: false }> | null,
  plan: Extract<Plan, { store: "shared" }>
): Promise<Item> => {
  const { env, db, write, budget, readAt } = applying;
  const same = item !== null && row.marker === (await markerOf(item));
  const change = await changeOf([
    same ? "readers" : "narrowed",
    plan.readersKey,
    readAt.getTime(),
    row.itemId,
  ]);
  // The Brain's change, the readers resolved, and at the same version the
  // organization's time zone, which the drawing reads.
  spend(budget, 1 + readerCalls(plan.readers) + (same ? 1 : 0));
  const made = await changeSourceReaders(env, {
    source: sourceRefOf(row.key),
    change,
    readers: plan.readers,
    ...(same
      ? {
          said: {
            by: { kind: "outside" },
            at: changedOf(item, readAt),
            priority: applying.priority,
          },
        }
      : { narrowOnly: true }),
    readAt,
  });
  // The Brain holds a version read later than this run read the page,
  // and wrote nothing: another run took the source since. The page is
  // read again, by a later run.
  if (made?.newer === true) {
    throw new SyncStoppedError("lost");
  }
  // Not held yet, or an add of it under way (`change` null, its record
  // lost with a stopped run): the page's add records and counts it.
  if (made === null || row.change === null || made.version === row.version) {
    return row;
  }
  spend(budget, 1);
  const [, counter] = await db.batch([
    write.update(
      brainSyncItems,
      { version: made.version },
      sql`${itemWhere(applying, row.itemId)} AND ${brainSyncItems.generation} = ${row.generation}`
    ),
    counted(applying, "changed"),
  ]);
  countedIn(applying, "changed", counter);
  return { ...row, version: made.version };
};

/**
 * The rows of the page's items and of their parts (`unnamedParts`), by
 * the provider's ID.
 */
export const rowsOf = async (
  applying: Applying,
  ids: readonly string[]
): Promise<Map<string, Item>> => {
  const { db, budget, source } = applying;
  if (ids.length === 0) {
    return new Map();
  }
  const rowsWhere = (column: SQLWrapper) =>
    db
      .select()
      .from(brainSyncItems)
      .where(
        and(
          eq(brainSyncItems.connectionId, source.connectionId),
          eq(brainSyncItems.feed, source.feed),
          inList(column, ids)
        )
      );
  spend(budget, 1);
  // Two halves, not one OR: each half by its own index, never a scan of
  // the connection's every row.
  const rows = await rowsWhere(brainSyncItems.itemId).unionAll(
    rowsWhere(brainSyncItems.partOf)
  );
  return new Map(rows.map((row) => [row.itemId, row]));
};

/**
 * Brings back, here, each item the page names that the Brain holds
 * (`kept`, its unchanged parts included): in
 * this place, the one a later gone counts in (`applyRemovals`). Whether
 * or not anything of it is written after, so an item that comes back as
 * it was is never erased by a gone from the place it left. One statement
 * for the page, only when one of them is elsewhere.
 */
const bringBack = async (
  applying: Applying,
  page: Applicable,
  rows: Map<string, Item>,
  kept: readonly Item[]
): Promise<void> => {
  const { write, budget, source } = applying;
  const back = [
    ...page.items.flatMap((item) => {
      const row = item.gone ? undefined : rows.get(item.id);
      return row === undefined ? [] : [row];
    }),
    ...kept,
  ].filter((row) => row.store !== null && row.place !== source.place);
  if (back.length === 0) {
    return;
  }
  const here = { place: source.place, listing: source.listing };
  spend(budget, 1);
  // The plus keeps SQLite to the items named: by the index on `store` it
  // would read every item the sync holds.
  await write.update(
    brainSyncItems,
    here,
    sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${inList(
      brainSyncItems.itemId,
      back.map(({ itemId }) => itemId)
    )} AND +${brainSyncItems.store} IS NOT NULL`
  );
  for (const row of back) {
    rows.set(row.itemId, { ...row, ...here });
  }
};

/**
 * A page's first half: what went away and every change of readers of the
 * shared store (an item that leaves it for its owner's own store erased
 * there), then the parts that go with their item (`unnamedParts`).
 * Nothing of the page is added before all of it.
 */
export const applyRemovals = async (
  applying: Applying,
  page: Applicable,
  rows: Map<string, Item>,
  parts: { out: readonly Item[] }
): Promise<void> => {
  const { source } = applying;
  for (const item of page.items) {
    const row = rows.get(item.id);
    if (row?.store === null || row === undefined) {
      continue;
    }
    if (item.gone) {
      // Gone from here, but named in another place since (`bringBack`):
      // moved there, so this gone says nothing of it.
      if (row.place !== source.place) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      const after = await leave(applying, row);
      if (after !== undefined) {
        rows.set(item.id, after);
      }
      continue;
    }
    if (row.store !== "shared") {
      continue;
    }
    const plan = planOf(source, applying.routes, item);
    if (plan.store === "shared" && page.narrowed?.has(item.id) === true) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    const changed = await (plan.store === "own"
      ? leave(applying, row)
      : changeReaders(applying, row, item, plan));
    if (changed === undefined) {
      // Taken by another place since the page was read: read it again.
      throw new SyncStoppedError("lost");
    }
    rows.set(item.id, changed);
  }
  for (const part of parts.out) {
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    await leave(applying, part);
  }
};

/**
 * A page's second half: each item there added as it now is; one with
 * nothing the Brain takes counted as skipped, kept when passed over at
 * the version held, else taken out.
 */
const applyAdds = async (
  applying: Applying,
  page: Applicable,
  rows: ReadonlyMap<string, Item>
): Promise<void> => {
  const { source } = applying;
  for (const item of page.items) {
    // Read at another version: its text isn't the one the page's readers
    // were given, and what the Brain holds stays, its readers no wider
    // than the page's (`applyRemovals`), until the page that names the
    // version read brings it.
    if (item.gone || page.withheld?.has(item.id) === true) {
      continue;
    }
    const row = rows.get(item.id);
    const plan = planOf(source, applying.routes, item);
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    const text = await readItemText(applying, plan, item);
    if (text === undefined) {
      if (row?.store === null || row === undefined) {
        // Counted by the read that commits the page, which meets every
        // item of it: never twice.
        applying.skipped += 1;
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      if (row.marker === (await markerOf(item))) {
        // Passed over at the version the Brain holds (its content late,
        // or not read this time): kept as it is.
        continue;
      }
      // Changed to something the Brain can't take: out.
      // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
      await leave(applying, row);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- in order, within the budget
    await add(applying, row, item, plan, text);
  }
};

/** Mark only existing items in this place. This grants no new access. */
export const stampListing = async (
  { source, budget, write }: Applying,
  ids: string[]
): Promise<void> => {
  if (source.listingOpen && ids.length > 0) {
    // Named while a listing is under way, by it or by a change since,
    // whatever else the page does with them, their parts with them
    // (`unnamedParts`): there, so not swept. What is in another place is
    // brought here, listing and all, or left alone (`bringBack`).
    spend(budget, 1);
    await write.update(
      brainSyncItems,
      { listing: source.listing },
      sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${brainSyncItems.place} = ${source.place} AND ${inList(brainSyncItems.itemId, ids)}`
    );
  }
};

/** Apply all removals and reader changes in this batch before its additions. */
export const apply = async (
  applying: Applying,
  page: Applicable
): Promise<void> => {
  const rows = await rowsOf(
    applying,
    page.items.map(({ id }) => id)
  );
  const parts = unnamedParts(applying, page, rows);
  await stampListing(applying, [...rows.keys()]);
  await bringBack(applying, page, rows, parts.kept);
  await applyRemovals(applying, page, rows, parts);
  await applyAdds(applying, page, rows);
};

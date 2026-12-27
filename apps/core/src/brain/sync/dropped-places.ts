import { errorName, log } from "@grasp-os/shared/log";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { erasureBegan } from "../../auth/membership-sql.ts";
import {
  brainSyncItems,
  brainSyncPicks,
  brainSyncSequences,
  brainSyncSources,
  connectionBrainErasures,
} from "../../db/core/schema.ts";
import { inList } from "../../db/d1.ts";
import { insertWhere } from "../../db/insert-where.ts";
import { isBrainRestoring } from "../index.ts";
import { erasedPerPage, leaseMs, spend, stoppedFor } from "./budget.ts";
import type { Budget, FailedErasures } from "./budget.ts";
import { eraseSyncItem } from "./leaving.ts";
import {
  disconnectedSql,
  itemsOfPlace,
  placeKeyOf,
  sourceRowOf,
  writesOf,
} from "./rows.ts";
import type { Database, Reads, Source, Writes } from "./rows.ts";

// Places the Brain keeps no more of a connection still there: hidden at
// once, then erased by the clock.

/**
 * Hides at once every place of the shared connection `connectionId`'s
 * sync `feed` that `picks` no longer names, once connect saved the
 * admin's picks (brain/sync-picks.ts), before their save answers (GRA-1719), or
 * of a person's own connection's sync of `listed` places that connect's
 * last whole listing of them no longer names (`syncAtConnect`), in
 * one batch: from the next read on nobody is in an
 * un-picked place's group (brain/readers.ts `withConnections`), and nothing
 * more is kept of it (a page's fence holds only while its place is not
 * dropped: `writesOf`); its copies are erased by the clock
 * (`completeDroppedPlaces`). Only for picks newer than the
 * last whose hide ran (`version`, connect's): an older save's hide that
 * lands late, after a newer one's, drops nothing the newer one picks.
 * Kept as `personId`'s (null for an admin's picks), and only while no
 * disconnect closed the connection and that person's erasure hasn't
 * begun, checked in the statement that writes them: one that overtook
 * connect's answer keeps nothing of it.
 */
export const hideUnpickedPlaces = async (
  env: Pick<Env, "DB">,
  {
    connectionId,
    feed,
    picks,
    version,
    personId,
  }: {
    connectionId: string;
    feed: string;
    picks: readonly string[];
    version: number;
    personId: string | null;
  }
): Promise<void> => {
  const db = drizzle(env.DB);
  const kept = JSON.stringify(picks);
  const newest = sql`EXISTS (SELECT 1 FROM ${brainSyncPicks} WHERE ${brainSyncPicks.connectionId} = ${connectionId} AND ${brainSyncPicks.feed} = ${feed} AND ${brainSyncPicks.version} = ${version} AND ${brainSyncPicks.places} = ${kept})`;
  await db.batch([
    // The picks, unless a newer save's are here already.
    insertWhere(
      db,
      brainSyncPicks,
      { connectionId, feed, version, places: kept, personId },
      sql`NOT ${disconnectedSql(connectionId)} AND ${personId === null ? sql`1 = 1` : sql`NOT ${erasureBegan(personId)}`}`
    ).onConflictDoUpdate({
      target: [brainSyncPicks.connectionId, brainSyncPicks.feed],
      set: { version, places: kept },
      setWhere: sql`${brainSyncPicks.version} < ${version}`,
    }),
    // A declared sync's places they no longer name, only for the newest
    // picks: no page applies to them from now on (`takeBrainSource`).
    db
      .update(brainSyncSources)
      .set({ dropped: true, leaseId: null, leaseUntil: null })
      .where(
        sql`${brainSyncSources.connectionId} = ${connectionId} AND ${brainSyncSources.feed} = ${feed} AND ${brainSyncSources.dropped} = 0
          AND ${brainSyncSources.place} NOT IN (SELECT value FROM json_each(${kept})) AND ${newest}`
      ),
  ]);
};

/**
 * Drops every place of each shared connection whose records an admin's
 * "Erase what the Brain kept" is erasing (connections/captures/shared-reads.ts,
 * GRA-2066), as an un-pick of all of them does: the clock then erases
 * what they copied (`completeDroppedPlaces`), each copy counted in that
 * erasure, which ends only once none is left
 * (connections/captures/shared-reads.ts `ended`). The places stay picked, so
 * once an admin chooses an audience again, connect lists them again from the
 * start.
 */
export const dropErasedPlaces = async (
  db: Database,
  budget: Budget
): Promise<void> => {
  spend(budget, 1);
  await db
    .update(brainSyncSources)
    .set({ dropped: true, leaseId: null, leaseUntil: null })
    .where(
      sql`${brainSyncSources.personId} IS NULL AND ${brainSyncSources.dropped} = 0
        AND EXISTS (SELECT 1 FROM ${connectionBrainErasures} WHERE ${connectionBrainErasures.connectionId} = ${brainSyncSources.connectionId} AND ${connectionBrainErasures.erasing} = 1)`
    );
};

/**
 * Takes the erase of `source`, a place no longer listed, for this run:
 * its row's lease, the token every statement of the erase is fenced by
 * (`writesOf`), unless another run holds it.
 */
const takeDroppedPlace = async (
  db: Database,
  budget: Budget,
  source: Source,
  leaseId: string
): Promise<Writes | undefined> => {
  const now = Date.now();
  spend(budget, 1);
  const [taken] = await db
    .update(brainSyncSources)
    .set({ leaseId, leaseUntil: new Date(now + leaseMs) })
    .where(
      sql`${sourceRowOf(source, source.place)} AND ${brainSyncSources.dropped} = 1 AND (${brainSyncSources.leaseUntil} IS NULL OR ${brainSyncSources.leaseUntil} <= ${now})`
    )
    .returning({ place: brainSyncSources.place });
  return taken === undefined
    ? undefined
    : writesOf({
        db,
        token: leaseId,
        connectionId: source.connectionId,
        feed: source.feed,
        place: source.place,
        dropped: true,
      });
};

/**
 * `completeDroppedPlaces` for one dropped source, which this run took
 * (`write`): each page of its rows, in no order, as in `sweep`, begins
 * with its lease renewed, so an erase whose place was listed again, or
 * which another run took over, stops there, and every statement after is
 * fenced by the same token.
 */
const eraseDroppedPlace = async (
  env: Env,
  db: Reads,
  write: Writes,
  budget: Budget,
  source: Source
): Promise<void> => {
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const [still] = await write
      .update(
        brainSyncSources,
        { leaseUntil: new Date(Date.now() + leaseMs) },
        sourceRowOf(source, source.place)
      )
      .returning({ place: brainSyncSources.place });
    if (still === undefined) {
      return;
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const rows = await db
      .select()
      .from(brainSyncItems)
      .where(itemsOfPlace(source))
      .limit(erasedPerPage);
    if (rows.length === 0) {
      break;
    }
    const ids = rows.map(({ itemId }) => itemId);
    // What a stopped run owed first: a key a row is leaving is no one's.
    for (const row of rows) {
      if (row.leaving !== null && row.leavingStore !== null) {
        // oxlint-disable-next-line no-await-in-loop -- within the budget
        await eraseSyncItem(env, budget, source, row.leaving, row.leavingStore);
      }
    }
    // Then each key a row holds, taken from it (leaving, a generation on,
    // so a claim from an earlier read misses it) in a statement that
    // checks it is still in this place: one another place brought over
    // since the read keeps its key (`stillHere`).
    //
    // Each copy taken from a shared connection whose records an admin's
    // erase is erasing (`dropErasedPlaces`) is one of the records that
    // erase reports, counted with the taking, so a run that stops before
    // the page's end still counts it. One of a place un-picked just before
    // is too: it was kept, and is erased while the erase is under way.
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const [taken] = await db.batch([
      write
        .update(
          brainSyncItems,
          {
            leaving: sql`${brainSyncItems.key}`,
            leavingStore: sql`${brainSyncItems.store}`,
            store: null,
            generation: sql`${brainSyncItems.generation} + 1`,
          },
          sql`${itemsOfPlace(source)} AND ${inList(brainSyncItems.itemId, ids)} AND ${brainSyncItems.store} IS NOT NULL`
        )
        .returning(),
      write.update(
        connectionBrainErasures,
        { erased: sql`${connectionBrainErasures.erased} + changes()` },
        sql`${connectionBrainErasures.connectionId} = ${source.connectionId} AND ${connectionBrainErasures.erasing} = 1 AND ${source.personId === null ? sql`1 = 1` : sql`1 = 0`}`
      ),
    ]);
    for (const row of taken) {
      if (row.leaving !== null && row.leavingStore !== null) {
        // oxlint-disable-next-line no-await-in-loop -- within the budget
        await eraseSyncItem(env, budget, source, row.leaving, row.leavingStore);
      }
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    await write.delete(
      brainSyncItems,
      sql`${itemsOfPlace(source)} AND ${inList(brainSyncItems.itemId, ids)} AND ${brainSyncItems.store} IS NULL`
    );
  }
  // The sequence and the source itself, still under the same
  // token: listed again meanwhile, it stays.
  spend(budget, 1);
  await db.batch([
    write.delete(
      brainSyncSequences,
      sql`${brainSyncSequences.connectionId} = ${source.connectionId} AND ${brainSyncSequences.feed} = ${source.feed} AND ${brainSyncSequences.place} = ${source.place}`
    ),
    write.delete(brainSyncSources, sourceRowOf(source, source.place)),
  ]);
};

/**
 * Erases what each dropped source added (its place no longer listed: a folder
 * deleted), as a disconnect does for a connection, each taken by this run
 * first (`takeDroppedPlace`): each key it holds or was leaving erased in its
 * store, a page of rows at a time, the rows forgotten, then, once none is
 * left, its sequence and the source itself. A declared sync's place only once
 * connect reads it no more (`erasable`, `syncAtConnect`). One that fails is
 * given up, logged, counted in `owed` and tried again at the next run.
 */
export const completeDroppedPlaces = async (
  env: Env,
  db: Database,
  budget: Budget,
  leaseId: string,
  erasable: ReadonlySet<string>,
  owed: FailedErasures
): Promise<void> => {
  spend(budget, 1);
  const dropped = await db
    .select()
    .from(brainSyncSources)
    .where(eq(brainSyncSources.dropped, true));
  for (const source of dropped) {
    if (!erasable.has(placeKeyOf(source))) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    const write = await takeDroppedPlace(db, budget, source, leaseId);
    if (write === undefined) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await eraseDroppedPlace(env, db, write, budget, source);
    } catch (error) {
      // Given up, never left held until its lease runs out.
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await write.update(
        brainSyncSources,
        { leaseId: null, leaseUntil: null },
        sourceRowOf(source, source.place)
      );
      if (stoppedFor(error, "budget")) {
        throw error;
      }
      owed.failed += isBrainRestoring(error) ? 0 : 1;
      log.warn("brain.sync.place_erasure_owed", {
        connectionId: source.connectionId,
        errorName: errorName(error),
      });
    }
  }
};

import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type {
  SQLiteTable,
  SQLiteUpdateSetSource,
} from "drizzle-orm/sqlite-core";

import {
  brainSyncDisconnects,
  brainSyncItems,
  brainSyncSources,
  connectionAudiences,
  connectionBrainErasures,
} from "../../db/core/schema.ts";
import { insertWhere } from "../../db/insert-where.ts";
import type { InsertedRow } from "../../db/insert-where.ts";

// Core's rows of Brain sync: the writes fenced by the work a run took, and
// the conditions on them that more than one job reads.

/** Core's database, as `drizzle` makes it. */
export type Database = DrizzleD1Database & { $client: D1Database };

/** Core's database for reading, and for batches of fenced statements (`writesOf`): it writes nothing itself. */
export type Reads = Pick<Database, "select" | "batch">;

/**
 * Work a writer took, and the token it took it with: the lease
 * (`lease_id`) on the row of a source, for a page of it (`dropped`
 * false: `takeBrainSource`) or for the erase of a place no longer
 * listed (`dropped` true: `takeDroppedPlace`), or on the row of a
 * disconnect, for its erase (`takeErasure`). A token is new each time the
 * work is taken, and the work changes it whenever it changes hands or
 * meaning: a new lease, a drop (`hideUnpickedPlaces`), a disconnect
 * (its sources' rows gone).
 */
type Work =
  | {
      readonly db: Database;
      readonly token: string;
      readonly connectionId: string;
      readonly feed: string;
      readonly place: string;
      readonly dropped: boolean;
    }
  | {
      readonly db: Database;
      readonly token: string;
      readonly erasure: string;
    };

/** That `work` is still the writer's, as the token it took it with says, as SQL. */
const fenceOf = (work: Work): SQL =>
  "erasure" in work
    ? sql`EXISTS (SELECT 1 FROM ${brainSyncDisconnects} AS fence WHERE fence.connection_id = ${work.erasure} AND fence.lease_id = ${work.token} AND fence.erasing = 1)`
    : sql`EXISTS (SELECT 1 FROM ${brainSyncSources} AS fence WHERE fence.connection_id = ${work.connectionId} AND fence.feed = ${work.feed} AND fence.place = ${work.place} AND fence.lease_id = ${work.token} AND fence.dropped = ${work.dropped ? 1 : 0})`;

/**
 * The one way a writer of the sync writes, every statement fenced by its
 * work's token in the statement itself (`fenceOf`): once the work has
 * changed hands or meaning, each matches nothing, and the writer stops at
 * the first that a check of its own finds wrote nothing (`heldAfter`).
 * Only taking a lease, changing the places a connection reads and closing
 * the connection on disconnect can change the work itself.
 */
export const writesOf = (work: Work) => {
  const { db } = work;
  const fence = fenceOf(work);
  return {
    update: <T extends SQLiteTable>(
      table: T,
      set: SQLiteUpdateSetSource<T>,
      where: SQL
    ) =>
      db
        .update(table)
        .set(set)
        .where(sql`(${where}) AND ${fence}`),
    delete: <T extends SQLiteTable>(table: T, where: SQL) =>
      db.delete(table).where(sql`(${where}) AND ${fence}`),
    /** `row` into `table`, `WHERE (where) AND fence` (`insertWhere`). */
    insert: <T extends SQLiteTable>(
      table: T,
      row: InsertedRow<T>,
      where: SQL = sql`1 = 1`
    ) => insertWhere(db, table, row, sql`(${where}) AND ${fence}`),
  };
};

export type Writes = ReturnType<typeof writesOf>;

/** The writes of a page of `source` this run claimed with `leaseId` (`takeBrainSource`). */
export const pageWritesOf = (
  db: Database,
  source: Pick<Source, "connectionId" | "feed" | "place">,
  leaseId: string
): Writes =>
  writesOf({
    db,
    token: leaseId,
    connectionId: source.connectionId,
    feed: source.feed,
    place: source.place,
    dropped: false,
  });

export type Source = typeof brainSyncSources.$inferSelect;

export type Item = typeof brainSyncItems.$inferSelect;

export type Store = NonNullable<Item["store"]>;

export type Kind = "mail" | "file" | "event";

/**
 * That a disconnect closed `connectionId` for the sync, as SQL: written by
 * the drain of connect's disconnect event before the connection's captures
 * are erased (connections/captures/erasures.ts), and kept for good, so a write
 * that checks it in its own statement never lands after that drain (also
 * connections/captures/forgetting.ts).
 */
export const disconnectedSql = (connectionId: SQL | string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${brainSyncDisconnects} WHERE ${brainSyncDisconnects.connectionId} = ${connectionId})`;

/**
 * That the shared connection `connectionId` has an audience now,
 * and no erasure of its records under way or closed by a disconnect
 * (connections/audiences.ts, connections/captures/shared-reads.ts), as SQL.
 */
export const audienced = (connectionId: SQL | string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${connectionAudiences} WHERE ${connectionAudiences.connectionId} = ${connectionId})
    AND NOT EXISTS (SELECT 1 FROM ${connectionBrainErasures} WHERE ${connectionBrainErasures.connectionId} = ${connectionId} AND (${connectionBrainErasures.erasing} = 1 OR ${connectionBrainErasures.closed} = 1))`;

/** The row of the source of `place` of `of`'s sync, as SQL. */
export const sourceRowOf = (
  of: Pick<Source, "connectionId" | "feed">,
  place: string
): SQL =>
  sql`${brainSyncSources.connectionId} = ${of.connectionId} AND ${brainSyncSources.feed} = ${of.feed} AND ${brainSyncSources.place} = ${place}`;

/** The rows of the items of the place of `source`, as SQL. */
export const itemsOfPlace = (source: Source): SQL =>
  sql`${brainSyncItems.connectionId} = ${source.connectionId} AND ${brainSyncItems.feed} = ${source.feed} AND ${brainSyncItems.place} = ${source.place}`;

/** A place of a declared sync, as core and connect name it. */
export const placeKeyOf = ({
  connectionId,
  feed,
  place,
}: {
  connectionId: string;
  feed: string;
  place: string;
}): string => JSON.stringify([connectionId, feed, place]);

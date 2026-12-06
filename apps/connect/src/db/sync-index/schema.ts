/**
 * One sync source's index, in its own object (src/sync-index.ts): what
 * connect last told core of each record, as its id and its hash only,
 * never the record; where each stream reads on from; the page staged and
 * not yet committed; the deletions core has yet to take; and the
 * sources erased here. Migrates itself on first use after a release.
 */
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Each record core has: its id, the SHA-256 of its canonical JSON, and the
 * listing generation that last saw it (a record a change brought counts
 * as seen by the listing under way, or by the last one).
 */
export const records = sqliteTable(
  "records",
  {
    id: text().primaryKey(),
    hash: text().notNull(),
    generation: integer().notNull(),
  },
  // What a finished listing didn't see is found by generation, in SQL.
  (table) => [index("records_generation").on(table.generation)]
);

/**
 * Where each stream reads on from: the vendor's cursor, as it gave it. A
 * listing has one exactly while it is under way.
 */
export const checkpoints = sqliteTable("checkpoints", {
  stream: text({ enum: ["changes", "listing"] }).primaryKey(),
  checkpoint: text().notNull(),
});

/**
 * The index's one row (`id` 1): the newest listing's generation, how many
 * records that listing's pages brought, the last page sequence handed out,
 * the page committed last, so a commit sent again is answered as made,
 * and so a page names what it was read after (a random ID: after an erase, a
 * new one), and where the sync stands since a page of changes last
 * committed (`restart`): not restarted, restarted once, or failed by
 * restarting again.
 */
export const state = sqliteTable("state", {
  id: integer().primaryKey(),
  generation: integer().notNull(),
  seen: integer().notNull(),
  sequence: integer().notNull(),
  committed: text(),
  restart: text({ enum: ["none", "restarted", "failed"] })
    .notNull()
    .default("none"),
});

/**
 * The SHA-256 of each checkpoint the listing under way reached, from its
 * pages committed with more after them: a page that leads back to one is
 * refused (`cycle`), so a listing whose checkpoints go round never ends
 * nowhere. Emptied when a listing starts, finishes or is given up.
 */
export const listingCheckpoints = sqliteTable("listing_checkpoints", {
  digest: text().primaryKey(),
});

/**
 * The page staged and not yet committed, at most one: a records page of a
 * stream, read from `from` after the commit `after` and leading to
 * `checkpoint` (null for none, and its SHA-256 as `checkpointDigest`), or
 * a page of deletions (`deletions`).
 */
export const staged = sqliteTable("staged", {
  pageId: text("page_id").primaryKey(),
  sequence: integer().notNull(),
  stream: text({ enum: ["changes", "listing", "deletions"] }).notNull(),
  from: text(),
  after: text(),
  checkpoint: text(),
  checkpointDigest: text("checkpoint_digest"),
  hasMore: integer("has_more", { mode: "boolean" }).notNull(),
  /**
   * When the lease of the read that staged it ends (connect's events.ts),
   * so an older read never replaces it; none for a page no read staged
   * (`nextDeletions`).
   */
  leaseEnds: integer("lease_ends"),
});

/**
 * Every id of the staged page, changed or not: with its hash, a record
 * the page has; with none, one it deletes. Only the object writes a null
 * hash: a page's records are checked to carry one first.
 */
export const stagedRecords = sqliteTable("staged_records", {
  id: text().primaryKey(),
  hash: text(),
});

/** Ids a finished listing didn't see, until a page of them is committed. */
export const tombstones = sqliteTable("tombstones", {
  id: text().primaryKey(),
});

/**
 * The event sources (connect's `event_sources` IDs) whose index this was
 * and that ended, erased (`SyncIndex.erase`): every write of one is
 * refused from then on, in the write's own transaction, so a read or an
 * ack of a source that ended changes nothing here, whenever it lands,
 * while a source picked again at the same place starts from nothing.
 * Random IDs only, kept for good: they are what refuses a late write.
 */
export const erasedSources = sqliteTable("erased_sources", {
  source: text().primaryKey(),
});

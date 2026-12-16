/**
 * One sync source's index, in its own object (src/sync-index.ts): what
 * connect last told core of each record, as its id and its hash only,
 * never the record; where each stream reads on from; the page staged and
 * not yet committed; the deletions core has yet to take; and the
 * sources erased here. Migrates itself on first use after a release.
 */
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Each record core has: its id, the SHA-256 of its canonical JSON, the
 * listing generation that last saw it (a record a change brought counts
 * as seen by the listing or relist under way, or by the last one), and
 * the sequence of the page of changes that wrote it last (`changed_in`,
 * 0 for none), which a relist never writes over, and the record it is
 * part of (`part_of`: a message's attachment, its message), which takes
 * it with it when it goes. Null for a record that is part of none, and
 * for one written before `part_of` was kept: such a part goes with
 * nothing until a listing or relist sees it again and fills it in, and
 * core, which knows what it is part of, removes it with its record
 * meanwhile; the next listing or relist that doesn't see it hands out
 * its deletion, and one under way leaves it out (`keepNewer`).
 */
export const records = sqliteTable(
  "records",
  {
    id: text().primaryKey(),
    hash: text().notNull(),
    generation: integer().notNull(),
    changedIn: integer("changed_in").notNull().default(0),
    partOf: text("part_of"),
  },
  // What a finished listing didn't see is found by generation, and the
  // parts of a record that goes by `part_of`, in SQL: only parts are
  // indexed so, most records being part of none.
  (table) => [
    index("records_generation").on(table.generation),
    index("records_part_of")
      .on(table.partOf)
      .where(sql`${table.partOf} IS NOT NULL`),
  ]
);

/**
 * Where each stream reads on from: the vendor's cursor, as it gave it. A
 * listing, and a relist, has one exactly while it is under way.
 */
export const checkpoints = sqliteTable("checkpoints", {
  stream: text({ enum: ["changes", "listing", "relist"] }).primaryKey(),
  checkpoint: text().notNull(),
});

/**
 * The index's one row (`id` 1): the newest listing's generation, how many
 * records that listing's pages brought, the last page sequence handed out,
 * the page committed last, so a commit sent again is answered as made,
 * and so a page names what it was read after (a random ID: after an erase, a
 * new one), and where the sync stands since a page of changes last
 * committed (`restart`): not restarted, restarted once, or failed by
 * restarting again. And the daily relist's (src/sync-index.ts): when the
 * last listing or relist that finished began (`listed_at`, the caller's
 * clock), when the one under way began (`listing_began`), the sequence
 * of the relist's first page (`relist_since`), whether its next page is
 * the relist's (`relist_turn`), its failures since it began, whether a
 * page of the listing or relist was incomplete (`relist_cut`), and the
 * time before which none begins once one was given up (`relist_after`).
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
  listedAt: integer("listed_at"),
  listingBegan: integer("listing_began"),
  relistSince: integer("relist_since"),
  relistTurn: integer("relist_turn", { mode: "boolean" })
    .notNull()
    .default(false),
  relistFailures: integer("relist_failures").notNull().default(0),
  listingCut: integer("relist_cut", { mode: "boolean" })
    .notNull()
    .default(false),
  relistAfter: integer("relist_after"),
  /** Every page in this listing has verified all its records so far. */
  allVerified: integer("all_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  /** A whole empty listing committed, with no records read since. */
  lastListingEmpty: integer("last_listing_empty", { mode: "boolean" })
    .notNull()
    .default(false),
});

/**
 * The IDs a page of changes deleted while the relist under way went on: a
 * page of the relist never brings one back. Emptied when a relist starts,
 * finishes or is given up.
 */
export const relistGone = sqliteTable("relist_gone", {
  id: text().primaryKey(),
});

/**
 * The SHA-256 of each checkpoint the listing under way reached, from its
 * pages committed with more after them: a page that leads back to one is
 * refused (`cycle`), so a listing whose checkpoints go round never ends
 * nowhere. Emptied when a listing starts, finishes or is given up. A
 * relist's, the same way: the two never run at once.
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
  stream: text({
    enum: ["changes", "listing", "relist", "deletions"],
  }).notNull(),
  from: text(),
  after: text(),
  checkpoint: text(),
  checkpointDigest: text("checkpoint_digest"),
  hasMore: integer("has_more", { mode: "boolean" }).notNull(),
  /** Whether every record left out has a known ID (`isWhole`). */
  whole: integer({ mode: "boolean" }).notNull().default(true),
  /** A record was identified but could not be validated. */
  namedDrops: integer("named_drops", { mode: "boolean" })
    .notNull()
    .default(false),
  /** Whether a second whole empty listing can confirm this place is empty. */
  confirmEmpty: integer("confirm_empty", { mode: "boolean" })
    .notNull()
    .default(false),
  /**
   * When the lease of the read that staged it ends (connect's events.ts),
   * so an older read never replaces it.
   */
  leaseEnds: integer("lease_ends"),
  /**
   * When the read that staged it began, on the caller's clock: a listing's
   * or relist's first page's is when it began (`state.listing_began`).
   * None for a page of deletions, or one staged before this was kept.
   */
  readAt: integer("read_at"),
});

/**
 * Every id of the staged page, changed or not: with its hash, a record
 * the page has, and the record it is part of; with none, one it deletes.
 * Only the object writes a null hash: a page's records are checked to
 * carry one first.
 */
export const stagedRecords = sqliteTable("staged_records", {
  id: text().primaryKey(),
  hash: text(),
  partOf: text("part_of"),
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

import { syncFactVersion } from "@grasp-os/shared/sync-limits";
import { sql } from "drizzle-orm";
import {
  blob,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// The store's tables. Who may read is kept once per distinct set of
// readers (`reader_sets`), as its principals (`reader_set_members`), and
// every item points at its set: items that share readers share the set.
// A set is written once, when it is first needed, and never changed
// (migration 0001), so no item's readers change behind it. Group
// membership isn't kept here: the host resolves a reader's groups at each
// recall (contract.ts).

export const readerSets = sqliteTable("reader_sets", {
  id: integer().primaryKey(),
  /** The set's principals, sorted, as JSON: one row per distinct set. */
  key: text().notNull().unique(),
});

/** A principal of a set: a person or a group, never compared across kinds. */
export const readerSetMembers = sqliteTable(
  "reader_set_members",
  {
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id),
    kind: text({ enum: ["person", "group"] }).notNull(),
    principal: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.readerSet, table.kind, table.principal] }),
    // A recall finds a reader's sets by their principals.
    index("reader_set_members_principal_idx").on(
      table.kind,
      table.principal,
      table.readerSet
    ),
    check("reader_set_members_kind", sql`${table.kind} IN ('person', 'group')`),
  ]
);

/**
 * An original file in R2 (files.ts), under the SHA-256 of its bytes:
 * stored once however many source versions hold the same content, and
 * counted (`refs`) by how many do. A row is written before its file, so
 * no file is ever in R2 without one, and a file is deleted only with its
 * row, once nothing points at it (files.ts `sweepFiles`).
 */
export const files = sqliteTable(
  "files",
  {
    /** SHA-256 of the file's bytes, in hex: its key in R2. */
    hash: text().primaryKey(),
    /** How many source versions point at the file. */
    refs: integer().notNull(),
    /** When an add last wrote, or was about to write, the file to R2. */
    writtenAt: integer("written_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * Until when a delete of the file may still land: a sweep gave up
     * waiting for R2 (files.ts). No add writes the file meanwhile. Null
     * when none is in doubt. Added by the work queue's migration (0004).
     */
    inDoubtUntil: integer("in_doubt_until", { mode: "timestamp_ms" }),
  },
  (table) => [
    // The sweep finds the files nothing points at.
    index("files_unreferenced_idx").on(table.refs, table.writtenAt),
    check("files_refs", sql`${table.refs} >= 0`),
  ]
);

/**
 * A version of a source, never changed once written and never overwritten
 * by the next. `source` is the identity its producer gives (this upload,
 * this chat), the same across versions; `version` counts from 1. Each
 * version has its own readers, and its content is a file in R2.
 */
export const sourceVersions = sqliteTable(
  "source_versions",
  {
    row: integer().primaryKey(),
    source: text().notNull(),
    version: integer().notNull(),
    evidenceWeek: text("evidence_week"),
    /**
     * The title its producer gave with the text, which every passage's
     * context names (chunks.ts): kept, so a version made of this one's text
     * (other readers, a restore) is cut and found the same. Null for none.
     */
    title: text(),
    file: text()
      .notNull()
      .references(() => files.hash),
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id),
    addedAt: integer("added_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    unique("source_versions_source_version_unique").on(
      table.source,
      table.version
    ),
    // A set of readers' versions, newest last: what the list of sources
    // walks a page of (listing.ts).
    index("source_versions_reader_set_added_idx").on(
      table.readerSet,
      table.addedAt,
      table.source
    ),
    index("source_versions_file_idx").on(table.file),
  ]
);

// The index key also identifies the facts' format. The next provider
// listing refreshes older entries in place, without parsing their text.
export const syncFactKinds = {
  mail: `mail-${syncFactVersion}`,
  event: `event-${syncFactVersion}`,
} as const;

/**
 * Each source's current version: what recall searches. A version becomes
 * visible when this points at it, set in the transaction that writes the
 * version whole (its chunks and their words), so recall never sees half
 * of one. The versions it no longer points at are history.
 */
export const currentVersions = sqliteTable(
  "current_versions",
  {
    source: text().primaryKey(),
    versionRow: integer("version_row")
      .notNull()
      .unique()
      .references(() => sourceVersions.row),
    /**
     * The version the source's memories were last judged against
     * (quotes.ts): its out memories (`memory_outs`) count only while this
     * is `version_row`. Set with the pointer by an add; a path that moves
     * the pointer without judging (a restore) leaves it behind, and the
     * source's out memories then count for no one until it is judged
     * again.
     */
    judgedRow: integer("judged_row"),
    /** Only in a personal store. A bookmark never follows a new version. */
    savedVersion: integer("saved_version"),
    /** The latest read's private facts follow the pointer, not a version. */
    aboutKind: text("about_kind", {
      enum: [syncFactKinds.mail, syncFactKinds.event],
    }),
    aboutAt: integer("about_at", { mode: "timestamp_ms" }),
    about: text(),
  },
  (table) => [
    index("current_versions_about_idx")
      .on(table.aboutKind, table.aboutAt)
      .where(sql`about_kind IS NOT NULL`),
    // The sources whose memories are not judged against their current
    // version: what the catch-up walks (catch-up.ts).
    index("current_versions_unjudged_idx")
      .on(table.source)
      .where(sql`judged_row IS NOT version_row`),
  ]
);

/**
 * A source taken out of use for good, its history kept (removal.ts): its
 * key, as the erasure ledger names it too, and the version that was
 * current then, if any. It has no current version, so nothing reads it,
 * and an add to its key is refused while this row is there. An erasure
 * that hides that version clears `version_row`, and one of the key
 * deletes the row (erasure.ts).
 */
export const removedSources = sqliteTable(
  "removed_sources",
  {
    source: text().primaryKey(),
    /** The SHA-256 of the source's key, in hex. */
    subject: text().notNull(),
    versionRow: integer("version_row")
      .unique()
      .references(() => sourceVersions.row),
  },
  (table) => [index("removed_sources_subject_idx").on(table.subject)]
);

/**
 * The changes each source was added with: a key its producer gives each
 * change (an upstream revision, a message id, an id minted before the
 * first try), and the version the add answered with. The same key again
 * answers with that version, whatever was added since (sources.ts). One
 * row per add, kept with the source; a key may be a message id, so
 * erasing a source (GRA-1729) erases its changes too.
 */
export const sourceChanges = sqliteTable(
  "source_changes",
  {
    source: text().notNull(),
    change: text().notNull(),
    versionRow: integer("version_row")
      .notNull()
      .references(() => sourceVersions.row),
    /**
     * When its producer read the text it added, if it said
     * (`NewSource.readAt`). A version's latest is when its text was last
     * read: no add of an earlier read replaces it (sources.ts
     * `newerThan`). Each change keeps its own, so a later read of the same
     * text, kept as a change of the version it matches, moves it on
     * without anything being overwritten.
     */
    readAt: integer("read_at", { mode: "timestamp_ms" }),
    /** When this upload change requested extraction. Null for every other change. */
    uploadConsentAt: integer("upload_consent_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.change] }),
    // A version's changes, and the latest read of them, without a scan:
    // `newerThan` inside the store's write, and the export's latest read
    // and change keys of each version.
    index("source_changes_version_idx").on(table.versionRow, table.readAt),
  ]
);

/**
 * A version's text in passages (chunks.ts), in order: what the word index
 * holds (`chunk_words`, written with it: words.ts `indexWords`) and what
 * recall returns. Never changed once written.
 */
export const chunks = sqliteTable(
  "chunks",
  {
    /** The row the word index points at. */
    row: integer().primaryKey(),
    versionRow: integer("version_row")
      .notNull()
      .references(() => sourceVersions.row),
    /** The chunk's place in its version, from 0. */
    position: integer().notNull(),
    text: text().notNull(),
    /** Prefix for word indexing and embedding only. */
    context: text().notNull().default(""),
    /**
     * The SHA-256 of context + text, in hex: the key for reusing codes across
     * sources (embedding.ts). Written with every chunk; a chunk without
     * one is never embedded.
     */
    hash: text(),
  },
  (table) => [
    unique("chunks_version_position_unique").on(
      table.versionRow,
      table.position
    ),
    // Whether a current chunk still holds a vector's text.
    index("chunks_hash_idx").on(table.hash),
  ]
);

/**
 * The calendar days a chunk mentions, however its text writes them
 * (dates.ts `daysIn`), written with its words (words.ts `indexWords`):
 * how recall finds a question's date by its day. `month_day` is the month
 * and day as one number (314 is 14 March); `year` is 0 when the text
 * writes none. Integers alone, no text, and deleted with their chunk.
 */
export const chunkDays = sqliteTable(
  "chunk_days",
  {
    chunk: integer()
      .notNull()
      .references(() => chunks.row, { onDelete: "cascade" }),
    monthDay: integer("month_day").notNull(),
    year: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.monthDay, table.year, table.chunk] }),
    // A chunk's rows, for its delete.
    index("chunk_days_chunk_idx").on(table.chunk),
    // A day's chunks within a block of rows (`chunk_blocks`), of any
    // year: how recall reads only the reader's blocks for a day.
    index("chunk_days_day_chunk_idx").on(table.monthDay, table.chunk),
  ]
);

/**
 * Where each set of readers' chunks are: the blocks of rows
 * (`chunk-blocks.ts`, `chunkBlockRows` rows each, block n from row
 * n × `chunkBlockRows`) holding a chunk of a version it reads. Recall asks
 * the word index only within the reader's blocks, so a chunk the reader
 * may not read is never listed. A trigger writes a row for every chunk
 * added, by any release (migration 0026), so every chunk is in a block of
 * its set; an add places its chunks in its set's own block (`placeChunks`),
 * so a block holds one set's chunks. Integers alone: kept when chunks go
 * (an empty block lists nothing), and deleted with their set (erasure.ts
 * `dropUnusedReaderSet`).
 */
export const chunkBlocks = sqliteTable(
  "chunk_blocks",
  {
    readerSet: integer("reader_set").notNull(),
    block: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.readerSet, table.block] }),
    // The highest block taken, so a new one is never one taken before.
    index("chunk_blocks_block_idx").on(table.block),
  ]
);

// The vector way (vectors.ts). A chunk of a current version can hold a
// code per embedding model: a 1-bit code that every search scans, and an
// 8-bit code that re-scores the best candidates. A code takes the set of
// readers of its chunk's version, never one a caller names, and codes are
// grouped by set of readers and model, so a search reads only the groups
// its reader is in. The groups' indexes lead with the set, so one that
// nothing points at is dropped (erasure.ts `dropUnusedReaderSet`) without a
// scan, by the statement and by the foreign keys' own check alike.

/**
 * An embedding model, named with its build by the caller: codes of one
 * model are never compared with another's. Its first codes fix its
 * dimensions and its centre.
 */
export const vectorModels = sqliteTable("vector_models", {
  id: integer().primaryKey(),
  /** The model and its build, as the caller names them. */
  name: text().notNull().unique(),
  /** What 1-bit codes are taken against, per dimension, as float64s. */
  centre: blob({ mode: "buffer" }).notNull(),
});

/**
 * Codes of one model and set of readers, packed: the chunks' rows (as
 * float64s) and their 1-bit codes, in the same order. Maintenance may
 * append slots to the group's one partial block (migration 0039).
 * Removing a slot still requires a repack.
 */
export const vectorBlocks = sqliteTable(
  "vector_blocks",
  {
    id: integer().primaryKey(),
    model: integer()
      .notNull()
      .references(() => vectorModels.id),
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id),
    chunks: blob({ mode: "buffer" }).notNull(),
    bits: blob({ mode: "buffer" }).notNull(),
  },
  (table) => [
    index("vector_blocks_group_idx").on(table.readerSet, table.model),
    // 1,024 float64 chunk rows per full block (vectors.ts).
    uniqueIndex("vector_blocks_partial_idx")
      .on(table.model, table.readerSet)
      .where(sql.raw("length(chunks) < 8192")),
  ]
);

/** Groups with enough unpacked codes for maintenance to pack a partial block. */
export const vectorTailWork = sqliteTable(
  "vector_tail_work",
  {
    model: integer()
      .notNull()
      .references(() => vectorModels.id, { onDelete: "cascade" }),
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.model, table.readerSet] }),
    index("vector_tail_work_readers_idx").on(table.readerSet),
  ]
);

/**
 * A chunk's code for a model: in its group's tail while `block` is null,
 * and at `slot` of a packed block once packed. Deleted when its version
 * stops being current; a packed one is then marked removed in its block
 * (`vector_removed`) until a repack drops it.
 */
export const vectorCodes = sqliteTable(
  "vector_codes",
  {
    chunk: integer()
      .notNull()
      .references(() => chunks.row),
    model: integer()
      .notNull()
      .references(() => vectorModels.id),
    /** The set of readers of the chunk's version, as it was put. */
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id),
    /** The 1-bit code: a bit per dimension, as uint32s. */
    bits: blob({ mode: "buffer" }).notNull(),
    /** One over the 8-bit code's own length, so scores are its cosine. */
    inverseLength: real("inverse_length").notNull(),
    /** The 8-bit code: the vector, its largest component 127 steps, as int8s. */
    fine: blob({ mode: "buffer" }).notNull(),
    block: integer().references(() => vectorBlocks.id),
    slot: integer(),
  },
  (table) => [
    primaryKey({ columns: [table.chunk, table.model] }),
    // A search reads a group's tail; a pack counts and takes it.
    index("vector_codes_group_idx").on(
      table.readerSet,
      table.model,
      table.block
    ),
    // Dropping a model takes its unpacked codes in bounded steps.
    index("vector_codes_tail_idx")
      .on(table.model, table.readerSet)
      .where(sql.raw("block IS NULL")),
    // A repack takes a block's codes back.
    index("vector_codes_block_idx").on(table.block, table.slot),
  ]
);

/** A packed code marked removed: never scored, and gone at the next repack. */
export const vectorRemoved = sqliteTable(
  "vector_removed",
  {
    block: integer()
      .notNull()
      .references(() => vectorBlocks.id),
    slot: integer().notNull(),
    /**
     * The chunk whose code it was, so an erasure of the chunk's version
     * finds and repacks the block (erasure.ts). Added by migration 0006,
     * which cleared every vector table first, so every mark names it.
     */
    chunk: integer(),
  },
  (table) => [
    primaryKey({ columns: [table.block, table.slot] }),
    index("vector_removed_chunk_idx").on(table.chunk),
  ]
);

/**
 * The work queue (work.ts): one row per item of the Brain's background
 * work still to do, deleted once it succeeded. At most one row of a kind
 * and key waits (or is parked) at a time: a newer item replaces it. One
 * more may run beside it, on what was there before.
 */
export const workItems = sqliteTable(
  "work_items",
  {
    /**
     * Never used twice, an item deleted included (migration 0006): an
     * erasure deletes the row of an item under way, and its handler's
     * settling, by this id, must never reach an item added after it.
     */
    id: integer().primaryKey({ autoIncrement: true }),
    /** Which work it is: the kind its handler is defined for. */
    kind: text().notNull(),
    /** What it is about, such as a source. */
    key: text().notNull(),
    /** What its handler is given, as JSON. */
    payload: text().notNull(),
    /** Its class, the first first (contract.ts `workPriorities`). */
    priority: integer().notNull(),
    /** The connection it belongs to, if any: each has its own limit at once. */
    connection: text(),
    addedAt: integer("added_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * Not claimed before this, in the queue's time (milliseconds): its
     * backoff after a failure, or the model's wait. 0 when due at once.
     */
    notBefore: integer("not_before").notNull(),
    /** Attempts started, each counted before its work starts; given back when a wait ended it. */
    attempts: integer().notNull().default(0),
    /** Times it was parked: it comes back a day later until it was parked three times. */
    parks: integer().notNull().default(0),
    /** Whether the object's running instance has it under way. */
    running: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * Whether the object stopped while it ran: until it settles it runs
     * alone, so a crash is put down to the item that caused it.
     */
    interrupted: integer({ mode: "boolean" }).notNull().default(false),
    /** When it was parked after too many failures; null while it may run. */
    parkedAt: integer("parked_at", { mode: "timestamp_ms" }),
    /** Why its last attempt failed: a code of the queue's (contract.ts `workErrors`). */
    lastError: text("last_error"),
  },
  // Each of the queue's lookups is one of these partial indexes; their
  // conditions are written as the queue's own SQL writes them (work.ts),
  // literals and not parameters, so SQLite can use them.
  (table) => [
    // What waits of a kind and key: one at most, replaced by a newer one.
    uniqueIndex("work_items_waiting_key")
      .on(table.kind, table.key)
      .where(sql.raw("running = 0")),
    // What runs: its keys, connections and whether it runs alone.
    index("work_items_running_idx")
      .on(table.kind, table.key, table.connection, table.interrupted)
      .where(sql.raw("running = 1")),
    // The next items to claim, by connection (none first), the first
    // first: a claim reads the first few of each, never the backlog of a
    // connection at its limit.
    index("work_items_waiting_idx")
      .on(table.connection, table.priority, table.id)
      .where(sql.raw("running = 0 AND parked_at IS NULL AND interrupted = 0")),
    // The interrupted ones, each to run alone first.
    index("work_items_interrupted_idx")
      .on(table.priority, table.id)
      .where(sql.raw("running = 0 AND parked_at IS NULL AND interrupted = 1")),
    // The parked ones, the latest first, for staff.
    index("work_items_parked_idx")
      .on(table.parkedAt, table.id)
      .where(sql.raw("parked_at IS NOT NULL")),
    // Every item about a key, of any kind, waiting or running: what an
    // erasure deletes for each source whose current version it hides
    // (erasure.ts `hideVersions`). Without it each such delete reads the
    // whole queue, so a group's erasure costs its sources times the
    // queue: 50,000 sources with an item each took 56 s in workerd, past
    // a Durable Object request's 30 s of CPU, every retry alike.
    index("work_items_key_idx").on(table.key),
    check("work_items_priority", sql.raw("priority BETWEEN 0 AND 4")),
  ]
);

/**
 * The queue's one bucket of model calls (work.ts): its tokens and when
 * they were counted, in the queue's time; and the model's wait: until
 * when, since when there was no answer, and why. One row at most.
 */
export const workModelBucket = sqliteTable(
  "work_model_bucket",
  {
    id: integer().primaryKey(),
    tokens: real().notNull(),
    at: integer().notNull(),
    pausedUntil: integer("paused_until").notNull(),
    /** When the pause began, with no answer since; null once one came. */
    pausedSince: integer("paused_since"),
    pauseReason: text("pause_reason", {
      enum: ["rate_limited", "unavailable", "account"],
    }),
  },
  () => [check("work_model_bucket_one", sql.raw("id = 1"))]
);

/**
 * The rules the word indexes (`chunk_words`, `chunk_stems`) were built
 * with (words.ts `wordsVersion`), and the rebuild under way when they
 * change: the rules it writes, and the last chunk it rewrote. One row; a
 * store whose `version` is behind rebuilds a batch a tick (word-index.ts
 * `reindexWords`).
 */
export const wordIndex = sqliteTable(
  "word_index",
  {
    id: integer().primaryKey(),
    /** The rules every chunk's words are indexed by. */
    version: integer().notNull(),
    /** The rules a rebuild under way writes. */
    target: integer().notNull(),
    /** The last chunk (`chunks.row`) the rebuild rewrote: 0 before the first. */
    cursor: integer().notNull(),
    /**
     * The last memory (`memories.row`) the rebuild rewrote, once past the
     * last chunk: 0 before the first. Added by migration 0008.
     */
    memoryCursor: integer("memory_cursor").notNull().default(0),
    /** Last card indexed after the chunks and memories. */
    skillCursor: integer("skill_cursor").notNull().default(0),
  },
  () => [check("word_index_one", sql.raw("id = 1"))]
);

// Erasure (erasure.ts). `erasures` keeps each erasure the store applied,
// by its key in the ledger in the Brain's bucket, and is how an erased
// source's key stays closed; `erasing_versions` the versions an erasure
// hid and the tick has still to delete; `source_subjects` each source's
// key as the ledger names it, so a replay finds a source by SQL.

/**
 * An erasure the store applied, as its ledger entry names it: no content
 * and no plain id. Recorded before its ledger entry is written, then
 * confirmed once the entry is in the bucket. Never deleted: it closes an
 * erased source's key, hides a writer's memories learned before it
 * (memories.ts `unerasedSql`), and the last one is where a replay of the
 * ledger starts.
 */
export const erasures = sqliteTable(
  "erasures",
  {
    /** Its key in the ledger (erasure.ts `ledgerKeyOf`). */
    key: text().primaryKey(),
    /**
     * `source`; `writer`, a writer's memories (erasure.ts `eraseWriter`);
     * or `person`, a person's erasure in the shared store (erasure.ts
     * `erasePersonShared`), which keeps them closed to what is added later
     * (people.ts `isErasedPerson`).
     */
    kind: text({ enum: ["source", "person", "writer"] }).notNull(),
    /**
     * The SHA-256 of the source's key, or of the writer's lineage
     * (`writer:<id>`); of the person's id for `person`. In hex.
     */
    subject: text().notNull(),
    /** Why (contract.ts `erasureReasons`). */
    reason: text().notNull(),
    erasedAt: integer("erased_at", { mode: "timestamp_ms" }).notNull(),
    /** Whether its ledger entry is known to be in the bucket, every part. */
    confirmed: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * How many sources a source's erasure covered as it was applied: its
     * key's and each added in it as a group (erasure.ts `apply`), so a
     * repeat answers what it erased. Null for one recorded before it was
     * kept.
     */
    sources: integer(),
    /**
     * How many memories a writer's erasure covered as it was applied
     * (erasure.ts `apply`), so a repeat answers what it erased. Null for
     * the other kinds.
     */
    memories: integer(),
    /**
     * The SHA-256 of the change a writer's erasure was asked under
     * (contract.ts `WriterErasure.change`), as its ledger entry keeps it:
     * the same change again answers this erasure. Null for the other kinds.
     */
    change: text(),
    /**
     * How far a writer's erasure has gone through the memories it hides,
     * in the order of the writer's index (`memories_writer_idx`): the
     * moment learned and the row of the last one a batch took
     * (erasure.ts `eraseWriterBatch`), deleted or failed. Null before the
     * first. What it hides is fixed once it is applied (erasure.ts
     * `eraseWriterBatch`: no add or restore writes one it covers), so none lies
     * behind it unseen.
     */
    sweptLearnedAt: integer("swept_learned_at"),
    sweptRow: integer("swept_row"),
  },
  (table) => [
    // An add looks up whether its source, or its one reader, was erased.
    index("erasures_subject_idx").on(table.kind, table.subject),
    // Whether an erasure of a memory's writer came after it was learned,
    // asked of every memory a read takes (memories.ts `unerasedSql`): one
    // seek, however often the writer was erased.
    index("erasures_writer_idx")
      .on(table.subject, table.erasedAt)
      .where(sql.raw("kind = 'writer'")),
    // The tick confirms what isn't yet.
    index("erasures_unconfirmed_idx")
      .on(table.key)
      .where(sql.raw("confirmed = 0")),
    check(
      "erasures_kind",
      sql`${table.kind} IN ('source', 'person', 'writer')`
    ),
  ]
);

/**
 * How far the store has come putting the current versions on the queue
 * for the host's embedding model (embedding.ts): the model as last seen
 * at a tick (`vectorModelNameOf`), null while the host ran none; the
 * last current version's row put on the queue for it; and whether every
 * one was. A change of model, or a re-embed staff start, begins again
 * from the first. One row at most.
 */
export const embeddingState = sqliteTable(
  "embedding_state",
  {
    id: integer().primaryKey(),
    model: text(),
    memoryCursor: integer("memory_cursor").notNull().default(0),
    walkedTo: integer("walked_to").notNull(),
    walked: integer({ mode: "boolean" }).notNull(),
    /**
     * Whether the walk is over and every item it put on the queue has
     * settled: the rebuild for `model` is done (embedding.ts).
     */
    rebuilt: integer({ mode: "boolean" }).notNull(),
  },
  () => [check("embedding_state_one", sql.raw("id = 1"))]
);

/**
 * A version an erasure hid, still to delete: found by nothing (recall,
 * history and current reads leave it out), deleted with everything it
 * holds by the tick (erasure.ts `eraseBatch`). One that failed to delete
 * goes behind the others, and is tried again.
 */
export const erasingVersions = sqliteTable(
  "erasing_versions",
  {
    versionRow: integer("version_row")
      .primaryKey()
      .references(() => sourceVersions.row),
    erasure: text()
      .notNull()
      .references(() => erasures.key),
    /** How often deleting it failed. */
    failures: integer().notNull().default(0),
  },
  (table) => [
    index("erasing_versions_erasure_idx").on(table.erasure),
    // A batch takes the next by failures, then by row.
    index("erasing_versions_next_idx").on(table.failures, table.versionRow),
  ]
);

/**
 * A source's key as the erasure ledger names it: its SHA-256, written
 * with the source's first version, so a replay finds the source the
 * ledger names in SQL. With it, the SHA-256 of the group it was added in (`NewSource.group`),
 * for good: null for a source in none. A group's erasure finds its
 * sources by it.
 */
export const sourceSubjects = sqliteTable(
  "source_subjects",
  {
    source: text().primaryKey(),
    subject: text().notNull(),
    group: text("group_subject"),
    /**
     * Whether the source is a thread (`NewSource.thread`), for good: one
     * version per message, each holding that message's words alone, so a
     * later version never puts out or ends what an earlier one said.
     */
    thread: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [
    index("source_subjects_subject_idx").on(table.subject),
    index("source_subjects_group_idx").on(table.group),
  ]
);

/**
 * The SHA-256 of every key an add named as its group (`NewSource.group`),
 * kept for good, as the erasure ledger names keys: so once such a key is
 * erased, every key under it (`<group>/…`) stays refused, whether an add
 * names the group or not (sources.ts). A key no add ever named as a group
 * is none: erasing it closes it alone.
 */
export const knownGroups = sqliteTable("known_groups", {
  subject: text().primaryKey(),
});

/**
 * A passage the host's model can't embed (embedding.ts), by its model and
 * its text's SHA-256: the embedder's own answer for that text. Passed
 * over for that model, so the rest of its source goes on; cleared by a
 * re-embed, and every other build tries it afresh.
 */
export const unembeddable = sqliteTable(
  "unembeddable",
  {
    model: text().notNull(),
    hash: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.model, table.hash] }),
    // A text's passages in every model, as a version that stops being
    // current or is erased lets go of them (vectors.ts `forgetUnembeddable`),
    // without reading the whole table for each such version.
    index("unembeddable_hash_idx").on(table.hash),
  ]
);

// Exports and restores (exports.ts, restore.ts). An export writes what a
// scope holds as files in the store's part of the bucket (`exports/<id>/`),
// a part a run of the queue, and its manifest last; a restore reads a
// company export's files back into an empty shared store.

/**
 * An export of the company's Brain, and how far it has come. It is stale once the erasure ledger names a
 * version it holds (`export_sources`), and its files are deleted
 * (exports.ts).
 */
export const exportsTable = sqliteTable(
  "exports",
  {
    id: text().primaryKey(),
    /** The deployment it is of, as the host names it: its manifest says so. */
    deployment: text().notNull(),
    /** The last version's row it takes: what was there when it started. */
    upTo: integer("up_to").notNull(),
    /**
     * The last row written to a part, of the table its step reads
     * (`phase`): a version's, then a memory's, a confirmation's, an
     * extraction mark's, a change's (exports.ts `memoryPhases`).
     */
    cursor: integer().notNull(),
    /** The step being written: null for versions, then each of `memoryPhases` by its number. */
    phase: integer(),
    /**
     * The store's latest write stamp of memories as it started
     * (`memory_stamps`): it takes only what was learned by then, and its
     * manifest carries it, so a restore never lowers the store's.
     */
    stamp: integer(),
    /** The last change of memories' row (`memory_changes.rowid`) it takes. */
    changesUpTo: integer("changes_up_to"),
    state: text({
      enum: ["writing", "restoring", "done", "failed", "erased", "expired"],
    }).notNull(),
    /** Parts written, and the versions in them. */
    parts: integer().notNull(),
    versions: integer().notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("exports_state_idx").on(table.state, table.finishedAt)]
);

/**
 * The versions an export holds, by their source's key as the erasure
 * ledger names it (SHA-256) and their number: recorded with each part, so
 * the ledger naming one of them makes exactly the exports that hold it
 * stale. Kept until the export's files are deleted, so an erasure is
 * known unfinished while a file still holds what it took.
 */
export const exportSources = sqliteTable(
  "export_sources",
  {
    export: text()
      .notNull()
      .references(() => exportsTable.id),
    subject: text().notNull(),
    version: integer().notNull(),
    /**
     * Whether a part of the export as written holds this version (exports.ts
     * `writePart`): recorded ahead of a part, a version is only held once
     * the part is. What its memories may rest on.
     */
    written: integer({ mode: "boolean" }),
  },
  (table) => [
    primaryKey({ columns: [table.export, table.subject, table.version] }),
    // An erasure finds the exports holding what it names.
    index("export_sources_subject_idx").on(table.subject, table.version),
  ]
);

/** A part of an export, as written: its SHA-256 and how many versions it holds. */
export const exportParts = sqliteTable(
  "export_parts",
  {
    export: text()
      .notNull()
      .references(() => exportsTable.id),
    part: integer().notNull(),
    hash: text().notNull(),
    versions: integer().notNull(),
    /** Lines of memories it holds (exports.ts `memoryPhases`): null for none. */
    memories: integer(),
    /** Its size in bytes, as written. */
    bytes: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.export, table.part] })]
);

/**
 * A restore of a company export into the shared store: how far it has
 * checked and written its export's parts (each part's hash, size and count
 * are rows of `export_parts`, written as it started, so no value grows
 * with how many parts there are), and how many versions it restored.
 */
export const restores = sqliteTable("restores", {
  export: text().primaryKey(),
  /** Parts checked so far, in a first pass before anything is written. */
  checked: integer().notNull(),
  /** Whether a part checked so far failed: the restore fails once all are checked. */
  damaged: integer({ mode: "boolean" }).notNull().default(false),
  /**
   * When it failed: the last version's row the store held then. A restart
   * is refused once anything was added past it.
   */
  heldTo: integer("held_to"),
  /**
   * When it failed: the store's latest write stamp of memories then. A
   * restart is refused once any write of memories moved it.
   */
  heldStamp: integer("held_stamp"),
  /** The next part to write, once every part is checked. */
  part: integer().notNull(),
  restored: integer().notNull(),
  state: text({ enum: ["running", "done", "failed", "abandoned"] }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});

/**
 * The sweep of export files the store has no record of (exports.ts
 * `sweepWork`): the last erasure (`erasures.rowid`) its pass was started
 * for, and where its listing of `exports/` goes on (null once it is
 * through), saved after each key; and the last erasure every export was
 * checked against. One row at most. A store whose rows were lost replays
 * its ledger into `erasures` past both, so both are due again.
 */
export const exportSweep = sqliteTable(
  "export_sweep",
  {
    id: integer().primaryKey(),
    through: integer().notNull(),
    /** The last erasure every export was checked against (`staleSql`). */
    checked: integer().notNull().default(0),
    cursor: text(),
  },
  () => [check("export_sweep_one", sql.raw("id = 1"))]
);

// Memories and entities (memories.ts, entities.ts). A memory is written
// once and never changed but for the moment it is retired: what ends it
// otherwise is a newer memory of its lineage, read as such per reader, so
// nothing about an older memory is written over. Its readers are its set
// (`reader_set`, as the caller gave it) and, when it rests on a source
// version, that version's and the source's current version's: checked in
// every statement that reads it.

/** A thing memories are about, with the store's own id for it. */
export const entities = sqliteTable(
  "entities",
  {
    row: integer().primaryKey({ autoIncrement: true }),
    /** Its id, as readers and callers name it. */
    id: text().notNull().unique(),
    kind: text().notNull(),
    apart: integer({ mode: "boolean" }).notNull().default(false),
    /** A single address in one audience, never an inferred alias. */
    address: text().unique(),
  },
  (table) => [index("entities_kind_idx").on(table.kind, table.row)]
);

/**
 * The two model calls of extraction (extraction.ts) that drew a memory and
 * checked it: each call's prompt version (the SHA-256 of its instructions)
 * and the model the host says answered it. Once per distinct four, which
 * memories point at (`memories.extractor`): a few rows, each prompt
 * version with each model. No content and no person; never deleted.
 */
export const extractors = sqliteTable(
  "extractors",
  {
    row: integer().primaryKey({ autoIncrement: true }),
    readPrompt: text("read_prompt").notNull(),
    readModel: text("read_model").notNull(),
    checkPrompt: text("check_prompt").notNull(),
    checkModel: text("check_model").notNull(),
  },
  (table) => [
    unique("extractors_calls_unique").on(
      table.readPrompt,
      table.readModel,
      table.checkPrompt,
      table.checkModel
    ),
  ]
);

const validEvidenceSpan =
  sql.raw(`(chunk_position IS NULL AND quote_start IS NULL AND quote_end IS NULL)
    OR (chunk_position IS NOT NULL AND chunk_position >= 0
      AND quote_start IS NOT NULL AND quote_start >= 0
      AND quote_end IS NOT NULL AND quote_end > quote_start)`);

/**
 * A memory (contract.ts `Memory`). Its lineage is the source it rests on
 * (`source:` and the source's key) or its writer (`writer:` and their
 * id); `lineage_order` orders a lineage's memories, the version number
 * for a source's, 0 for a writer's, then `row`. `value_key` is what a
 * newer memory of its lineage must match to end it (remember.ts
 * `valueKeyFor`): for an attribute, the value folded or the related
 * entity's id; filed under none, a SHA-256 of the statement folded, its
 * type, speaker and value, and the related entity's id.
 */
export const memories = sqliteTable(
  "memories",
  {
    row: integer().primaryKey({ autoIncrement: true }),
    id: text().notNull().unique(),
    entity: integer()
      .notNull()
      .references(() => entities.row),
    attribute: text(),
    object: integer().references(() => entities.row),
    value: text(),
    valueKey: text("value_key"),
    oneValue: integer("one_value", { mode: "boolean" }).notNull(),
    type: text().notNull(),
    statement: text().notNull(),
    quote: text(),
    /** Half-open UTF-16 offsets in the cited chunk body, when it holds the whole quote. */
    chunkPosition: integer("chunk_position"),
    quoteStart: integer("quote_start"),
    quoteEnd: integer("quote_end"),
    // The version it rests on, by its source's key and its number, and
    // its readers, by their set's key (`reader_sets.key`): never by a
    // row id, which SQLite may give to another version or group once
    // its row is deleted. A memory whose version or set is gone is read
    // by no one.
    source: text(),
    version: integer(),
    /** The SHA-256 of `source`, as the erasure ledger names it. */
    subject: text(),
    writer: text(),
    /**
     * The SHA-256 of the writer's lineage (`lineage`), as the erasure
     * ledger names a writer: how a read finds the writer's erasures, and a
     * replay what they covered (erasure.ts). Null for a source's memory.
     * Set by every add and restore.
     */
    writerSubject: text("writer_subject"),
    lineage: text().notNull(),
    lineageOrder: integer("lineage_order").notNull(),
    /** Whose word it is, as JSON (contract.ts `Speaker`). */
    speaker: text().notNull(),
    saidAt: integer("said_at"),
    validFrom: integer("valid_from"),
    validUntil: integer("valid_until"),
    learnedAt: integer("learned_at").notNull(),
    retiredAt: integer("retired_at"),
    /**
     * The change that retired it, as its caller named it
     * (contract.ts `RetireRequest.change`): what a repeat, by that caller
     * or another, is answered with, so only the one that retired it reads
     * as having done so. Null for one retired before it was kept.
     */
    retiredChange: text("retired_change"),
    readers: text().notNull(),
    /**
     * The calls that drew it from its source and checked it
     * (`extractors`), for a memory extraction drew; null for any other.
     * No read of memories returns it: an export carries it, for the
     * evaluation of extraction.
     */
    extractor: integer().references(() => extractors.row),
  },
  (table) => [
    check("memories_span", validEvidenceSpan),
    index("memories_entity_idx").on(
      table.entity,
      table.attribute,
      table.lineage
    ),
    index("memories_object_idx").on(table.object),
    // The relations between two given entities, and an entity's facts
    // (object null) apart from its relations: what recall's walk seeks
    // (recall-memories.ts), never reading a hub's relations whole. Added
    // by a later migration than the table's: a store made before it gains
    // it then.
    index("memories_entity_object_idx").on(table.entity, table.object),
    // A lineage's newer memories of the same value, for an attribute of
    // many values (memories.ts `newerSql`): one seek, never the lineage.
    index("memories_lineage_value_idx").on(
      table.entity,
      table.attribute,
      table.lineage,
      table.valueKey
    ),
    index("memories_version_idx").on(table.source, table.version),
    index("memories_readers_idx").on(table.readers),
    // A writer's memories learned before its erasure: what the erasure
    // deletes, a batch at a time (erasure.ts `eraseWriterBatch`).
    index("memories_writer_idx").on(table.writerSubject, table.learnedAt),
    // A withdrawal finds candidate audiences before resolving aliases.
    // The subject and any relation target can differ across those copies.
    index("memories_writer_copy_idx")
      .on(
        table.writerSubject,
        table.attribute,
        sql`(CASE WHEN one_value=0 AND object IS NULL THEN value_key WHEN attribute IS NULL THEN substr(value_key,1,65) END)`
      )
      .where(sql`writer_subject IS NOT NULL AND retired_at IS NULL`),
    // The memories in a person's word: what a person's erasure hides
    // (people.ts `applyPerson`), and the people a replay hashes, a seek.
    index("memories_speaker_idx")
      .on(sql`(speaker ->> 'person')`)
      .where(sql`speaker ->> 'kind' = 'internal'`),
  ]
);

/**
 * A name or an exact identifier of an entity, as one memory gave it:
 * visible only to those who may read that memory, and gone with it.
 * `folded` is what a find compares: the name folded as search folds
 * words, an email lowercased, a reference as written.
 */
export const entityNames = sqliteTable(
  "entity_names",
  {
    entity: integer()
      .notNull()
      .references(() => entities.row),
    memory: integer()
      .notNull()
      .references(() => memories.row),
    type: text({ enum: ["name", "email", "ref"] }).notNull(),
    value: text().notNull(),
    folded: text().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.entity, table.memory, table.type, table.folded],
    }),
    index("entity_names_folded_idx").on(table.type, table.folded, table.entity),
    // An entity's names of one type (its earliest name): without it the
    // planner seeks by type alone, every name. Memory order lets identity
    // stop at the first visible witness for each folded key.
    index("entity_names_entity_idx").on(
      table.entity,
      table.type,
      table.folded,
      table.memory
    ),
    index("entity_names_memory_idx").on(table.memory),
  ]
);

/**
 * The entity a person's own store's person is (contract.ts "The store's
 * own entity"): one row at most, made by the first add naming it `own`,
 * never an entity a name or an identifier found. Deleting memories never deletes
 * it (forget.ts); erasing the store whole does. Empty in the shared store.
 */
export const ownEntity = sqliteTable(
  "own_entity",
  {
    id: integer().primaryKey(),
    entity: integer()
      .notNull()
      .references(() => entities.row),
  },
  () => [check("own_entity_one", sql.raw("id = 1"))]
);

/**
 * A person's confirmation of a memory, as their own word, over the
 * memories (`memory_confirmed_over`) that said something else then: seen
 * only by readers who may read the memory and each of those.
 */
export const memoryConfirmations = sqliteTable(
  "memory_confirmations",
  {
    row: integer().primaryKey({ autoIncrement: true }),
    memory: integer()
      .notNull()
      .references(() => memories.row),
    person: text().notNull(),
    at: integer().notNull(),
  },
  (table) => [
    index("memory_confirmations_memory_idx").on(table.memory),
    // A person's confirmations: what their erasure takes them off.
    index("memory_confirmations_person_idx").on(table.person),
  ]
);

/** A memory a confirmation was made over. */
export const memoryConfirmedOver = sqliteTable(
  "memory_confirmed_over",
  {
    confirmation: integer()
      .notNull()
      .references(() => memoryConfirmations.row),
    memory: integer()
      .notNull()
      .references(() => memories.row),
  },
  (table) => [
    primaryKey({ columns: [table.confirmation, table.memory] }),
    index("memory_confirmed_over_memory_idx").on(table.memory),
  ]
);

/**
 * A memory its writer said replaces another of theirs (contract.ts
 * `NewMemory.replaces`): `replaced` ends from `memory`'s start, for a
 * reader who may read `memory`, whether `memory` is retired or not, until
 * an undo of `memory`'s save (`undoneAt`, contract.ts `RetireRequest.undo`)
 * (memories.ts `newerSql`). Goes with either memory when it is deleted,
 * and never otherwise.
 */
export const memoryReplacements = sqliteTable(
  "memory_replacements",
  {
    memory: integer()
      .notNull()
      .references(() => memories.row, { onDelete: "cascade" }),
    replaced: integer()
      .notNull()
      .references(() => memories.row, { onDelete: "cascade" }),
    /** When an undo of `memory` (`retireMemory`) ended the replacement, in milliseconds: null while it stands. */
    undoneAt: integer("undone_at"),
  },
  (table) => [
    primaryKey({ columns: [table.memory, table.replaced] }),
    index("memory_replacements_replaced_idx").on(table.replaced),
  ]
);

/**
 * A version of a source fully extracted (contract.ts `extracted`): every
 * memory of its source's lineage from an earlier version ends at `at`,
 * for readers of both the add that marked it and this version. Deleted
 * with the version.
 */
export const memoryExtractions = sqliteTable(
  "memory_extractions",
  {
    source: text().notNull(),
    version: integer().notNull(),
    /** The SHA-256 of `source`, as `memories.subject`. */
    subject: text().notNull(),
    lineage: text().notNull(),
    at: integer().notNull(),
    /** The add's readers, by their set's key: only they, of the version's, see it end what came before. */
    readers: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.version, table.readers] }),
    index("memory_extractions_lineage_idx").on(table.lineage, table.version),
    index("memory_extractions_readers_idx").on(table.readers),
  ]
);

/**
 * An add of memories, by the SHA-256 of its change key (no plain key is
 * kept), with the SHA-256 of what it added and what it answered (ids
 * only): the same change again answers the same.
 */
export const memoryChanges = sqliteTable("memory_changes", {
  key: text().primaryKey(),
  hash: text().notNull(),
  answer: text().notNull(),
});

/**
 * A memory a writer's erasure hides that failed to delete, and how often
 * (erasure.ts `eraseWriterBatch`): it goes behind the others, so a
 * batch's worth that keep failing never holds the rest back. Deleted with
 * the memory. By the memory's row, which is never used again
 * (`AUTOINCREMENT`).
 */
export const memoryEraseFailures = sqliteTable(
  "memory_erase_failures",
  {
    memory: integer().primaryKey(),
    failures: integer().notNull(),
  },
  // Those that failed least often first, a batch's worth: a seek.
  (table) => [
    index("memory_erase_failures_order_idx").on(table.failures, table.memory),
  ]
);

/**
 * The latest moment the store stamped a write of memories with (memories.ts
 * `stampWrite`): every later write is stamped after it, and a read is
 * given no moment before it. One row; never lowered, a deletion included.
 */
export const memoryStamps = sqliteTable(
  "memory_stamps",
  {
    id: integer().primaryKey(),
    latest: integer().notNull(),
  },
  () => [check("memory_stamps_one", sql.raw("id = 1"))]
);

// Quotes against the current version (quotes.ts). A memory resting on a
// version before its source's current one is out when the current
// version's text no longer holds its quote, word for word; judged in the
// transaction that changes either, never on the queue. Neither table holds
// content, and both go with their memory (`ON DELETE CASCADE`). So a
// migration that makes `memories` anew (copy, drop, rename, as migration
// 0016 makes `erasures`) fires that cascade and wipes every out and in
// row: it must also set every `current_versions.judged_row` to null and
// delete every `memory_judging_places` row, so each source is judged again
// in full by the catch-up (catch-up.ts), from its first memory, rather
// than its out memories reading in.

/**
 * A memory that is out: resting on a version before its source's current
 * one, whose text lacks its quote. Read as ended at the current version's
 * add (memories.ts `endedAtSql`), while that version is the one judged
 * (`current_versions.judged_row`). `pair` is the first two words of its
 * quote, folded (the one word of a quote of one; null for a quote of
 * none): how a later version's add finds the out memories whose quote may
 * be back, by its own text's words, never by reading them all.
 */
export const memoryOuts = sqliteTable(
  "memory_outs",
  {
    memory: integer()
      .primaryKey()
      .references(() => memories.row, { onDelete: "cascade" }),
    source: text().notNull(),
    pair: text(),
  },
  (table) => [index("memory_outs_pair_idx").on(table.source, table.pair)]
);

/**
 * A memory resting on a version before its source's current one, whose
 * text holds its quote: what the next version's add judges, without
 * stepping over the source's out memories. Never read by a read.
 */
export const memoryIns = sqliteTable(
  "memory_ins",
  {
    memory: integer()
      .primaryKey()
      .references(() => memories.row, { onDelete: "cascade" }),
    /** The same quote located on the current version, for the next extraction. */
    chunkPosition: integer("chunk_position"),
    quoteStart: integer("quote_start"),
    quoteEnd: integer("quote_end"),
    source: text().notNull(),
  },
  (table) => [
    check("memory_ins_span", validEvidenceSpan),
    index("memory_ins_source_idx").on(table.source),
  ]
);

/**
 * The catch-up's state (catch-up.ts), one row, none before its first
 * tick: `through`, the highest memory (`memories.row`) up to which every
 * memory is judged, rests on its source's current version or on none, or
 * belongs to a source not judged (so its source's pass judges it); and
 * `turn`, the source whose pass was served last, so the next turn goes to
 * the next unjudged source after it (null when none is left, and when its
 * pointer goes). `through` moves on by the catch-up's
 * scan, or by an add when no memory lies between it and the add's first.
 */
export const memoryJudging = sqliteTable(
  "memory_judging",
  {
    id: integer().primaryKey(),
    through: integer().notNull(),
    // Null once its pointer goes (an erasure, a removal): no plain key
    // outlives what it named.
    turn: text().references(() => currentVersions.source, {
      onDelete: "set null",
    }),
  },
  () => [check("memory_judging_one", sql.raw("id = 1"))]
);

/**
 * Where an unjudged source's pass of the catch-up stopped: against the
 * version at `version_row` (a place for another version starts over),
 * after the memory of version `after_version` and row `after_row`, in
 * that order. Gone with the source's pointer, and once its pass ends.
 */
export const memoryJudgingPlaces = sqliteTable("memory_judging_places", {
  source: text()
    .primaryKey()
    .references(() => currentVersions.source, { onDelete: "cascade" }),
  versionRow: integer("version_row").notNull(),
  afterVersion: integer("after_version").notNull(),
  afterRow: integer("after_row").notNull(),
});

// A person's erasure in the shared store (erasure.ts `erasePersonShared`):
// what the store derived about a person, and what is in their own word,
// goes; the sources stay.

/**
 * What a person's erasure closed (people.ts): each identifier the host gave
 * as theirs, by the SHA-256 of `identifier:<type>:<folded>`, and each
 * entity that was theirs, by `entity:<id>`. Closed, it is left out of every
 * write, for good: an admin releasing the address in core doesn't reopen
 * it here.
 */
export const personErasureSubjects = sqliteTable(
  "person_erasure_subjects",
  {
    subject: text().primaryKey(),
    /** The erasure that closed it (`erasures.key`). */
    erasure: text().notNull(),
  },
  (table) => [index("person_erasure_subjects_erasure_idx").on(table.erasure)]
);

/**
 * A card of kind `person` the export of a restore gives, with an
 * identifier of it (restore.ts `checkPart`): its id, and the identifier's
 * SHA-256 as an erasure closes it (people.ts), never the identifier. So a
 * person's erasure while the restore is not through (failed, to start
 * again) takes their card by its id, though the store holds the lines
 * with their address yet (people.ts `applyPerson`), and it deletes the rows
 * of their identifiers. Written by the restore's check, again on every
 * start (the same rows). All gone once the restore is done; given up, those
 * of a card the store holds nothing of go, and the rest stay as long as
 * their card (forget.ts) or until an erasure takes it.
 */
export const restoreCards = sqliteTable(
  "restore_cards",
  {
    subject: text().notNull(),
    entity: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.subject, table.entity] }),
    // By the card: when it goes (forget.ts), when an erasure takes it, and
    // when a restore is given up.
    index("restore_cards_entity_idx").on(table.entity),
  ]
);

/**
 * A memory a person's erasure hides until the tick deletes it (memories.ts
 * `unerasedSql`): every statement that reads, counts, links or exports a
 * memory leaves it out. Gone with the memory.
 */
export const personErasureMemories = sqliteTable("person_erasure_memories", {
  memory: integer()
    .primaryKey()
    .references(() => memories.row, { onDelete: "cascade" }),
  /** The erasure that hid it (`erasures.key`). */
  erasure: text().notNull(),
});

/**
 * What happened, as small records (events.ts): a team, a kind of step, the
 * item it was on, when, and a tag of who took it that only the host can
 * compute. Never a person's name or ID, and never read: no member of the
 * contract answers a row of it, so recall, exports and restores never
 * hold one. Each is deleted once it is older than `eventsKeptMs`, or when
 * its tag's person is erased (erasure.ts `erasePersonShared`, events.ts
 * `eraseEventsIn`).
 */
export const events = sqliteTable(
  "events",
  {
    row: integer().primaryKey({ autoIncrement: true }),
    /** The host's key for the event and its team: one row a pair. */
    key: text().notNull(),
    /** The team's group, as the host names it. */
    team: text().notNull(),
    step: text().notNull(),
    /**
     * The system the step was in: its connector, as the host's catalog
     * names it (GRA-1764), so a step that writes into another system than
     * the one before it shows as data copied between them. Every add
     * names one: those kept before it did are deleted (migration 0034).
     */
    system: text(),
    /** Whether the step changed something in its system: null with `system`. */
    writes: integer({ mode: "boolean" }),
    /** A MAC of the item's ID, in hex; null when it was on none. */
    item: text(),
    /**
     * A MAC of who took the step and the team, in hex, by the host's key:
     * the same person's in one team alike, in two teams apart.
     */
    who: text().notNull(),
    /**
     * When it happened, in milliseconds, rounded down to the hour: never
     * later than when it was kept.
     */
    at: integer().notNull(),
  },
  (table) => [
    uniqueIndex("events_key_team_idx").on(table.key, table.team),
    // Expiry deletes by age.
    index("events_at_idx").on(table.at),
    // A person's erasure deletes by their tags.
    index("events_who_idx").on(table.who),
    // Routines read each person's steps in a team in order
    // (routines-observed.ts).
    index("events_trail_idx").on(table.team, table.who, table.at, table.row),
  ]
);

/**
 * A late drain cannot bring events back after erasure. Person tags are
 * hex MACs kept for `eventsKeptMs` after closure. Retired teams use
 * `group:` followed by the team principal and stay closed across key changes.
 */
export const closedEventTags = sqliteTable(
  "closed_event_tags",
  {
    who: text().primaryKey(),
    /** Closure time in milliseconds, or Number.MAX_SAFE_INTEGER for a permanent tag. */
    at: integer().notNull(),
  },
  (table) => [index("closed_event_tags_at_idx").on(table.at)]
);

/**
 * The events a person's erasure in the shared store erased (erasure.ts
 * `erasePersonShared`): each of their tags, and the host's key they were
 * made under, by the erasure (`erasures.key`). Its ledger entry's body is
 * written from these, so a replay after a restore of the store's storage
 * erases their events again (events.ts `eraseEventsIn`). Kept only until
 * that entry is written (erasure.ts `confirm`), and never by a replay,
 * whose entry already holds them. Opaque without the host's key.
 */
export const personErasureEvents = sqliteTable(
  "person_erasure_events",
  {
    erasure: text().notNull(),
    who: text().notNull(),
    keyId: text("key_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.erasure, table.who] })]
);

/**
 * Which of the host's keys the events' tags and keys are made with, by an
 * id of it the host gives (a MAC of a fixed label under it), never the
 * key: one row. A call under another id finds tags no erasure could
 * compute again, so it first deletes every event and closed person tag
 * (events.ts `underKey`).
 */
export const eventKey = sqliteTable(
  "event_key",
  {
    row: integer().primaryKey(),
    id: text().notNull(),
  },
  (table) => [check("event_key_one_row", sql`${table.row} = 1`)]
);

/**
 * A skill drafted for the person whose own store this is, from sources of
 * theirs that keep ending the same way (skill-proposals.ts), under the
 * host's key for what they have in common. Open, it holds the draft and
 * the versions it rests on, and is listed only while every one of them is
 * still current and readable by its person; an erasure of one of them
 * deletes it. Once settled (accepted or dismissed: nothing tells them
 * apart) it keeps its key alone, so the
 * same key is never drafted again, and nothing in it says what it was
 * drawn from or what became of it. A decline keeps a distinct key per
 * workflow version, evidence hash and prompt hash, with the same erasure
 * links as a draft. Only in a person's own store.
 */
export const skillProposals = sqliteTable("skill_proposals", {
  key: text().primaryKey(),
  state: text({ enum: ["open", "settled", "declined"] }).notNull(),
  /** The draft, null after settlement or for a declined set of examples. */
  text: text(),
  /** The versions it rests on, as JSON `[{ source, version }]`; null once settled. */
  restsOn: text("rests_on"),
  draftedAt: integer("drafted_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Each source a draft or decline rests on (skill-proposals.ts), by the
 * proposal's key: written as the proposal is saved, from what it rests
 * on, in the same transaction, and nowhere else. An erasure of a source
 * finds by it the proposals that rest on it and deletes them with these
 * rows (erasure.ts `apply`); settling a proposal deletes its rows. Only in
 * a person's own store.
 */
export const proposalSources = sqliteTable(
  "proposal_sources",
  {
    source: text().notNull(),
    proposal: text().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.proposal] }),
    index("proposal_sources_proposal_idx").on(table.proposal),
  ]
);

/** Only current cards. A null title awaits its first read from the source file. */
export const skillCards = sqliteTable(
  "skill_cards",
  {
    versionRow: integer("version_row")
      .primaryKey()
      .references(() => sourceVersions.row, { onDelete: "cascade" }),
    source: text()
      .notNull()
      .unique()
      .references(() => currentVersions.source, { onDelete: "cascade" }),
    addedAt: integer("added_at").notNull(),
    title: text(),
    summary: text(),
    triggers: text(),
    tools: text(),
    tags: text(),
    requirements: text(),
    home: text(),
    model: text(),
    vector: blob(),
    inverseLength: real("inverse_length"),
  },
  (table) => [
    index("skill_cards_page_idx").on(table.addedAt, table.source),
    index("skill_cards_title_idx").on(table.title),
  ]
);

/** The packed scan and per-memory rescore data are derived, never exported. */
export const memoryVectorBlocks = sqliteTable(
  "memory_vector_blocks",
  {
    id: integer().primaryKey(),
    model: integer()
      .notNull()
      .references(() => vectorModels.id),
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id),
    memories: blob({ mode: "buffer" }).notNull(),
    bits: blob({ mode: "buffer" }).notNull(),
  },
  (table) => [
    index("memory_vector_blocks_group_idx").on(table.readerSet, table.model),
  ]
);

export const memoryVectorCodes = sqliteTable(
  "memory_vector_codes",
  {
    memory: integer()
      .notNull()
      .references(() => memories.row),
    model: integer()
      .notNull()
      .references(() => vectorModels.id),
    readerSet: integer("reader_set")
      .notNull()
      .references(() => readerSets.id),
    hash: text().notNull(),
    bits: blob({ mode: "buffer" }).notNull(),
    fine: blob({ mode: "buffer" }).notNull(),
    inverseLength: real("inverse_length").notNull(),
    block: integer().references(() => memoryVectorBlocks.id),
  },
  (table) => [
    primaryKey({ columns: [table.memory, table.model] }),
    index("memory_vector_codes_group_idx").on(
      table.readerSet,
      table.model,
      table.block
    ),
    index("memory_vector_codes_block_idx").on(table.block),
    index("memory_vector_codes_reuse_idx").on(
      table.model,
      table.readerSet,
      table.hash
    ),
  ]
);

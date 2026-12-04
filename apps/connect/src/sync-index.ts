import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { DurableObject } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { z } from "zod";

import migrations from "./db/sync-index/migrations/migrations.js";
import {
  checkpoints,
  records,
  staged,
  stagedRecords,
  state,
  tombstones,
} from "./db/sync-index/schema.ts";

// One sync source's index: a connection, one of its connector's syncs
// (its feed) and a place in it. A sync reads a page of records from a
// stream's checkpoint; connect stages the page here, which diffs it
// against what core has, tells core what changed in one event, and
// commits the page once core took it. Connect keeps ids and hashes,
// never the records.
//
// What the caller must do:
//
// - Pass `from`, the checkpoint a page was read from, as `checkpoint()`
//   answered it; never stage a page whose checkpoint was cached across a
//   commit.
// - Run one sync and the drain of deletions per source at a time: they
//   share the one staged page.
// - Commit a page only once the consumer has durably taken its event; the
//   consumer drops a page whose sequence is older than one it took of the
//   same source.
// - Hash only a record's stable fields (`recordHash`), or every listing
//   reports it changed.
// - Read a listing as a consistent snapshot or in the order of a stable
//   key; otherwise take the changes since the listing began before its
//   last page commits, or a record moved past the listing is deleted.
// - Decide what an empty listing means (`commit`'s `emptyListing`).
// - On a disconnect, a place removed and a person's erasure: stop the
//   source first, then `erase()` the index of each of its (connection,
//   feed, place), keeping the sources somewhere they can be listed, with
//   one audit event per erase.
//
// The ways it can fail, and how each is closed:
//
// - The index running ahead of core. A page changes nothing until it is
//   committed, which the caller does once core took the page's event; a
//   staged page that never is (the event failed, connect stopped) is
//   replaced by the next stage, so core is told of it again. Were the
//   index to move first, a deletion core never heard of would be lost
//   for good: the record would be gone from both sides of the next diff.
// - A page read from a checkpoint the stream has moved past (a retried
//   step, two syncs of one source). Applied, a listing's last page read
//   again after the listing finished would open a listing and finish it
//   at once, deleting all but itself, and an old changes page would move
//   the checkpoint back. Each page names the checkpoint it was read from;
//   unless that is the stream's stored one, it is stale, at stage and
//   again in the commit's transaction. Only a listing may start from
//   none: its first page, or, under way, its restart.
// - A commit landing twice, or late. Only the staged page commits; the
//   page committed last is kept, so the same commit sent again is
//   answered as made and changes nothing; any other page is stale. The
//   check and the write are one synchronous transaction.
// - Pages taken out of order. A replaced page's event may reach the
//   consumer after a newer page's; each page carries a sequence that only
//   grows, so the consumer keeps the newer.
// - A listing finished early. Only a listing's last page, committed, ends
//   it; a failed page is never committed, and a restart opens a new
//   listing, keeping what the old one saw until the new one finishes.
//   Finishing turns every record of an older generation into a tombstone,
//   in the same transaction as the page.
// - An empty listing. A vendor's outage or a broken token can answer an
//   empty listing as readily as a place that was really emptied, and
//   finishing it would delete everything the source brought. A listing
//   that saw no record while the index holds some finishes only when the
//   caller says it is real; otherwise the commit answers `empty` and
//   changes nothing, for the caller to decide and audit.
// - A record without a hash. Refused with its page: a null hash marks a
//   deletion in the staged page, and only the object writes one.
// - Dying half-way. Each commit is one transaction: after a restart the
//   index is as before it, the page still staged, or as after it.
// - Size. A listing may see some 200,000 ids: none is ever loaded at once.
//   A page is diffed in SQL against the ids it names, a finished listing
//   tombstones in two statements, and deletions go out in pages of
//   `deletionsPerPage`.

/** A sync's two streams: the changes since its checkpoint, and a full listing. */
export type IndexStream = "changes" | "listing";

/** A record's hash, as `recordHash` writes it. */
const hashSchema = z.string().regex(/^[\da-f]{64}$/u);

const indexedRecordSchema = z.strictObject({
  id: z.string().min(1),
  hash: hashSchema,
});

/** A record as the index knows it: its id and the hash of it (`recordHash`). */
export type IndexedRecord = z.infer<typeof indexedRecordSchema>;

/**
 * One page a sync read: the stream, the checkpoint it was read from (null
 * for the stream's start), its records as ids and hashes, the ids the
 * vendor said were deleted, the checkpoint it leads to (null for none),
 * and whether the stream has more, which it can only with a checkpoint to
 * read on from. An id both among the records and deleted is deleted.
 */
const indexPageSchema = z
  .strictObject({
    stream: z.enum(["changes", "listing"]),
    from: z.string().min(1).nullable(),
    records: z.array(indexedRecordSchema),
    deleted: z.array(z.string().min(1)),
    checkpoint: z.string().min(1).nullable(),
    hasMore: z.boolean(),
  })
  .refine((page) => !page.hasMore || page.checkpoint !== null, {
    message: "A page with more after it names the checkpoint to read on from",
  });

export type IndexPage = z.infer<typeof indexPageSchema>;

/**
 * A staged page: its id, to commit it with; its sequence, higher than any
 * page's before it; and what core is to be told of it, the ids it adds or
 * changes and the ids it deletes. Or `stale`, read from a checkpoint the
 * stream is no longer at, and nothing staged.
 */
export type StageOutcome =
  | {
      outcome: "staged";
      pageId: string;
      sequence: number;
      changed: string[];
      deleted: string[];
    }
  | { outcome: "stale" };

/** A staged page of deletions a finished listing found. */
export interface DeletionPage {
  pageId: string;
  sequence: number;
  deleted: string[];
}

/**
 * What a commit did: committed the staged page, found it committed
 * already (the same commit again), refused a page that isn't staged or
 * was read from a checkpoint the stream is no longer at, or left an empty
 * listing unfinished, the page still staged (`emptyListing`).
 */
export type CommitOutcome = "committed" | "replayed" | "stale" | "empty";

/**
 * How to commit: `emptyListing: "real"` finishes a listing that saw no
 * record though the index holds some, deleting them all.
 */
export interface CommitOptions {
  emptyListing?: "real";
}

/** A sync source: a connection, one of its connector's syncs, and a place in it. */
export interface IndexSource {
  connectionId: string;
  feed: string;
  place: string;
}

/** How many deletions one page carries. */
export const deletionsPerPage = 100;

/** A record's hash: the SHA-256 of its canonical JSON, in hex. */
export const recordHash = async (record: Json): Promise<string> =>
  await sha256Hex(canonicalJson(record));

type Db = DrizzleSqliteDODatabase;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const noState = { generation: 0, seen: 0, sequence: 0, committed: null };

/** The index's one row, or how an index nothing was staged in starts. */
const stateOf = (tx: Tx): typeof state.$inferSelect =>
  tx.select().from(state).where(eq(state.id, 1)).get() ?? { id: 1, ...noState };

/** Where `stream` reads on from; null for its start. */
const checkpointOf = (tx: Tx, stream: IndexStream): string | null =>
  tx
    .select({ checkpoint: checkpoints.checkpoint })
    .from(checkpoints)
    .where(eq(checkpoints.stream, stream))
    .get()?.checkpoint ?? null;

/**
 * Whether a page of `stream` read from `from` reads on from where the
 * stream is. A listing may also start over from none, under way or not.
 */
const readsOn = (tx: Tx, stream: IndexStream, from: string | null): boolean =>
  (stream === "listing" && from === null) || from === checkpointOf(tx, stream);

/** Takes the next page sequence. */
const nextSequence = (tx: Tx): number => {
  const sequence = stateOf(tx).sequence + 1;
  tx.insert(state)
    .values({ id: 1, ...noState, sequence })
    .onConflictDoUpdate({ target: state.id, set: { sequence } })
    .run();
  return sequence;
};

/** Stages `page`, dropping the page staged before and its records. */
const replaceStaged = (tx: Tx, page: typeof staged.$inferInsert): void => {
  tx.delete(staged).run();
  tx.delete(stagedRecords).run();
  tx.insert(staged).values(page).run();
};

/**
 * Applies the staged page's records at `generation`: each it has, added or
 * changed and seen by it (no longer a tombstone), each it deletes, gone.
 */
const applyRecords = (tx: Tx, generation: number): void => {
  tx.run(sql`
    INSERT INTO ${records} (id, hash, generation)
    SELECT id, hash, ${generation} FROM ${stagedRecords}
    WHERE hash IS NOT NULL
    ON CONFLICT (id) DO UPDATE SET
      hash = excluded.hash, generation = excluded.generation`);
  tx.run(sql`
    DELETE FROM ${tombstones}
    WHERE id IN (SELECT id FROM ${stagedRecords} WHERE hash IS NOT NULL)`);
  tx.run(sql`
    DELETE FROM ${records}
    WHERE id IN (SELECT id FROM ${stagedRecords} WHERE hash IS NULL)`);
};

/** Turns every record a listing of `generation` didn't see into a tombstone. */
const tombstoneUnseen = (tx: Tx, generation: number): void => {
  tx.run(sql`
    INSERT INTO ${tombstones} (id)
    SELECT id FROM ${records} WHERE generation < ${generation}
    ON CONFLICT (id) DO NOTHING`);
  tx.run(sql`DELETE FROM ${records} WHERE generation < ${generation}`);
};

/** How many records the staged page has (its deletions aside). */
const stagedCount = (tx: Tx): number =>
  tx.get<{ count: number }>(
    sql`SELECT count(*) AS count FROM ${stagedRecords} WHERE hash IS NOT NULL`
  )?.count ?? 0;

/** Whether the index holds a record older than `generation`. */
const holdsOlder = (tx: Tx, generation: number): boolean =>
  tx.get(
    sql`SELECT 1 FROM ${records} WHERE generation < ${generation} LIMIT 1`
  ) !== undefined;

/** Commits a staged records page; `empty` when it would finish an empty listing unasked. */
const commitRecords = (
  tx: Tx,
  page: typeof staged.$inferSelect & { stream: IndexStream },
  options: CommitOptions
): "committed" | "empty" => {
  const current = stateOf(tx);
  let { generation, seen } = current;
  if (page.stream === "listing" && page.from === null) {
    generation += 1;
    seen = 0;
  }
  const finishes = page.stream === "listing" && !page.hasMore;
  if (page.stream === "listing") {
    seen += stagedCount(tx);
  }
  if (
    finishes &&
    seen === 0 &&
    options.emptyListing !== "real" &&
    holdsOlder(tx, generation)
  ) {
    return "empty";
  }
  applyRecords(tx, generation);
  if (finishes) {
    tombstoneUnseen(tx, generation);
  }
  if (finishes || page.checkpoint === null) {
    tx.delete(checkpoints).where(eq(checkpoints.stream, page.stream)).run();
  } else {
    tx.insert(checkpoints)
      .values({ stream: page.stream, checkpoint: page.checkpoint })
      .onConflictDoUpdate({
        target: checkpoints.stream,
        set: { checkpoint: page.checkpoint },
      })
      .run();
  }
  tx.update(state).set({ generation, seen }).where(eq(state.id, 1)).run();
  return "committed";
};

/** One sync source's index of what core has of it. */
export class SyncIndex extends DurableObject<Env> {
  readonly #db: Db = drizzle(this.ctx.storage);
  /** Whether its schema is current; not after `erase`, which drops it. */
  #migrated = false;

  /** The index, its schema brought up to date on first use. */
  async #open(): Promise<Db> {
    if (!this.#migrated) {
      await migrate(this.#db, migrations);
      this.#migrated = true;
    }
    return this.#db;
  }

  /** Where `stream` reads on from; null to read from its start. */
  async checkpoint(stream: IndexStream): Promise<string | null> {
    const db = await this.#open();
    return db.transaction((tx) => checkpointOf(tx, stream));
  }

  /**
   * Diffs `page` against the index and stages it, in place of any page
   * staged before: the index changes only when it is committed. A page
   * read from a checkpoint the stream is no longer at is stale, and
   * nothing is staged.
   */
  async stage(page: IndexPage): Promise<StageOutcome> {
    const parsed = indexPageSchema.safeParse(page);
    if (!parsed.success) {
      throw new TypeError(`Not a page of records: ${parsed.error.message}`);
    }
    const valid = parsed.data;
    const db = await this.#open();
    return db.transaction((tx) => {
      if (!readsOn(tx, valid.stream, valid.from)) {
        return { outcome: "stale" };
      }
      const pageId = crypto.randomUUID();
      const sequence = nextSequence(tx);
      replaceStaged(tx, {
        pageId,
        sequence,
        stream: valid.stream,
        from: valid.from,
        checkpoint: valid.checkpoint,
        hasMore: valid.hasMore,
      });
      // The last of an id the page names twice counts; a deletion over
      // all.
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT json_extract(value, '$.id'), json_extract(value, '$.hash')
        FROM json_each(${JSON.stringify(valid.records)}) WHERE true
        ON CONFLICT (id) DO UPDATE SET hash = excluded.hash`);
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT value, NULL FROM json_each(${JSON.stringify(valid.deleted)})
        WHERE true
        ON CONFLICT (id) DO UPDATE SET hash = NULL`);
      const changed = tx
        .all<{ id: string }>(
          sql`
          SELECT s.id FROM ${stagedRecords} s
          LEFT JOIN ${records} r ON r.id = s.id
          WHERE s.hash IS NOT NULL AND (r.hash IS NULL OR r.hash <> s.hash)
          ORDER BY s.id`
        )
        .map(({ id }) => id);
      // Only what core has: an id it was never told of, it needn't forget.
      const deleted = tx
        .all<{ id: string }>(
          sql`
          SELECT s.id FROM ${stagedRecords} s
          JOIN ${records} r ON r.id = s.id
          WHERE s.hash IS NULL
          ORDER BY s.id`
        )
        .map(({ id }) => id);
      return { outcome: "staged", pageId, sequence, changed, deleted };
    });
  }

  /**
   * Stages the next page of deletions a finished listing found, in place
   * of any page staged before; null when there are none. They leave the
   * index only when it is committed.
   */
  async nextDeletions(): Promise<DeletionPage | null> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (
        tx.select({ id: tombstones.id }).from(tombstones).get() === undefined
      ) {
        return null;
      }
      const pageId = crypto.randomUUID();
      const sequence = nextSequence(tx);
      replaceStaged(tx, {
        pageId,
        sequence,
        stream: "deletions",
        from: null,
        checkpoint: null,
        hasMore: false,
      });
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT id, NULL FROM ${tombstones}
        ORDER BY id LIMIT ${deletionsPerPage}`);
      const deleted = tx
        .select({ id: stagedRecords.id })
        .from(stagedRecords)
        .orderBy(stagedRecords.id)
        .all()
        .map(({ id }) => id);
      return { pageId, sequence, deleted };
    });
  }

  /**
   * Commits the staged page `pageId`: moves the index and the stream's
   * checkpoint, and, for a listing's last page, tombstones what the
   * listing didn't see. The same page again changes nothing; a page that
   * isn't staged, or no longer reads on from where its stream is, is
   * stale; a listing that saw nothing is left unfinished (`empty`) unless
   * `options.emptyListing` says it is real.
   */
  async commit(
    pageId: string,
    options: CommitOptions = {}
  ): Promise<CommitOutcome> {
    const db = await this.#open();
    return db.transaction((tx) => {
      const page = tx
        .select()
        .from(staged)
        .where(eq(staged.pageId, pageId))
        .get();
      if (page === undefined) {
        return stateOf(tx).committed === pageId ? "replayed" : "stale";
      }
      if (page.stream === "deletions") {
        tx.run(
          sql`DELETE FROM ${tombstones} WHERE id IN (SELECT id FROM ${stagedRecords})`
        );
      } else {
        const { stream } = page;
        if (!readsOn(tx, stream, page.from)) {
          return "stale";
        }
        if (commitRecords(tx, { ...page, stream }, options) === "empty") {
          return "empty";
        }
      }
      tx.delete(staged).run();
      tx.delete(stagedRecords).run();
      tx.update(state).set({ committed: pageId }).where(eq(state.id, 1)).run();
      return "committed";
    });
  }

  /**
   * Deletes everything the index holds, its schema too. The caller stops
   * the source first: a sync that asks `checkpoint()` after the erase
   * starts the source over. A page read before it is stale (its stream's
   * checkpoint is none again, and only a listing's first page reads from
   * none). Its page sequence starts over: the consumer forgets the
   * source's too.
   */
  async erase(): Promise<void> {
    this.#migrated = false;
    await this.ctx.storage.deleteAll();
  }
}

/**
 * The namespace to get an index from, in the EU unless turned off, as the
 * clock's (src/clock.ts).
 */
const indexNamespace = (
  env: Pick<Env, "SYNC_INDEX" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectNamespace<SyncIndex> =>
  env.DURABLE_OBJECT_JURISDICTION === "none"
    ? env.SYNC_INDEX
    : env.SYNC_INDEX.jurisdiction("eu");

/** The index of `source`, by its connection, feed and place. */
export const syncIndex = (
  env: Pick<Env, "SYNC_INDEX" | "DURABLE_OBJECT_JURISDICTION">,
  source: IndexSource
): DurableObjectStub<SyncIndex> =>
  indexNamespace(env).getByName(
    JSON.stringify([source.connectionId, source.feed, source.place])
  );

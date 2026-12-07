import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { DurableObject } from "cloudflare:workers";
import { eq, inArray, is, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import migrations from "./db/sync-index/migrations/migrations.js";
import * as schema from "./db/sync-index/schema.ts";

const {
  checkpoints,
  erasedSources,
  listingCheckpoints,
  records,
  staged,
  stagedRecords,
  state,
  tombstones,
} = schema;

/**
 * Every table an erase empties: all the schema has but `state` and the
 * sources erased.
 */
const erasedTables = Object.values(schema).filter(
  (value) =>
    is(value, SQLiteTable) && value !== state && value !== erasedSources
);

// One sync source's index: a connection, one of its connector's syncs
// (its feed) and a place in it, for the event source that reads it there
// now (connect's `event_sources`, by its ID). A sync reads a page of
// records from a stream's checkpoint; connect stages the page here, which
// diffs it against what core has, tells core what changed in one event,
// and commits the page once core took it. Connect keeps ids and hashes,
// never the records.
//
// What the caller must do, beyond what the object enforces:
//
// - Read each page from where `checkpoint()` answers, and pass its
//   `from` and `after` with the page.
// - Run one sync and the drain of deletions per source at a time: they
//   share the one staged page, and each commit makes the other's page
//   stale.
// - Commit a page only once the consumer has durably taken its event; the
//   consumer drops a page whose sequence is older than one it took of the
//   same source. A page with nothing to tell (`changed` and `deleted` both
//   empty) may be committed without an event. A page the consumer won't
//   take in full is discarded (`discard`) before the caller lets go of
//   any more of it, so a commit that races the drop is refused.
// - Hash only a record's stable fields (`recordHash`), or every listing
//   reports it changed.
// - Read a listing as a consistent snapshot or in the order of a stable
//   key; otherwise a record that moves past the listing is deleted until
//   the changes read after it bring it back.
// - Read a listing's last page with the checkpoint its changes go on
//   from, taken from when the listing began, as a sync answers it
//   (runtime/connector's event.ts `sync`): committing that page moves the
//   changes stream there, in the same transaction. So a source's first
//   sync, one after an erase, and one whose changes checkpoint the vendor
//   can no longer read each list from none, and read their changes on
//   from where that listing ends, missing nothing changed while it went
//   on.
// - Pass the ids a page names as left out (`kept`): the index keeps each
//   it has as seen and unchanged, so a listing's end never deletes a
//   record the connector couldn't pass on.
// - Tell the index of a `restart` (`restart(at)`), with where the read
//   began: it gives up the listing under way and answers where the sync
//   stands since it last committed a page of changes: restarted for the
//   first time, again (the source then fails, once), or again after that
//   (`stillFailed`), which the caller bounds. The caller moves the mark
//   (`markRestart`) only once it has counted the failure, so a failure
//   never counted leaves the mark as it was. A listing that ends doesn't
//   count: its checkpoint, from when it began, may have expired by then,
//   and a restart on it would list again for ever.
// - On `cycle`, a listing whose page leads back to a checkpoint it
//   already reached, `abandonListing(at)` and alert: it would never end.
//   Both give up nothing and answer `stale` for a read the index moved
//   on from since it began (`standsAt`), so a read that outlived its
//   lease never undoes a newer one's listing.
// - Bound a listing's retries: a page that fails counts as a failed read
//   of its source (connect's events.ts), and once its source has failed
//   that often in a row that it alerts, `abandonListing(at)`.
// - Hand out the deletions a finished listing found (`nextDeletions`)
//   before reading on, and commit each page of them as any page, once the
//   consumer took its event.
// - Name the event source with every write (`IndexPage.source`,
//   `ReadPosition.source`), and `erase(source)` once the source ends (its
//   place no longer listened to, its connection disconnected, its owner
//   erased), before it is removed: its row is what lists the index to
//   erase until then (events.ts `stopSource`, person-erasure.ts).
//
// The ways it can fail, and how each is closed:
//
// - The index running ahead of core. A page changes nothing until it is
//   committed, which the caller does once core took the page's event; a
//   staged page that never is (the event failed, connect stopped) is
//   replaced by the next stage, so core is told of it again. Were the
//   index to move first, a deletion core never heard of would be lost
//   for good: the record would be gone from both sides of the next diff.
// - A page read before the index last moved (a retried step, two syncs of
//   one source, a page read before an erase). Applied, a listing's last
//   page read again after the listing finished would open a listing and
//   finish it at once, deleting all but itself; an old changes page would
//   move the checkpoint back; an old listing page would put old versions
//   over newer ones. Each page names the checkpoint it was read from and
//   the page committed last when it was read (`after`, a random ID, so a
//   vendor's cursor that repeats across listings, or a stream started
//   over, never matches an older read). Unless both are where the index
//   is, the page is stale, at stage and again in the commit's
//   transaction. A page of either stream reads from no checkpoint while
//   its stream has none; a listing's may also while one is under way,
//   which restarts it.
// - A listing putting an old version over a newer change. While a listing
//   is under way, a page of changes is refused (`listing`): the changes
//   checkpoint stays where it was, and what changed meanwhile is read
//   once the listing finished.
// - A listing that never finishes (a page that fails the same way each
//   time, maybe for the cursor it reads from), which holds the changes
//   back; erasing is no way out, as it forgets what core has without
//   telling core. `abandonListing(at)` drops the listing's checkpoint and
//   moves the page committed last on, so its late pages are stale and the
//   next listing starts from the start, with a fresh cursor: a listing
//   refused as `cycle`, and one whose source failed too often in a row
//   (the caller bounds it), are given up so; a `restart` gives the listing
//   up the same way. What it saw stays at its generation, as do the
//   changes read after it, and nothing is deleted; the next listing opens
//   a newer one and, finished, tombstones exactly what it didn't see,
//   whichever listing or change saw it before.
// - A commit landing twice, or late. Only the staged page commits; the
//   page committed last is kept, so the same commit sent again is
//   answered as made and changes nothing; any other page is stale. The
//   check and the write are one synchronous transaction.
// - A commit lost after core took its event. The page is staged again and
//   core told again, which it takes as the same; but should the vendor
//   revert the record meanwhile, the index still holds the version before
//   and reports no change: core keeps the reverted-from version until the
//   record changes again.
// - Pages taken out of order. A replaced page's event may reach the
//   consumer after a newer page's; each page carries a sequence that only
//   grows, an erase included, so the consumer keeps the newer.
// - A listing that goes round. A page with more after it that leads to
//   a checkpoint its listing already reached would read the same pages
//   for ever, holding the changes back: the index keeps the SHA-256 of
//   each checkpoint the listing under way reached (one row a page, some
//   2,000 for 200,000 records), and refuses such a page (`cycle`).
// - A listing finished early. Only a listing's last page, committed, ends
//   it; a failed page is never committed, and a restart opens a new
//   listing, keeping what the old one saw until the new one finishes.
//   Finishing turns every record of an older generation into a tombstone,
//   in the same transaction as the page.
// - An empty listing. A vendor's outage or a broken token can answer an
//   empty listing as readily as a place that was really emptied, and
//   tombstoning what it didn't see would delete everything the source
//   brought. A listing that saw no record finishes, so the changes read
//   on from where it ends, but deletes nothing: what the index holds
//   stays at its generation until a listing that sees a record finishes
//   without it. What changed between the changes' checkpoint before it
//   and its start is never read: staging its last page says how many
//   records it keeps (`emptyListing`), for the caller to audit with the
//   page, as the trace of a gap it can't close. Only an empty listing is caught: one that
//   saw some records but left out one it couldn't name deletes that
//   record, and the next listing that sees it brings it back.
// - A record without a hash. Refused with its page: a null hash marks a
//   deletion in the staged page, and only the object writes one.
// - Dying half-way. Each commit is one transaction: after a restart the
//   index is as before it, the page still staged, or as after it.
// - A source outliving its right to exist. Its index names its records,
//   that each exists and when it changed, and a hash that confirms a
//   guessed content: once the source ends it is erased, and every write
//   of that source refused from then on (`erased_sources`), each in its
//   own transaction. A read in flight that stages after the erase stages
//   nothing (`erased`); one that staged before has its page erased with
//   the rest, so neither its commit nor a late ack's finds it. Nor do a
//   discard, a restart, a give-up or a mark of an erased source change
//   anything. A source picked again at the same place is another, with
//   its own ID: it starts from nothing, its pages numbered on from the
//   erased one's, and an erase of the old one arriving late, again,
//   erases nothing of it. The tombstone holds random IDs only, and stays.
// - Size. A listing may see some 200,000 ids: none is ever loaded at once.
//   A page is diffed in SQL against the ids it names, a finished listing
//   tombstones in two statements, and deletions go out in pages of
//   `deletionsPerPage`.

/** A sync's two streams: the changes since its checkpoint, and a full listing. */
export type IndexStream = "changes" | "listing";

/**
 * Where a stream reads on from: its checkpoint (null for its start), and
 * the page committed last (null before the first), which a page read from
 * here names as `after`.
 */
export interface StreamPosition {
  checkpoint: string | null;
  after: string | null;
}

/** A record's hash, as `recordHash` writes it. */
const hashSchema = z.string().regex(/^[\da-f]{64}$/u);

const indexedRecordSchema = z.strictObject({
  id: z.string().min(1),
  hash: hashSchema,
});

/** A record as the index knows it: its id and the hash of it (`recordHash`). */
export type IndexedRecord = z.infer<typeof indexedRecordSchema>;

/**
 * One page a sync read: the event source that read it, the stream, where
 * it was read from (`from` and `after`, as `checkpoint()` answered), its
 * records as ids and hashes, the ids the vendor said were deleted, the ids
 * it left out (`kept`: each the index has stays as it is, seen by the
 * page), the checkpoint it leads to (null for none), and whether the
 * stream has more, which it can only with a checkpoint to read on from. A
 * page of changes always leads somewhere: none would start the stream
 * over. An id both among the records and deleted is deleted; one among
 * them and kept, as the page says it.
 */
const indexPageSchema = z
  .strictObject({
    // The event source that read it (connect's `event_sources` ID).
    source: z.string().min(1),
    stream: z.enum(["changes", "listing"]),
    from: z.string().min(1).nullable(),
    after: z.string().min(1).nullable(),
    records: z.array(indexedRecordSchema),
    deleted: z.array(z.string().min(1)),
    kept: z.array(z.string().min(1)).default([]),
    checkpoint: z.string().min(1).nullable(),
    hasMore: z.boolean(),
    // When the lease of the read that read the page ends, in milliseconds
    // since the epoch, from the clock of the Worker that took the source.
    // A read that takes the source once this lease ran out has a lease
    // that ends later. One that takes it sooner, because connect handed
    // the source back early (a failed read, a pause waited out, a source
    // due again), may on another Worker's clock end sooner: its page is
    // refused as `stale` and read again.
    leaseEnds: z.int().nonnegative(),
  })
  .refine((page) => !page.hasMore || page.checkpoint !== null, {
    message: "A page with more after it names the checkpoint to read on from",
  })
  .refine((page) => page.stream !== "changes" || page.checkpoint !== null, {
    message: "A page of changes names the checkpoint to read on from",
  });

export type IndexPage = z.input<typeof indexPageSchema>;

/**
 * Why a page can't be staged or committed: read before the index last
 * moved (`stale`), or a page of changes while a listing is under way
 * (`listing`).
 */
export type Refusal = "stale" | "listing";

/**
 * A staged page: its id, to commit it with; its sequence, higher than any
 * page's before it; and what core is to be told of it, the ids it adds or
 * changes and the ids it deletes. For the last page of a listing that saw
 * no record, while the index holds records it doesn't delete, how many:
 * its commit keeps them all (`emptyListing`). Or why nothing was staged: a
 * `Refusal`, a listing's page leading back to a checkpoint the listing
 * already reached (`cycle`), or a page of a source erased here (`erased`).
 */
export type StageOutcome =
  | {
      outcome: "staged";
      pageId: string;
      sequence: number;
      changed: string[];
      deleted: string[];
      emptyListing?: number;
    }
  | { outcome: Refusal | "cycle" | "erased" };

/**
 * A staged page of deletions a finished listing found: its id and
 * sequence, as a records page's; the page committed last when it was
 * staged (`StreamPosition.after`); its ids; and whether more are left
 * after it.
 */
export interface DeletionPage {
  pageId: string;
  sequence: number;
  after: string | null;
  deleted: string[];
  hasMore: boolean;
}

/**
 * What a commit did: committed the staged page, or committed a listing's
 * last page and so finished the listing (`finished`), found it committed
 * already (the same commit again, which says no more), or refused a page
 * that isn't staged or no longer fits where the index is (`Refusal`).
 */
export type CommitOutcome = "committed" | "finished" | "replayed" | Refusal;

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

const noState = {
  generation: 0,
  seen: 0,
  sequence: 0,
  committed: null,
  restart: "none",
} as const;

/** What `restart()` answers from where the sync stands. */
const restartAnswers = {
  none: "first",
  restarted: "again",
  failed: "stillFailed",
} as const;

/** Where a sync stands on a `restart` (`SyncIndex.restart`). */
export type RestartAnswer =
  (typeof restartAnswers)[keyof typeof restartAnswers];

/** The index's one row, or how an index nothing was staged in starts. */
const stateOf = (tx: Tx): typeof state.$inferSelect =>
  tx.select().from(state).where(eq(state.id, 1)).get() ?? {
    id: 1,
    ...noState,
  };

/** Where `stream` reads on from; null for its start. */
const checkpointOf = (tx: Tx, stream: IndexStream): string | null =>
  tx
    .select({ checkpoint: checkpoints.checkpoint })
    .from(checkpoints)
    .where(eq(checkpoints.stream, stream))
    .get()?.checkpoint ?? null;

/**
 * Whether a page read from `from` after `after` fits where the index is:
 * read since the last commit, from where its stream is (a listing may
 * also start over from none), and, for changes, with no listing under way.
 */
const refusalOf = (
  tx: Tx,
  page: { stream: IndexStream; from: string | null; after: string | null }
): Refusal | null => {
  const readsOn =
    page.after === stateOf(tx).committed &&
    ((page.stream === "listing" && page.from === null) ||
      page.from === checkpointOf(tx, page.stream));
  if (!readsOn) {
    return "stale";
  }
  return page.stream === "changes" && checkpointOf(tx, "listing") !== null
    ? "listing"
    : null;
};

/**
 * Where a read stood when it began: the event source it reads for, its
 * stream, the checkpoint it read from, and the page committed last
 * (`StreamPosition.after`).
 */
export interface ReadPosition {
  source: string;
  stream: IndexStream;
  from: string | null;
  after: string | null;
}

/**
 * Whether the index still stands where `at` says a read began: its
 * stream's checkpoint is the one it read from, and the page committed
 * last is the one it read after. Every commit, give-up and erase moves
 * the page committed last, so any progress since makes the read stale.
 */
const standsAt = (tx: Tx, at: ReadPosition): boolean =>
  stateOf(tx).committed === at.after && checkpointOf(tx, at.stream) === at.from;

/**
 * Whether event source `source` was erased here: each write of it is
 * refused in its own transaction.
 */
const erasedFor = (tx: Tx, source: string): boolean =>
  tx
    .select()
    .from(erasedSources)
    .where(eq(erasedSources.source, source))
    .get() !== undefined;

/** Has `stream` read on from `checkpoint`. */
const setCheckpoint = (tx: Tx, stream: IndexStream, checkpoint: string) => {
  tx.insert(checkpoints)
    .values({ stream, checkpoint })
    .onConflictDoUpdate({ target: checkpoints.stream, set: { checkpoint } })
    .run();
};

/** Whether the listing under way reached the checkpoint of SHA-256 `digest`. */
const reached = (tx: Tx, digest: string): boolean =>
  tx
    .select()
    .from(listingCheckpoints)
    .where(eq(listingCheckpoints.digest, digest))
    .get() !== undefined;

/**
 * Gives up the listing under way, if one is: drops its checkpoint and
 * those it reached, and moves the page committed last on, so none of its
 * pages is taken any more. Whether one was.
 */
const giveUpListing = (tx: Tx): boolean => {
  if (checkpointOf(tx, "listing") === null) {
    return false;
  }
  tx.delete(checkpoints).where(eq(checkpoints.stream, "listing")).run();
  tx.delete(listingCheckpoints).run();
  tx.update(state)
    .set({ committed: crypto.randomUUID() })
    .where(eq(state.id, 1))
    .run();
  return true;
};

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

/** Whether more than `skipped` tombstones are left to hand out. */
const holdsTombstones = (tx: Tx, skipped = 0): boolean =>
  tx.get(sql`SELECT 1 FROM ${tombstones} LIMIT 1 OFFSET ${skipped}`) !==
  undefined;

/** How many records the index holds that the staged page doesn't delete. */
const keptCount = (tx: Tx): number =>
  tx.get<{ count: number }>(
    sql`SELECT count(*) AS count FROM ${records}
      WHERE id NOT IN (SELECT id FROM ${stagedRecords} WHERE hash IS NULL)`
  )?.count ?? 0;

/**
 * Commits a staged records page; `finished` when it finished a listing.
 * A listing that saw no record deletes nothing (see the threat model).
 */
const commitRecords = (
  tx: Tx,
  page: typeof staged.$inferSelect & { stream: IndexStream }
): "committed" | "finished" => {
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
  if (page.stream === "listing" && page.from === null) {
    tx.delete(listingCheckpoints).run();
  }
  applyRecords(tx, generation);
  if (finishes) {
    if (seen > 0) {
      tombstoneUnseen(tx, generation);
    }
    tx.delete(listingCheckpoints).run();
  } else if (page.stream === "listing" && page.checkpointDigest !== null) {
    tx.insert(listingCheckpoints)
      .values({ digest: page.checkpointDigest })
      .onConflictDoNothing()
      .run();
  }
  if (finishes || page.checkpoint === null) {
    tx.delete(checkpoints).where(eq(checkpoints.stream, page.stream)).run();
  }
  // A listing's last checkpoint is where its changes go on from: a sync
  // takes it from when the listing began (runtime/connector's event.ts
  // `sync`), so nothing changed while it went on is missed.
  if (page.checkpoint !== null) {
    setCheckpoint(tx, finishes ? "changes" : page.stream, page.checkpoint);
  }
  tx.update(state)
    .set({
      generation,
      seen,
      ...(page.stream === "changes" ? { restart: "none" as const } : {}),
    })
    .where(eq(state.id, 1))
    .run();
  return finishes ? "finished" : "committed";
};

/** One sync source's index of what core has of it. */
export class SyncIndex extends DurableObject<Env> {
  readonly #db: Db = drizzle(this.ctx.storage);
  /** Whether its schema is current. */
  #migrated = false;

  /** The index, its schema brought up to date on first use. */
  async #open(): Promise<Db> {
    if (!this.#migrated) {
      await migrate(this.#db, migrations);
      this.#migrated = true;
    }
    return this.#db;
  }

  /**
   * Those of `ids` core has for event source `source`, as committed pages
   * told it: what the sync listed and hasn't since deleted, in the order of
   * their IDs. A staged page's records aren't yet. `erased` for a source erased here, which
   * holds nothing from then on, whatever a source picked again at the
   * place since has listed: a read that found the source before its erase
   * reads nothing of the next one's.
   */
  async held(
    source: string,
    ids: readonly string[]
  ): Promise<string[] | "erased"> {
    const db = await this.#open();
    return db.transaction((tx) =>
      erasedFor(tx, source)
        ? "erased"
        : tx
            .select({ id: records.id })
            .from(records)
            .where(inArray(records.id, [...ids]))
            .orderBy(records.id)
            .all()
            .map(({ id }) => id)
    );
  }

  /** Where `stream` reads on from: the checkpoint and the `after` to read with. */
  async checkpoint(stream: IndexStream): Promise<StreamPosition> {
    const db = await this.#open();
    return db.transaction((tx) => ({
      checkpoint: checkpointOf(tx, stream),
      after: stateOf(tx).committed,
    }));
  }

  /**
   * Diffs `page` against the index and stages it, in place of any page
   * staged before: the index changes only when it is committed. A page
   * that doesn't fit where the index is (`Refusal`), or a listing's that
   * leads back to a checkpoint the listing already reached (`cycle`),
   * stages nothing. Nor does a page of a read older than the one that
   * staged the page staged now, its lease ending sooner (`stale`): a read
   * that outlived its lease never replaces a newer read's page, whose
   * events that read may have kept already. Nor a page of a source erased
   * here (`erased`).
   */
  async stage(page: IndexPage): Promise<StageOutcome> {
    const parsed = indexPageSchema.safeParse(page);
    if (!parsed.success) {
      throw new TypeError(`Not a page of records: ${parsed.error.message}`);
    }
    const valid = parsed.data;
    const digest =
      valid.checkpoint === null ? null : await sha256Hex(valid.checkpoint);
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, valid.source)) {
        return { outcome: "erased" };
      }
      const refusal = refusalOf(tx, valid);
      if (refusal !== null) {
        return { outcome: refusal };
      }
      const current = tx
        .select({ leaseEnds: staged.leaseEnds })
        .from(staged)
        .get();
      if ((current?.leaseEnds ?? 0) > valid.leaseEnds) {
        return { outcome: "stale" };
      }
      // A listing's first page starts a new one: what the last reached is
      // no longer its own.
      if (
        valid.stream === "listing" &&
        valid.hasMore &&
        valid.from !== null &&
        digest !== null &&
        reached(tx, digest)
      ) {
        return { outcome: "cycle" };
      }
      const pageId = crypto.randomUUID();
      const sequence = nextSequence(tx);
      replaceStaged(tx, {
        pageId,
        sequence,
        stream: valid.stream,
        from: valid.from,
        after: valid.after,
        checkpoint: valid.checkpoint,
        checkpointDigest: digest,
        hasMore: valid.hasMore,
        leaseEnds: valid.leaseEnds,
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
      // Each id left out that the index has, as it has it: seen, unchanged.
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT id, hash FROM ${records}
        WHERE id IN (SELECT value FROM json_each(${JSON.stringify(valid.kept)}))
        ON CONFLICT (id) DO NOTHING`);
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
      // A listing that saw no record, as its commit counts what it saw
      // (`commitRecords`). What this counts is what the commit keeps:
      // nothing else moves the index's records but a commit, and one
      // since, or an abandoned listing or an erase, makes this page stale.
      const kept =
        valid.stream === "listing" &&
        !valid.hasMore &&
        (valid.from === null ? 0 : stateOf(tx).seen) + stagedCount(tx) === 0
          ? keptCount(tx)
          : 0;
      return {
        outcome: "staged",
        pageId,
        sequence,
        changed,
        deleted,
        ...(kept > 0 ? { emptyListing: kept } : {}),
      };
    });
  }

  /**
   * Stages the next page of deletions a finished listing found, for event
   * source `source` and a read whose lease ends at `leaseEnds`, in place
   * of any page staged before; null when there are none. They leave the
   * index only when it is committed. Not in place of a page a read whose
   * lease ends later staged (`stale`), as `stage` keeps it. `erased` for
   * a source erased here, before its read asks its vendor anything: it
   * ended, and is to be stopped.
   */
  async nextDeletions(
    source: string,
    leaseEnds: number
  ): Promise<DeletionPage | "stale" | "erased" | null> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, source)) {
        return "erased";
      }
      if (!holdsTombstones(tx)) {
        return null;
      }
      const current = tx
        .select({ leaseEnds: staged.leaseEnds })
        .from(staged)
        .get();
      if ((current?.leaseEnds ?? 0) > leaseEnds) {
        return "stale";
      }
      const pageId = crypto.randomUUID();
      const sequence = nextSequence(tx);
      const hasMore = holdsTombstones(tx, deletionsPerPage);
      replaceStaged(tx, {
        pageId,
        sequence,
        stream: "deletions",
        from: null,
        after: null,
        checkpoint: null,
        checkpointDigest: null,
        hasMore,
        leaseEnds,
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
      return {
        pageId,
        sequence,
        after: stateOf(tx).committed,
        deleted,
        hasMore,
      };
    });
  }

  /**
   * Commits the staged page `pageId`: moves the index and the stream's
   * checkpoint, and, for a listing's last page, tombstones what the
   * listing didn't see, unless it saw no record, and moves the changes on
   * to its checkpoint (`finished`); for a page of deletions, drops them.
   * The same page again changes nothing; a page that isn't staged, or no
   * longer fits where the index is, is refused. A page of a source erased
   * here is never staged: the erase removed any staged before it, and the
   * source stages nothing after it, so the lookup in this transaction
   * refuses it (`stale`).
   */
  async commit(pageId: string): Promise<CommitOutcome> {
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
      let outcome: "committed" | "finished" = "committed";
      if (page.stream === "deletions") {
        tx.run(
          sql`DELETE FROM ${tombstones} WHERE id IN (SELECT id FROM ${stagedRecords})`
        );
      } else {
        const { stream } = page;
        // The guard in the write's own transaction. A serialized caller
        // never meets its `stale` or `listing` here: staging checked the
        // same, and whatever moved the index since (a commit, an
        // abandoned listing, an erase) also replaced or outdated the page,
        // which the lookup above already answered.
        const refusal = refusalOf(tx, { ...page, stream });
        if (refusal !== null) {
          return refusal;
        }
        outcome = commitRecords(tx, { ...page, stream });
      }
      tx.delete(staged).run();
      tx.delete(stagedRecords).run();
      tx.update(state).set({ committed: pageId }).where(eq(state.id, 1)).run();
      return outcome;
    });
  }

  /**
   * Discards the staged page `pageId`, one the consumer won't take in
   * full, so it is never committed: a commit of it is refused (`stale`)
   * from then on, and the next stage reads from where the index stands.
   * Another page staged, or none, changes nothing: so, as for a commit,
   * nothing of a source erased here, whose pages the erase removed.
   */
  async discard(pageId: string): Promise<void> {
    const db = await this.#open();
    db.transaction((tx) => {
      const page = tx
        .select({ pageId: staged.pageId })
        .from(staged)
        .where(eq(staged.pageId, pageId))
        .get();
      if (page !== undefined) {
        tx.delete(staged).run();
        tx.delete(stagedRecords).run();
      }
    });
  }

  /**
   * Gives up the listing under way, for a read that began `at`: drops its
   * checkpoint and moves the page committed last on, so none of its pages
   * is taken any more, and the changes read on. What it saw stays, at its
   * generation; the next listing tombstones what it doesn't see (see the
   * threat model). `none` when no listing is under way, and `stale` when
   * the index no longer stands where the read began (`standsAt`): a
   * newer read's progress is never given up; `erased` for a read of a
   * source erased here. None of those changes anything.
   */
  async abandonListing(
    at: ReadPosition
  ): Promise<"abandoned" | "none" | "stale" | "erased"> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, at.source)) {
        return "erased";
      }
      if (!standsAt(tx, at)) {
        return "stale";
      }
      return giveUpListing(tx) ? "abandoned" : "none";
    });
  }

  /**
   * Takes the sync's `restart`: gives up any listing under way, as
   * `abandonListing` does, so the source lists from the start, and
   * answers where the sync stands since a page of changes last committed:
   * `first` when it hadn't restarted; `again` when it had, so nothing
   * read on from the restart's listing, and the caller fails the source;
   * `stillFailed` on every restart after that, until a page of changes
   * commits, which clears the mark. It moves no mark: the caller does,
   * once it counted the failure (`markRestart`). Only for a read that is
   * current, the index still standing where it began (`at`, `standsAt`):
   * for one that isn't, `stale`, and nothing changes, so a read that
   * outlived its lease never gives up a newer read's listing; for a read
   * of a source erased here, `erased`, and nothing changes either.
   */
  async restart(at: ReadPosition): Promise<RestartAnswer | "stale" | "erased"> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, at.source)) {
        return "erased";
      }
      if (!standsAt(tx, at)) {
        return "stale";
      }
      const { restart } = stateOf(tx);
      giveUpListing(tx);
      return restartAnswers[restart];
    });
  }

  /**
   * Moves the restart mark on from `from`, as `restart()` answered from
   * it, once event source `source` counted that restart: only if it is
   * still `from`, and the source wasn't erased here. Whether it moved.
   */
  async markRestart(
    source: string,
    from: "none" | "restarted"
  ): Promise<boolean> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, source) || stateOf(tx).restart !== from) {
        return false;
      }
      const next = from === "none" ? "restarted" : "failed";
      tx.insert(state)
        .values({ id: 1, ...noState, restart: next })
        .onConflictDoUpdate({ target: state.id, set: { restart: next } })
        .run();
      return true;
    });
  }

  /**
   * Erases the index of event source `source`, which ended, for good:
   * deletes everything the index holds but its page sequence, which goes
   * on growing, so an event of a page from before the erase is older than
   * any of a source picked again here after it; and refuses every write
   * of `source` from then on (`erased_sources`). The page committed last
   * becomes a new random ID, which no page read before the erase names,
   * so each is stale too: one read before the first commit ever named
   * none, which the new ID isn't. A source erased already erases nothing
   * again: an erase sent twice, or late, never empties the index of a
   * source picked again since. The schema stays, and SQLite keeps the
   * freed pages for the rows that come next. The rows are gone for the
   * object at once, but Cloudflare's point-in-time recovery can restore
   * an object's SQLite database to any point in the past 30 days (its
   * SQLite storage API, `getBookmarkForTime`): a restore to before the
   * erase brings them back until then.
   */
  async erase(source: string): Promise<void> {
    const db = await this.#open();
    // Rows deleted in one transaction, not `deleteAll()`: that and the
    // sequence written back after it are two commits, and an object that
    // died between them would lose the sequence and the new ID.
    db.transaction((tx) => {
      if (erasedFor(tx, source)) {
        return;
      }
      const { sequence } = stateOf(tx);
      for (const table of erasedTables) {
        tx.delete(table).run();
      }
      const erased = {
        ...noState,
        sequence,
        committed: crypto.randomUUID(),
      };
      tx.insert(state)
        .values({ id: 1, ...erased })
        .onConflictDoUpdate({ target: state.id, set: erased })
        .run();
      tx.insert(erasedSources).values({ source }).run();
    });
  }
}

/**
 * The namespace to get an index from, in the EU unless turned off, as the
 * clock's (src/clock.ts): workerd and on-prem pass
 * `DURABLE_OBJECT_JURISDICTION=none`. The provisioning probe asks it too
 * (src/probe.ts).
 */
export const syncIndexNamespace = (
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
  syncIndexNamespace(env).getByName(
    JSON.stringify([source.connectionId, source.feed, source.place])
  );

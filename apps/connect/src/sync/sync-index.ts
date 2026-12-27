import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { DurableObject } from "cloudflare:workers";
import { eq, is, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import migrations from "../db/sync-index/migrations/migrations.js";
import * as schema from "../db/sync-index/schema.ts";

const {
  checkpoints,
  erasedSources,
  listingCheckpoints,
  records,
  relistGone,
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
// - A named drop (`kept`) prevents a sweep of that ID. A Brain
//   source must deliver the next valid record to recheck its sharing.
//   Other sources retain the last valid hash.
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
//   of its source (connect's events/event-polling.ts), and once its source has
//   failed that often in a row that it alerts, `abandonListing(at)`.
// - Hand out the deletions a finished listing found (`nextDeletions`)
//   before reading on, and commit each page of them as any page, once the
//   consumer took its event.
// - Relist (the daily relist, below) only while the changes read on from
//   a checkpoint and no listing is under way, and only on the relist's
//   turn (`standing().relistTurn`); count a relist's failure with
//   `relistFailed`, never `restart`.
// - Name the event source with every write (`IndexPage.source`,
//   `ReadPosition.source`), and `erase(source)` once the source ends (its
//   place no longer listened to, its connection disconnected, its owner
//   erased), before it is removed: its row is what lists the index to
//   erase until then (events/event-sources.ts `stopSource`,
//   erasure/person-erasure.ts).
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
//   A complete listing turns unseen records into tombstones in the
//   same transaction as its last page.
// - An empty listing. An outage can look like an empty place. The first
//   whole empty listing advances the checkpoint but keeps unseen records,
//   reporting how many for audit (`emptyListing`). An explicit refusal
//   removes only the named item and its parts. Where the caller can
//   confirm an empty place, a second whole empty listing reconciles it.
//   Even an index with no records must tell core: core may still hold
//   records from before the source started. Only a commit counts, never
//   staging the same page twice.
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
//
// The daily relist. Some changes come with no signal from the vendor (one
// file unshared: its readers stay too wide until it changes again), so
// the caller lists every source again in full once a day (connect's
// sync/declared-syncs.ts `relistDueAt`), alongside its changes, as core's own
// sync does: a third stream, `relist`. Its invariants, each a test's
// (connect's sync-reads.test.ts names them):
//
// - [changes] A page of changes may write any record's version and
//   deletion, its `changed_in` set to the page's sequence; the changes
//   checkpoint; while a relist is under way, the IDs it deletes into
//   `relist_gone`; and in `state`, the restart mark back to `none` and
//   `relist_turn` on. It is refused (`listing`) while a listing is under
//   way, never while a relist is.
// - [listing] A listing begins from none: the commit of its first page
//   opens a generation, sets `listing_began` to when that page was read,
//   and gives up any relist under way, which it supersedes. Its pages
//   write records, never `changed_in`. Its last page tombstones what it
//   didn't see, moves the changes checkpoint to its own and sets
//   `listed_at` to `listing_began`. It never moves the restart mark.
// - [relist] A relist begins from none, only while no listing is under
//   way (else `listing`), and only where the caller has the changes read
//   on from a checkpoint. The commit of its first page opens a generation,
//   sets `listing_began` and `relist_since` (that page's sequence) and
//   empties `relist_gone`. Its pages write records, never `changed_in`,
//   and each turns `relist_turn` off. Its last page tombstones what it
//   didn't see, sets `listed_at` and counts its failures afresh; it never
//   moves the changes checkpoint, and nothing of it moves the restart
//   mark.
// - [newer] A relist's snapshot never writes over an intervening change.
//   A record that a page of changes wrote since its first page (`changed_in`
//   past `relist_since`) is staged as the index has it, seen and
//   unchanged; one a page of changes deleted since (`relist_gone`), and
//   none brought back since, is left out, unseen. A live refusal on the
//   current page still removes the item. Both are decided in the
//   transaction that stages the page, which is the write they guard: what
//   core is told, and what the commit applies. The commit applies only a
//   page staged while the index stood where it stands (the lookup and
//   `refusalOf` in its transaction). A discard or replacement may
//   invalidate an unverified hash, but never advances the checkpoint.
// - [empty] A cut listing or relist never sweeps unseen items or confirms
//   an empty place. A record between two empty listings breaks confirmation,
//   but a quiet page of changes between daily relists does not.
// - [turns] A relist's page, its first included, is read only on its
//   turn (`relist_turn`), which a page of changes committed gives it and
//   its own page or failure gives back: the changes are read between any
//   two pages or failures of a relist, so a relist never holds them back.
//   While a page staged at the page committed last waits for its commit
//   (`awaitedStream`), no relist failure counts, which would move the
//   page committed last from under it, and no relist reads while it is
//   another stream's (a page of deletions included), whose page it would
//   replace: core would be told it again under other event IDs. A read
//   of the relist then reads its own page again where it was, under the
//   same event IDs, and a failure of it gives the turn back alone, so a
//   page whose commit is lost for good is replaced by the changes'.
// - [failures] A relist's failure counts against the relist alone
//   (`relistFailed`, and a relist's page core won't take, `discard`), and
//   moves the page committed last on, so it is counted once, only while a
//   relist may run and no read with a later lease staged a page: a
//   `restart` gives up its cursor, so the next starts from
//   none, its failures counted on; a cycle, or the caller's limit of
//   failures since the relist began, gives it up until the time the caller
//   names (`relist_after`), deleting nothing. None moves the restart mark
//   nor the changes. The caller reads no relist while the source's changes
//   fail, and a relist touches none of the source's failures, wait or
//   told mark (connect's events/event-polling.ts).
// - [listed] `listed_at` changes only when a listing or relist finishes,
//   to when its first page was read, on the caller's clock: the index
//   reads no clock. The caller relists a source by it.
// - [erased] Every write of a source erased here is refused, the relist's
//   as any; an erase empties `relist_gone` with the rest, and starts the
//   relist's state over with the index's.

/**
 * A sync's three streams: the changes since its checkpoint, a full
 * listing, and the daily relist, a full listing alongside the changes.
 */
export type IndexStream = "changes" | "listing" | "relist";

/**
 * Where a stream reads on from: its checkpoint (null for its start), and
 * the page committed last (null before the first), which a page read from
 * here names as `after`.
 */
export interface StreamPosition {
  checkpoint: string | null;
  after: string | null;
}

/** Where a sync stands, as `SyncIndex.standing` answers it. */
export interface Standing {
  changes: string | null;
  listing: string | null;
  relist: string | null;
  after: string | null;
  listedAt: number | null;
  relistAfter: number | null;
  relistTurn: boolean;
}

/** A record's hash, as `recordHash` writes it. */
const hashSchema = z.string().regex(/^[\da-f]{64}$/u);

// This ID was listed without a usable record. Keep it for reconciliation
// but deny content and send the next valid record even at the same version.
// A withheld record ('') has passed validation and can still be read.
const droppedHash = "dropped";

const indexedRecordSchema = z
  .strictObject({
    id: z.string().min(1),
    hash: hashSchema,
    // The record it is part of (a Brain item's `partOf`): none for most.
    partOf: z.string().min(1).nullable().default(null),
  })
  .refine((record) => record.partOf !== record.id, {
    message: "A record is not part of itself",
  });

/**
 * A record as the index knows it: its id, the hash of it (`recordHash`),
 * and the record it is part of, if any, never itself, which takes it with
 * it when it goes.
 */
export type IndexedRecord = z.input<typeof indexedRecordSchema>;

/**
 * One page a sync read: the event source that read it, the stream, where
 * it was read from (`from` and `after`, as `checkpoint()` answered), its
 * records as ids and hashes, the ids the vendor said were deleted, the ids
 * it left out (`kept`: seen but unverified), the checkpoint it leads
 * to (null for none), and whether the
 * stream has more, which it can only with a checkpoint to read on from. A
 * page of changes always leads somewhere: none would start the stream
 * over. A Brain listing or relist may report explicit refusals on any
 * page. Only its end can delete unseen records. An id among the records and
 * deleted is deleted, and so is a record part of one it deletes; one
 * among them and kept, as the page says it.
 */
const indexPageSchema = z
  .strictObject({
    // The event source that read it (connect's `event_sources` ID).
    source: z.string().min(1),
    stream: z.enum(["changes", "listing", "relist"]),
    from: z.string().min(1).nullable(),
    after: z.string().min(1).nullable(),
    records: z.array(indexedRecordSchema),
    record: z.literal("brainItem").optional(),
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
    // When the read began, in milliseconds since the epoch, on the same
    // clock: a listing's or relist's first page's is when it began
    // (`listed_at` once it finished).
    readAt: z.int().nonnegative(),
    // Whether the page named every record its connector's server left out
    // (runtime/connector's `isWhole`). A cut listing never sweeps unseen records.
    whole: z.boolean(),
    // Whether two whole empty listings establish that the place is empty.
    confirmEmpty: z.boolean().default(false),
  })
  .refine((page) => !page.hasMore || page.checkpoint !== null, {
    message: "A page with more after it names the checkpoint to read on from",
  })
  .refine((page) => page.stream !== "changes" || page.checkpoint !== null, {
    message: "A page of changes names the checkpoint to read on from",
  })
  .refine(
    (page) =>
      page.stream === "changes" ||
      page.record === "brainItem" ||
      page.deleted.length === 0,
    { message: "Only a Brain listing can report explicit item refusals" }
  );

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
 * no record, how many it keeps after explicit removals (`emptyListing`).
 * For the last page of a listing or relist, whether it deletes what it
 * didn't see (`complete`, see `listingProgress`). Or why nothing was staged: a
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
      /** When this finished listing began, even if it cannot sweep. */
      listedAt?: number;
      complete?: true;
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
  listedAt: null,
  listingBegan: null,
  relistSince: null,
  relistTurn: false,
  relistFailures: 0,
  listingCut: false,
  allVerified: false,
  lastListingEmpty: false,
  relistAfter: null,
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
 * read since the last commit, from where its stream is (a listing or a
 * relist may also start over from none), and, for changes and a relist,
 * with no listing under way ([changes], [relist]).
 */
const refusalOf = (
  tx: Tx,
  page: { stream: IndexStream; from: string | null; after: string | null }
): Refusal | null => {
  const readsOn =
    page.after === stateOf(tx).committed &&
    ((page.stream !== "changes" && page.from === null) ||
      page.from === checkpointOf(tx, page.stream));
  if (!readsOn) {
    return "stale";
  }
  return page.stream !== "listing" && checkpointOf(tx, "listing") !== null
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

/**
 * Drops the relist under way, if one is: its checkpoint, those it reached
 * and the IDs deleted while it went on. What it saw stays at its
 * generation, and nothing is deleted ([failures], [listing]). Whether one
 * was. The caller moves the page committed last on, unless a commit does.
 */
const dropRelist = (tx: Tx): boolean => {
  if (checkpointOf(tx, "relist") === null) {
    return false;
  }
  tx.delete(checkpoints).where(eq(checkpoints.stream, "relist")).run();
  tx.delete(listingCheckpoints).run();
  tx.delete(relistGone).run();
  tx.update(state)
    .set({ relistSince: null, relistTurn: false, listingCut: false })
    .where(eq(state.id, 1))
    .run();
  return true;
};

/**
 * Whether a relist may run where the index stands: no listing under way,
 * and changes to read on from ([relist]).
 */
const relistMayRun = (tx: Tx): boolean =>
  checkpointOf(tx, "listing") === null && checkpointOf(tx, "changes") !== null;

/**
 * The stream of the page staged at the page committed last, waiting for
 * its commit, if one is: core may have taken it already, its commit
 * landing a moment later or lost (connect's events/event-outbox.ts
 * `commitTakenPages`). Until it is committed, replaced or discarded, no relist
 * failure counts, which would move the page committed last from under it, and
 * no relist reads while it is another stream's, whose page it would replace:
 * either way it would be read again under other event IDs ([turns]). A relist's
 * own page is read again where it was, under the same event IDs.
 */
const awaitedStream = (tx: Tx): string | null =>
  tx
    .select({ stream: staged.stream })
    .from(staged)
    .where(sql`${staged.after} IS ${stateOf(tx).committed}`)
    .get()?.stream ?? null;

/** What counting a relist's failure did: counted it, or gave the relist up. */
export type RelistCount = "counted" | "given_up";

/**
 * Counts a failure of the relist ([failures]), as `relistFailed` and
 * `discard` describe: a `lost` cursor drops it; a `cycle`, or the
 * `limit`th failure since it began, gives it up until `retryAt`. The
 * changes' turn next, and the page committed last moves on.
 */
const countRelistFailure = (
  tx: Tx,
  failure: {
    kind: "failed" | "lost" | "cycle";
    limit: number;
    retryAt: number;
  }
): RelistCount => {
  const failures = stateOf(tx).relistFailures + 1;
  const givenUp = failure.kind === "cycle" || failures >= failure.limit;
  if (givenUp || failure.kind === "lost") {
    dropRelist(tx);
  }
  tx.update(state)
    .set({
      committed: crypto.randomUUID(),
      relistTurn: false,
      ...(givenUp
        ? { relistFailures: 0, relistAfter: failure.retryAt }
        : { relistFailures: failures }),
    })
    .where(eq(state.id, 1))
    .run();
  return givenUp ? "given_up" : "counted";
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

/** Invalidate unverified Brain records without committing the rest of the page. */
const discardStaged = (tx: Tx, namedDrops: boolean): void => {
  // Core can mark a dropped file present and narrow its readers before
  // another read fails. Keep it unreadable until verified or swept.
  // Generation zero counts as unseen even in the first listing.
  if (namedDrops) {
    tx.update(state)
      .set({ lastListingEmpty: false, allVerified: false })
      .where(eq(state.id, 1))
      .run();
    tx.run(sql`
    INSERT INTO ${records} (id, hash, generation)
    SELECT id, hash, 0 FROM ${stagedRecords} WHERE hash = ${droppedHash}
    ON CONFLICT (id) DO UPDATE SET hash = excluded.hash`);
  }
  tx.delete(staged).run();
  tx.delete(stagedRecords).run();
};

/** A new stage supersedes the earlier one just as an explicit discard does. */
const replaceStaged = (
  tx: Tx,
  namedDrops: boolean,
  page: typeof staged.$inferInsert
): void => {
  discardStaged(tx, namedDrops);
  tx.insert(staged).values(page).run();
};

/**
 * Deletes every record that is part of one of `parents` (a query of IDs),
 * as it goes: a message's attachments with their message. Core removes the
 * parts of each item it is told is gone with it, one level (shared's
 * `syncItemSchema` `partOf`), so they are told it as no deletion of their
 * own; a part that comes back is then told again as new. One level here
 * too: what `parents` names goes with none of the records it deletes.
 */
const goWithParents = (tx: Tx, parents: SQL): void => {
  tx.run(sql`DELETE FROM ${records} WHERE part_of IN (${parents})`);
};

/**
 * Applies the staged page's records at `generation`: each it has, added or
 * changed and seen by it (no longer a tombstone), with the record it is
 * part of written whether or not it changed; each it deletes, gone, and
 * every record that is part of one it deletes with it (`goWithParents`).
 * A page of changes, `changedIn` its sequence, marks each it writes as
 * changed in it; a listing's or relist's (`null`) marks none ([changes]).
 */
const applyRecords = (
  tx: Tx,
  generation: number,
  changedIn: number | null
): void => {
  tx.run(sql`
    INSERT INTO ${records} (id, hash, generation, changed_in, part_of)
    SELECT id, hash, ${generation}, ${changedIn ?? 0}, part_of FROM ${stagedRecords}
    WHERE hash IS NOT NULL
    ON CONFLICT (id) DO UPDATE SET
      hash = excluded.hash, generation = excluded.generation,
      part_of = excluded.part_of,
      changed_in = ${changedIn === null ? sql`${records.changedIn}` : sql`excluded.changed_in`}`);
  tx.run(sql`
    DELETE FROM ${tombstones}
    WHERE id IN (SELECT id FROM ${stagedRecords} WHERE hash IS NOT NULL)`);
  const deleted = sql`SELECT id FROM ${stagedRecords} WHERE hash IS NULL`;
  goWithParents(tx, deleted);
  tx.run(sql`DELETE FROM ${records} WHERE id IN (${deleted})`);
};

/**
 * Turns every record a listing of `generation` didn't see into a
 * tombstone, but a part of one that is part of none, which goes with it
 * (`goWithParents`): core takes it with its record's deletion. So only a
 * part's own record takes it with it, never a part's part, nor two
 * records parts of each other, which would go with no deletion told.
 */
const tombstoneUnseen = (tx: Tx, generation: number): void => {
  goWithParents(
    tx,
    sql`SELECT id FROM ${records}
      WHERE generation < ${generation} AND part_of IS NULL`
  );
  tx.run(sql`
    INSERT INTO ${tombstones} (id)
    SELECT id FROM ${records} WHERE generation < ${generation}
    ON CONFLICT (id) DO NOTHING`);
  tx.run(sql`DELETE FROM ${records} WHERE generation < ${generation}`);
};

/** How many records the staged page has, excluding deletions and dropped IDs. */
const stagedCount = (tx: Tx): number =>
  tx.get<{ count: number }>(
    sql`SELECT count(*) AS count FROM ${stagedRecords} WHERE hash <> ${droppedHash}`
  )?.count ?? 0;

/** Whether more than `skipped` tombstones are left to hand out. */
const holdsTombstones = (tx: Tx, skipped = 0): boolean =>
  tx.get(sql`SELECT 1 FROM ${tombstones} LIMIT 1 OFFSET ${skipped}`) !==
  undefined;

/**
 * [newer]: the staged page of the relist under way, as the changes read
 * since it began leave it. A record a page of changes wrote since its
 * first page is staged as the index has it, seen and unchanged; one a
 * page of changes deleted since, or part of one deleted since as the
 * relist's page has it (the index may never have held it, or held it as
 * part of none), and none brought back, is left out, unseen. In the
 * transaction that stages the page, whose commit applies it only while
 * the index still stands there. Each of the page's IDs is looked up by
 * its key: the page's size, never the index's. Only restore records from
 * the snapshot. A refusal was checked on this page, after those changes.
 */
const keepNewer = (tx: Tx): void => {
  const since = stateOf(tx).relistSince ?? 0;
  const newer = sql`EXISTS (SELECT 1 FROM ${records} r
    WHERE r.id = ${stagedRecords.id} AND r.changed_in > ${since})`;
  tx.run(sql`
    DELETE FROM ${stagedRecords}
    WHERE hash IS NOT NULL AND EXISTS (SELECT 1 FROM ${relistGone} g
        WHERE g.id IN (${stagedRecords.id}, ${stagedRecords.partOf}))
      AND NOT ${newer}`);
  tx.run(sql`
    UPDATE ${stagedRecords}
    SET (hash, part_of) = (SELECT r.hash, r.part_of FROM ${records} r WHERE r.id = ${stagedRecords.id})
    WHERE hash <> ${droppedHash} AND ${newer}`);
};

/** Records an unconfirmed empty listing keeps, excluding refusals and their parts. */
const keptCount = (tx: Tx): number => {
  const deleted = sql`SELECT id FROM ${stagedRecords} WHERE hash IS NULL`;
  const kept = tx.get<{ count: number }>(sql`
    SELECT (SELECT count(*) FROM ${records}) -
      (SELECT count(*) FROM ${records} WHERE id IN (${deleted}) OR part_of IN (${deleted})) AS count
  `);
  return kept?.count ?? 0;
};

/** What committing a page of `stream` sets in `state` besides its generation. */
const stateAfter = (
  stream: IndexStream,
  current: typeof state.$inferSelect,
  page: { sequence: number; readAt: number | null },
  starts: boolean,
  finishes: boolean
): Partial<typeof state.$inferInsert> => {
  if (stream === "changes") {
    // [changes]: the restart mark back to none, the relist's turn next.
    return { restart: "none", relistTurn: true };
  }
  const began = starts ? page.readAt : current.listingBegan;
  // [listing], [relist], [listed]: when it began; once it finished, that
  // is when the source was listed last. Never the restart mark.
  const listed = finishes
    ? { listedAt: began, listingBegan: null, relistAfter: null }
    : { listingBegan: began };
  if (stream === "listing") {
    return {
      ...listed,
      ...(starts
        ? { relistSince: null, relistTurn: false, relistFailures: 0 }
        : {}),
    };
  }
  if (finishes) {
    // [failures]: its failures counted afresh only once one finished.
    return {
      ...listed,
      relistTurn: false,
      relistFailures: 0,
      relistSince: null,
    };
  }
  return {
    ...listed,
    relistTurn: false,
    relistSince: starts ? page.sequence : current.relistSince,
  };
};

/**
 * Opens a listing or relist with its first page: what the last reached is
 * no longer its own. A listing supersedes the relist under way
 * ([listing]); a relist starts its deletions afresh ([relist]).
 */
const openFull = (tx: Tx, stream: "listing" | "relist"): void => {
  tx.delete(listingCheckpoints).run();
  if (stream === "listing") {
    dropRelist(tx);
  } else {
    tx.delete(relistGone).run();
  }
};

/**
 * [newer]: the IDs the staged page of changes deletes, and the records
 * part of them, while a relist goes on, stay gone for it.
 */
const keepGone = (tx: Tx): void => {
  if (checkpointOf(tx, "relist") !== null) {
    const deleted = sql`SELECT id FROM ${stagedRecords} WHERE hash IS NULL`;
    tx.run(sql`
      INSERT INTO ${relistGone} (id)
      SELECT id FROM (${deleted})
      UNION SELECT id FROM ${records} WHERE part_of IN (${deleted})
      ON CONFLICT (id) DO NOTHING`);
  }
};

/** Changes committed between pages of a relist have its generation. */
const overtaken = (
  tx: Tx,
  stream: string,
  starts: boolean,
  generation: number
) =>
  !starts &&
  stream === "relist" &&
  tx.get(
    sql`SELECT 1 FROM ${records} WHERE generation = ${generation} LIMIT 1`
  ) !== undefined;

/** An unnamed omission on any page leaves the listing incomplete. */
const listingCut = (
  current: typeof state.$inferSelect,
  page: Pick<typeof staged.$inferSelect, "whole" | "from">
) => !page.whole || (page.from !== null && current.listingCut);

/**
 * [empty] Staging tells core exactly what committing this page will do.
 * A relist can span changes: an item added since its first page makes
 * the empty snapshot too old to confirm the place is still empty.
 */
const listingProgress = (
  tx: Tx,
  current: typeof state.$inferSelect,
  page: Pick<
    typeof staged.$inferSelect,
    "stream" | "from" | "hasMore" | "whole" | "confirmEmpty" | "namedDrops"
  >
) => {
  if (page.stream === "changes") {
    return {
      complete: false,
      lastListingEmpty:
        current.lastListingEmpty &&
        page.whole &&
        !page.namedDrops &&
        stagedCount(tx) === 0,
    };
  }
  const starts = page.from === null;
  const seen = (starts ? 0 : current.seen) + stagedCount(tx);
  const cut = listingCut(current, page);
  // A named drop blocks proof of emptiness, even on an earlier page.
  // Its known ID still lets a non-empty listing reconcile unrelated files.
  const allVerified =
    !cut && !page.namedDrops && (starts || current.allVerified);
  if (page.hasMore) {
    return {
      seen,
      allVerified,
      listingCut: cut,
      lastListingEmpty: current.lastListingEmpty && allVerified && seen === 0,
      complete: false,
    };
  }
  const empty =
    page.confirmEmpty &&
    allVerified &&
    seen === 0 &&
    !overtaken(tx, page.stream, starts, current.generation);
  return {
    seen,
    listingCut: false,
    allVerified,
    lastListingEmpty: empty,
    complete: (!cut && seen > 0) || (empty && current.lastListingEmpty),
  };
};

/**
 * Commits a staged records page of its stream, as the invariants above
 * say; `finished` when it finished a listing. A relist's last page
 * commits as any page: it gives the source no place back, as it never
 * lost one.
 */
const commitRecords = (
  tx: Tx,
  page: typeof staged.$inferSelect & { stream: IndexStream }
): "committed" | "finished" => {
  const current = stateOf(tx);
  const full = page.stream !== "changes";
  const starts = full && page.from === null;
  const finishes = full && !page.hasMore;
  const generation = current.generation + (starts ? 1 : 0);
  const { complete, ...progress } = listingProgress(tx, current, page);
  if (page.stream === "changes") {
    keepGone(tx);
  } else if (starts) {
    openFull(tx, page.stream);
  }
  applyRecords(tx, generation, full ? null : page.sequence);
  if (finishes) {
    if (complete) {
      tombstoneUnseen(tx, generation);
    }
    tx.delete(listingCheckpoints).run();
    tx.delete(relistGone).run();
  } else if (full && page.checkpointDigest !== null) {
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
  // `sync`), so nothing changed while it went on is missed. A relist's
  // goes nowhere: the changes read on alongside it ([relist]).
  if (page.checkpoint !== null && !(page.stream === "relist" && finishes)) {
    setCheckpoint(tx, finishes ? "changes" : page.stream, page.checkpoint);
  }
  tx.update(state)
    .set({
      generation,
      ...progress,
      ...stateAfter(page.stream, current, page, starts, finishes),
    })
    .where(eq(state.id, 1))
    .run();
  return finishes && page.stream === "listing" ? "finished" : "committed";
};

/** A complete listing reconciles unseen records. An unconfirmed empty one reports what it keeps. */
const stagedEnd = (
  tx: Tx,
  page: z.output<typeof indexPageSchema> & { namedDrops: boolean }
): { emptyListing?: number; complete?: true; listedAt?: number } => {
  if (page.stream === "changes" || page.hasMore) {
    return {};
  }
  const current = stateOf(tx);
  const listedAt =
    page.from === null ? page.readAt : (current.listingBegan ?? page.readAt);
  const { seen, complete, allVerified } = listingProgress(tx, current, page);
  // A named drop can still allow a sweep of unrelated IDs. The
  // dropped file's readers, however, have not been verified.
  const verified = allVerified === true ? { listedAt } : {};
  if (complete) {
    return { complete: true, ...verified };
  }
  const kept = seen === 0 ? keptCount(tx) : 0;
  // A cut listing, or one retaining earlier reader proofs, cannot
  // refresh the staff deadline. An empty place with nothing held can.
  if (kept > 0) {
    return { emptyListing: kept };
  }
  // A new index (erased, read again from nothing) can't see what core
  // kept from before: its first empty listing of a sync that must
  // confirm an empty place cannot vouch for those readers.
  return page.confirmEmpty ? {} : verified;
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
   * told it: what the sync listed and hasn't since deleted; and those the
   * staged page has, if it is one of `pages`, the pages the consumer holds
   * taken and not yet settled (declared-syncs.ts `readSyncContent`): in
   * the order of their IDs. Any other staged page's records aren't yet,
   * nor are a page's once it is discarded or replaced. `erased` for a
   * source erased here, which holds nothing from then on, whatever a
   * source picked again at the place since has listed: a read that found
   * the source before its erase reads nothing of the next one's.
   */
  async held(
    source: string,
    ids: readonly string[],
    pages: readonly string[]
  ): Promise<string[] | "erased"> {
    const db = await this.#open();
    const asked = JSON.stringify(ids);
    return db.transaction((tx) => {
      if (erasedFor(tx, source)) {
        return "erased";
      }
      const page = tx.select({ pageId: staged.pageId }).from(staged).get();
      const taken = page !== undefined && pages.includes(page.pageId);
      return tx
        .all<{ id: string }>(
          sql`
          SELECT id FROM ${records}
          WHERE hash <> ${droppedHash} AND id IN (SELECT value FROM json_each(${asked}))
          UNION
          SELECT id FROM ${stagedRecords}
          WHERE ${taken ? 1 : 0} AND hash <> ${droppedHash}
            AND id IN (SELECT value FROM json_each(${asked}))
          ORDER BY id`
        )
        .map(({ id }) => id);
    });
  }

  /**
   * Commits `ids` of the staged page, if it is one of `pages` (as `held`)
   * and of `sequence`, with no hash of what they were: still told, so held, but never the
   * same as the next record of any of them, which is handed again, by the
   * changes or the daily relist. For records whose content the consumer
   * couldn't read at the version they name, so the page goes on without
   * them and they come again. `none` where no such page is staged (it was
   * settled or replaced since, by a newer read) or it has none of `ids`,
   * and `erased` for a source erased here: either changes nothing.
   */
  async withhold(
    source: string,
    { sequence, ids }: { sequence: number; ids: readonly string[] },
    pages: readonly string[]
  ): Promise<"withheld" | "none" | "erased"> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, source)) {
        return "erased";
      }
      const page = tx
        .select({ pageId: staged.pageId, sequence: staged.sequence })
        .from(staged)
        .get();
      if (
        page === undefined ||
        page.sequence !== sequence ||
        !pages.includes(page.pageId)
      ) {
        return "none";
      }
      const withheld = tx.all<{ id: string }>(sql`
        UPDATE ${stagedRecords} SET hash = ''
        WHERE hash <> ${droppedHash}
          AND id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
        RETURNING id`);
      return withheld.length > 0 ? "withheld" : "none";
    });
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
    const valid = { ...parsed.data, namedDrops: parsed.data.kept.length > 0 };
    const brain = valid.record === "brainItem";
    const drive = brain && valid.confirmEmpty;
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
        .select({ leaseEnds: staged.leaseEnds, namedDrops: staged.namedDrops })
        .from(staged)
        .get();
      if ((current?.leaseEnds ?? 0) > valid.leaseEnds) {
        return { outcome: "stale" };
      }
      // A listing's (or relist's) first page starts a new one: what the
      // last reached is no longer its own.
      if (
        valid.stream !== "changes" &&
        valid.hasMore &&
        valid.from !== null &&
        digest !== null &&
        reached(tx, digest)
      ) {
        return { outcome: "cycle" };
      }
      const pageId = crypto.randomUUID();
      const sequence = nextSequence(tx);
      replaceStaged(tx, current?.namedDrops ?? false, {
        pageId,
        sequence,
        stream: valid.stream,
        from: valid.from,
        after: valid.after,
        checkpoint: valid.checkpoint,
        checkpointDigest: digest,
        hasMore: valid.hasMore,
        leaseEnds: valid.leaseEnds,
        readAt: valid.readAt,
        whole: valid.whole,
        namedDrops: valid.namedDrops,
        confirmEmpty: valid.confirmEmpty,
      });
      // The last of an id the page names twice counts; a deletion over
      // all.
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash, part_of)
        SELECT json_extract(value, '$.id'), json_extract(value, '$.hash'),
          json_extract(value, '$.partOf')
        FROM json_each(${JSON.stringify(valid.records)}) WHERE true
        ON CONFLICT (id) DO UPDATE SET
          hash = excluded.hash, part_of = excluded.part_of`);
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash)
        SELECT value, NULL FROM json_each(${JSON.stringify(valid.deleted)})
        WHERE true
        ON CONFLICT (id) DO UPDATE SET hash = NULL, part_of = NULL`);
      // Core can retain files across an index reset. Remember every named
      // Brain drop for later deletion, without granting content access.
      tx.run(sql`
        INSERT INTO ${stagedRecords} (id, hash, part_of)
        SELECT k.value, ${brain ? droppedHash : sql`r.hash`}, r.part_of
        FROM json_each(${JSON.stringify(valid.kept)}) k
        LEFT JOIN ${records} r ON r.id = k.value
        WHERE r.id IS NOT NULL OR ${brain ? 1 : 0}
        ON CONFLICT (id) DO NOTHING`);
      // A record part of one the page deletes goes with it, as its commit
      // and core have it (`goWithParents`): it is no record of the page.
      tx.run(sql`
        DELETE FROM ${stagedRecords}
        WHERE hash IS NOT NULL
          AND part_of IN (SELECT id FROM ${stagedRecords} WHERE hash IS NULL)`);
      if (valid.stream === "relist" && valid.from !== null) {
        keepNewer(tx);
      }
      const changed = tx
        .all<{ id: string }>(
          sql`
          SELECT s.id FROM ${stagedRecords} s
          LEFT JOIN ${records} r ON r.id = s.id
          WHERE s.hash <> ${droppedHash} AND (r.hash IS NULL OR r.hash <> s.hash)
          ORDER BY s.id`
        )
        .map(({ id }) => id);
      // Core can hold items this index never saw (kept from before it was
      // erased). Forward every explicit listing refusal and drive deletion,
      // even on a new index.
      const deleted = tx
        .all<{ id: string }>(
          sql`
          SELECT s.id FROM ${stagedRecords} s
          WHERE s.hash IS NULL
            AND (${valid.stream !== "changes" || drive ? 1 : 0}
              OR EXISTS (SELECT 1 FROM ${records} r WHERE r.id = s.id)
              OR EXISTS (SELECT 1 FROM ${records} r WHERE r.part_of = s.id))
          ORDER BY s.id`
        )
        .map(({ id }) => id);
      return {
        outcome: "staged",
        pageId,
        sequence,
        changed,
        deleted,
        ...stagedEnd(tx, valid),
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
        .select({ leaseEnds: staged.leaseEnds, namedDrops: staged.namedDrops })
        .from(staged)
        .get();
      if ((current?.leaseEnds ?? 0) > leaseEnds) {
        return "stale";
      }
      const pageId = crypto.randomUUID();
      const sequence = nextSequence(tx);
      const hasMore = holdsTombstones(tx, deletionsPerPage);
      replaceStaged(tx, current?.namedDrops ?? false, {
        pageId,
        sequence,
        stream: "deletions",
        from: null,
        // Where the index stands, as every page's: so it waits for its
        // commit as theirs do (`awaitedStream`).
        after: stateOf(tx).committed,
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
   * listing didn't see if complete, and moves the changes on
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
   * Another page staged, or none, changes nothing (`none`): so, as for a
   * commit, nothing of a source erased here, whose pages the erase
   * removed. A page of the relist counts as its failed read, against
   * `relist`'s limit, as `relistFailed` counts one ([failures]).
   */
  async discard(
    pageId: string,
    relist: { limit: number; retryAt: number }
  ): Promise<"discarded" | RelistCount | "none"> {
    const db = await this.#open();
    return db.transaction((tx) => {
      const page = tx
        .select({ stream: staged.stream, namedDrops: staged.namedDrops })
        .from(staged)
        .where(eq(staged.pageId, pageId))
        .get();
      if (page === undefined) {
        return "none";
      }
      discardStaged(tx, page.namedDrops);
      // [failures]: a relist's page core won't take counts as its failed
      // read, so the same page is never read again and again for good.
      return page.stream === "relist"
        ? countRelistFailure(tx, { kind: "failed", ...relist })
        : "discarded";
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
   * Where the sync stands, in one read: each stream's checkpoint, the page
   * committed last (`after`), and the relist's schedule: when the source
   * was listed last (`listedAt`, null before its first listing finished
   * here), the time before which no relist begins (`relistAfter`), and
   * whether the next page of the relist under way is due before the
   * changes' (`relistTurn`): never while a page of another stream waits
   * for its commit (`awaitedStream`).
   */
  async standing(): Promise<Standing> {
    const db = await this.#open();
    return db.transaction((tx) => {
      const current = stateOf(tx);
      return {
        changes: checkpointOf(tx, "changes"),
        listing: checkpointOf(tx, "listing"),
        relist: checkpointOf(tx, "relist"),
        after: current.committed,
        listedAt: current.listedAt,
        relistAfter: current.relistAfter,
        relistTurn:
          current.relistTurn && [null, "relist"].includes(awaitedStream(tx)),
      };
    });
  }

  /**
   * Counts a failed read of the relist begun at `at` ([failures]): a
   * page that failed (`failed`), one whose cursor can't be gone on from
   * (`lost`), which gives up the relist's cursor so the next relist starts
   * from none, or one that leads back to a checkpoint the relist already
   * reached (`cycle`), which reading again never mends. A cycle, or the
   * `limit`th failure since the relist began, gives the relist up until
   * `retryAt`. None deletes anything, nor touches the changes or the
   * restart mark. Each moves the page committed last on, so the same
   * failure is never counted twice. `stale` for a read the index moved on from
   * since it began (`standsAt`), where no relist may run (a listing under
   * way, or no changes to read on from), where a read whose lease ends
   * later than this one's (`leaseEnds`) staged its page, as `stage` keeps
   * it, or while a page waits for its commit (`awaitedStream`); and
   * `erased` for a source erased here: none changes anything but a
   * relist's own page waiting, which gives the changes the turn.
   */
  async relistFailed(
    at: ReadPosition,
    failure: {
      kind: "failed" | "lost" | "cycle";
      limit: number;
      retryAt: number;
      leaseEnds: number;
    }
  ): Promise<"counted" | "given_up" | "stale" | "erased"> {
    const db = await this.#open();
    return db.transaction((tx) => {
      if (erasedFor(tx, at.source)) {
        return "erased";
      }
      const current = tx
        .select({ leaseEnds: staged.leaseEnds })
        .from(staged)
        .get();
      if (
        at.stream !== "relist" ||
        !standsAt(tx, at) ||
        !relistMayRun(tx) ||
        (current?.leaseEnds ?? 0) > failure.leaseEnds
      ) {
        return "stale";
      }
      const awaited = awaitedStream(tx);
      if (awaited !== null) {
        // The relist's own page waiting: the changes' turn next, the page
        // committed last kept, so its commit still lands; one lost for
        // good is replaced by the changes' next page, which a relist
        // failing there never starves.
        if (awaited === "relist") {
          tx.update(state)
            .set({ relistTurn: false })
            .where(eq(state.id, 1))
            .run();
        }
        return "stale";
      }
      return countRelistFailure(tx, failure);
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

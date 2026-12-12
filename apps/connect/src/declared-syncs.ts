import {
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  isWhole,
  syncContentMethod,
  syncContentResultSchemaOf,
  syncPageLimits,
} from "@grasp-os/runtime/connector";
import type {
  SyncContentResult,
  SyncMode,
  SyncPollResult,
} from "@grasp-os/runtime/connector";
import {
  brainPagePartSchema,
  connectErrors,
  connectionErrors,
} from "@grasp-os/shared/connect";
import type { BrainPagePart } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { Json } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import {
  maxEventDataBytes,
  maxEventPayloadLength,
  maxPollEvents,
} from "@grasp-os/shared/poll-limits";
import { readerProofMaxAgeMs } from "@grasp-os/shared/source-readers";
import {
  syncContentRequestSchema,
  syncErrors,
  syncReaderSchema,
  syncWithholdRequestSchema,
} from "@grasp-os/shared/sync";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import { recordsChangedSchema } from "@grasp-os/shared/workflows";
import type { RecordsChanged } from "@grasp-os/shared/workflows";
import { and, eq, ne, not, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { brainMayRead } from "./brain-places.ts";
import type { Connection } from "./connections.ts";
import { contentServer } from "./connectors.ts";
import { connectorEvents, connections, eventSources } from "./db/schema.ts";
import {
  declaredSyncOf,
  pollDeclaredSync,
  reportsDeclared,
} from "./declared-events.ts";
import type { DeclaredEvent } from "./declared-events.ts";
import { ownerErased } from "./erased-people.ts";
import { SourceError, maxWaitMs } from "./event-kinds.ts";
import type { EventSource, ReadEvent, RequestBudget } from "./event-kinds.ts";
import { McpError } from "./mcp.ts";
import { recordHash, syncIndex } from "./sync-index.ts";
import type {
  CommitOutcome,
  DeletionPage,
  IndexStream,
  ReadPosition,
  Refusal,
} from "./sync-index.ts";
import { ownReaderOf } from "./sync.ts";
import { pausedWait } from "./tokens.ts";

// A sync a release's connector declares (runtime/connector's event.ts
// `sync`), read where a listener names it, as declared events are
// (events.ts): one page a poll, from where the source's index says
// (sync-index.ts), staged there, told to core as `records.changed` in
// connect's outbox (`recordsChangedSchema`), and committed. Offered as no
// trigger's event yet (declared-events.ts `declaredSyncOf`): until a page
// can reach a run (GRA-2311's step 6), production polls nothing here.
//
// One poll of a source, in order:
//
// 0. The deletions a finished listing found, if any are left: the next
//    page of them (`nextDeletions`) is the poll's page, read from no
//    vendor, kept and committed as any page from step 4 on. The source
//    reads on only once they all went, so core hears of a record's
//    deletion before any change read after the listing.
// 1. Where it reads on from. A listing under way goes on; a source that
//    lost its place (`lost_at`: a `restart`, or changes that left a
//    record out) lists from the start; one whose changes have a
//    checkpoint reads them; any other lists from the start. Once a day,
//    at the source's own time (`relistDueAt`), its relist (sync-index.ts)
//    reads it in full alongside its changes, a page of each in turn
//    (`syncPositionOf`), and deletes what it didn't see.
// 2. The page, read in a fresh isolate of the connector, checked as
//    outside input (declared-events.ts `pollDeclaredSync`). A page that
//    failed stages nothing and sends nothing; the next poll reads it
//    again. A `restart` gives up the listing under way (`restart(at)`); a
//    second one before a page of changes committed since, one on the
//    checkpoint the restart's own listing ended with included, fails the
//    source outright (events.ts `failSyncRead`), as does each after it
//    until changes are read: its owners are told once, and it is read
//    only daily, until a page of its changes is kept, its listing
//    finishing in between telling nothing again.
// 3. Staged in the index, each record by its hash, which answers what
//    changed: an unchanged record is never sent again. Each record the
//    page left out is kept as the index has it, never deleted. Not for a
//    connection whose owner's erasure began.
// 4. Kept by events.ts in one batch with its audit event: the page's
//    changed records and deleted IDs as `records.changed`, in as many
//    parts as keep each within what core takes of an event
//    (`maxEventPayloadLength`), and where the source stands. A page of
//    the Brain's says too which stream it was read from and whether more
//    of it follow (`brainPagePartSchema`), and a listing's end is told
//    the Brain even where nothing it saw changed, so core knows it ended.
// 5. Committed only once core took the whole page: by connect's ack that
//    removes the page's last event from the outbox (events.ts
//    `ackConnectorEvents`, `commitTakenPage`). A page with no events never
//    reaches the outbox and is committed at once (`commit`), only if that
//    batch wrote. The source reads its next page only once no event of
//    the one before is left in the outbox, so its pages reach core in
//    order, one at a time.
//
// The ways it can go wrong, and how each is closed:
//
// - A crash between staging and the outbox: the staged page is replaced
//   by the next stage, read from the same place. Nothing was sent.
// - A page core never takes in full because one of its events was
//   rejected or failed too often. The index doesn't move: the ack
//   discards the page (`discardPage`) before the rest of the page's
//   events go with the one dropped, and no other event of the source, so
//   no ack that overlaps it commits it. The same page is read again from
//   the same place, staged again with a higher sequence, and its changes
//   sent again, under the same event IDs if nothing changed meanwhile
//   (`pageDigest`). An index the ack can't reach drops nothing of its
//   source: the events wait as failed ones do.
// - A source that ended (its place no longer listened to, its connection
//   disconnected, its owner erased) while a page of it was read, staged,
//   kept or taken by core: its index is erased for it (`eraseIndexOf`)
//   before its row and its waiting events go (events.ts `stopSource`,
//   person-erasure.ts), and refuses every write of it from then on, so
//   the read stages nothing, or what it staged is gone, and no ack
//   commits it. One whose stop died after the erase, its row left while
//   a trigger still listens there, is stopped by its next read before
//   its vendor is asked anything (`nextDeletions` answers `erased`), so
//   it neither calls the vendor nor counts its failures. A source picked
//   again at the same place is another: it lists from the start, under
//   other event IDs. Connecting again makes a new connection with its own
//   index.
// - A crash in the ack between removing the page's last events and the
//   commit, or a commit that fails: the index didn't move, and the page is
//   read again and sent again, nothing lost. Read from the same place
//   with the same content, its events have the same IDs (`pageDigest`),
//   so core's start key knows them and no trigger runs twice for them;
//   one changed since the read before is another page, with other IDs.
//   Not one changed back to an earlier read's content: two commits lost
//   in a row at one place, with the whole page reverted between them,
//   give the third read the first's IDs, core skips it as started, and
//   the commit lands; core's last view of a record is the second read's
//   until the record changes again. Like the reverted record the index
//   names (sync-index.ts), it needs commits lost, and loses no record.
// - Two syncs reading one source at once: the first holds the source's
//   lease until it kept its page, or, for a page with no events, until
//   its commit. Should it outlive the lease before it kept its page, it
//   keeps nothing (events.ts keeps a sync's page only under its lease, and
//   only while no other page of the source is in the outbox) and stages
//   nothing over the second's page (the index keeps the page of the read
//   whose lease ends later). Should it outlive the lease between keeping
//   a page with no events and committing it, the second stages from the
//   same place, replacing the first's, whose commit is then `stale`:
//   nothing was sent, nothing lost.
// - The source dropped, or its owner's erasure begun, while its page was
//   read: the batch writes nothing, so the index commits nothing, and a
//   page read after the erasure began is never staged.
// - A page over what an event may carry: a valid page is up to some
//   1.7 MB of records and IDs, an event's payload at most 64 Ki
//   characters. Its changes go as parts, each within that by
//   construction (a record is at most 16 KiB), in the page's order, in
//   one batch, and the index commits the page once.
// - A part larger than a run's input may be. A trigger's run gets what
//   its mapping takes of a part, and a run's input is at most 128 KiB of
//   UTF-8 (core's `functionArgsBytes`): a start past it is refused for
//   good, and the part's records are lost to that trigger. Within 64 Ki
//   characters, a part of text outside ASCII is up to some 192 KiB of
//   UTF-8, so parts are cut by their UTF-8 bytes, at most
//   `maxEventPayloadLength` of them: never more characters than bytes, so
//   within what core takes of an event too, and half a run's input.
// - A listing that goes round, its checkpoints coming back: the index
//   refuses the page (`cycle`), and the source fails outright: its
//   owners are told, and it is read only daily.
// - A listing whose page keeps failing: each `failedLimit`th failure in a
//   row of its source (events.ts) gives the listing up
//   (`abandonFailedListing`), deleting nothing, and the
//   source lists from the start again, with a fresh cursor, which helps
//   when the failure is tied to the listing's cursor. A listing runs only
//   while the source lost its place or has no changes to read on from,
//   and giving up changes neither, so its changes stay held back until a
//   listing finishes. Once given up, the pages read again up to the one
//   that fails, and its last if it finishes, leave its failures as they
//   were (events.ts `failuresKept`), so the stretch counts on to its
//   limit (events.ts
//   `syncFailedLimit`), where its owners are told once (`failing_told_at`)
//   and it is read only daily. A listing that fails for a broken token is
//   given up so too, and once the token is fixed the whole listing is
//   read again from the start, not resumed.
// - A listing that saw nothing: as an outage or a token that lost its
//   scope answers one, it may be no listing at all. It finishes and
//   deletes nothing (sync-index.ts), and the changes read on from where
//   it ends, so what changed between the checkpoint before it and its
//   start is never read. Staging its last page says so (sync-index.ts
//   `emptyListing`), and the audit log records it with that page's
//   keeping, in the same batch, before the commit: never lost, at least
//   once (events.ts `keepRead`). A page kept whose commit is then refused
//   may so leave a record of a gap that never was: the accepted price of
//   recording first.
// - A listing cut short. A page that failed is never committed, and one
//   given up deletes nothing; only a listing's own last page, committed,
//   turns what it didn't see into deletions. One that left out a record
//   it couldn't name deletes it, and the next listing brings it back.
// - A page of deletions core never takes, or a commit of it lost: the
//   index keeps them until a page of them is committed, and the next poll
//   stages the same again, under the same event IDs (`pageDigest`, with
//   the page committed last, so a record deleted again after it came back
//   is another event). Staged only by a read whose lease ends no sooner
//   than the one that staged the page staged now, as a records page.
// - A relist that tells core an older version than it has: a relist's
//   page read before a change of the same record, committed after it. The
//   index keeps the change's version over every relist page after it, and
//   never brings back what a change deleted while the relist went on
//   (sync-index.ts [newer]), each checked in the commit it guards.
// - A relist that holds the changes back: it runs alongside them, one
//   page each in turn, and reads only on its turn, so a relist that fails
//   on every page still lets a page of changes through between each two.
// - A relist that fails the source: its `restart` gives up the relist
//   alone (`RelistLostError`), never the source's place; a page that
//   leads back to a checkpoint it already reached, or `failedLimit`
//   failures since it began, restarts included, give it up until its next
//   time of day (`countRelistFailure`), so a relist that fails past its
//   first page never goes round for good. It touches none of the source's
//   failures, wait or told mark: a failed page of it waits the poll
//   interval, and none is read while the source's changes fail, so it
//   neither holds them back nor ends their stretch of failing, told once.
// - A relist page that left out a record it couldn't name: that relist
//   deletes nothing at its end (sync-index.ts [empty]).
// - A relist that saw nothing: as a listing that saw nothing, it deletes
//   nothing and is recorded as a gap.
// - Every source relisting at once: each relists at a time of day from a
//   hash of its connection, type and place, so a connection's sources
//   spread over the day.

/** The bytes of `text` as UTF-8: what a part is measured in. */
const utf8Length = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

/**
 * The most bytes of a part's JSON around its records and IDs: the widest
 * sequence, part numbers no wider than a page's records and IDs, as each
 * part holds one at least, and a page of the Brain's widest stream,
 * whether more follow, whether it ends a complete listing, when that
 * began, and its source, a UUID (`brainPagePartSchema`). All ASCII.
 */
const partBaseLength = utf8Length(
  JSON.stringify({
    sequence: Number.MAX_SAFE_INTEGER,
    part: 2 * maxPollEvents,
    parts: 2 * maxPollEvents,
    records: [],
    deleted: [],
    stream: "deletions",
    more: false,
    complete: false,
    began: Number.MAX_SAFE_INTEGER,
    source: "00000000-0000-0000-0000-000000000000",
  } satisfies BrainPagePart)
);

/**
 * The most bytes a record takes in a part, with its comma: its JSON is at
 * most `maxEventDataBytes` of UTF-8 (the runtime's check).
 */
const recordLengthMax = maxEventDataBytes + 1;

/**
 * The most bytes a deleted ID takes in a part: at most
 * `syncItemLimits.idLength` UTF-16 units, each at worst six bytes of JSON
 * (a control character's `\u` and four digits; any other unit takes three
 * at most), its quotes and its comma.
 */
const idLengthMax = 6 * syncItemLimits.idLength + 3;

/**
 * The most parts a page is written as (`partsOf`): 47 at these limits. A
 * part is closed only when the next record or ID wouldn't fit, so each but
 * the last holds more than the cap less its base and the largest item, of
 * a page's `maxPollEvents` records and as many IDs at most. Events.ts
 * reads a source only with room for this many in the outbox.
 */
export const pagePartsMax =
  1 +
  Math.floor(
    (maxPollEvents * (recordLengthMax + idLengthMax)) /
      (maxEventPayloadLength -
        partBaseLength -
        Math.max(recordLengthMax, idLengthMax))
  );

/** A page's record's `id`, a string as `syncPollResultSchemaOf` checked. */
const idOf = (record: Record<string, Json>): string => {
  const { id } = record;
  if (typeof id !== "string") {
    throw new TypeError("A checked record has a string id");
  }
  return id;
};

/**
 * The record `record` of `sync` is part of, as a Brain item names it
 * (`partOf`: an attachment's message), for the index to take it with that
 * one; null for one that names none or itself, which core takes as
 * none, and for any record of a sync that carries no Brain items, whose
 * fields mean what its connector says.
 */
const partOfRecord = (
  sync: DeclaredEvent,
  record: Record<string, Json>
): string | null => {
  const { partOf } = record;
  return sync.declared.record === "brainItem" &&
    typeof partOf === "string" &&
    partOf !== "" &&
    partOf !== idOf(record)
    ? partOf
    : null;
};

/**
 * Whether core keeps `record`, a Brain item of a person's own connection
 * whose own account its readers name as `own`, for readers paired with the
 * connection (core's brain-sync.ts `planOf`, synced-pairs.ts): a file of
 * its own, not part of another item, whose readers name someone besides
 * that account. Mail, events, attachments and a file only its owner opens
 * stay in the owner's own store, which keeps no pairs.
 */
const paired = (
  sync: DeclaredEvent,
  record: Record<string, Json>,
  own: string | null
): boolean => {
  const { kind, readers } = record;
  if (
    kind !== "file" ||
    own === null ||
    partOfRecord(sync, record) !== null ||
    !Array.isArray(readers)
  ) {
    return false;
  }
  const owner = own.normalize("NFC").toLowerCase();
  return readers.some((each) => {
    const reader = syncReaderSchema.safeParse(each);
    if (!reader.success || reader.data.kind === "link") {
      return false;
    }
    return !(
      reader.data.kind === "account" &&
      reader.data.id.normalize("NFC").toLowerCase() === owner
    );
  });
};

/**
 * What the index hashes of `record` (`recordHash`), so a record is sent
 * again when what core places it by changes: the record, and for a Brain
 * item of a person's own connection that names its readers, the
 * connection's own account as they name it (`ownReaderOf`), which core
 * tells the owner's own files from shared ones by. A renewal that first
 * confirms the account's address, or confirms another after a rename,
 * sends each such item again, at the latest with the daily relist, to
 * cross to the store it now goes to.
 *
 * And, for an item core keeps for paired readers (`paired`), how it keeps
 * them (`readers`): since it keeps each shared file for its readers paired
 * with the connection (core's synced-pairs.ts), every such item indexed
 * before is sent again once, at its source's next relist, so core pairs
 * its readers. Core re-reads no content for it: an item at the version it
 * holds only has its readers given again. No other item's hash changes,
 * so nothing else is sent again.
 */
const hashedOf = (
  sync: DeclaredEvent,
  connection: HashedBy,
  record: Record<string, Json>
): Json => {
  if (
    sync.declared.record !== "brainItem" ||
    connection.ownerUserId === null ||
    record.readers === undefined ||
    record.readers === null
  ) {
    return record;
  }
  const ownReader = ownReaderOf(connection);
  return paired(sync, record, ownReader)
    ? { record, ownReader, readers: "paired" }
    : { record, ownReader };
};

/** One poll's page of a source, staged in its index: what events.ts keeps, and the commit. */
export interface SyncRead {
  /** The stream it was read from, or `deletions` for a page of a listing's deletions. */
  stream: IndexStream | "deletions";
  /** The page's `records.changed` events: none when nothing changed. */
  events: ReadEvent[];
  /**
   * The IDs of the records it changed and deleted, for the audit log,
   * which names one longer than an event's ID by its hash (events.ts
   * `eventIdOf`).
   */
  provenance: string[];
  changed: number;
  deleted: number;
  hasMore: boolean;
  /** Records its connector's server left out. */
  dropped: number;
  /** Whether its changes left out a record, so the source lists again. */
  relist: boolean;
  /**
   * For the last page of a listing that saw no record, how many records
   * the index holds and keeps (sync-index.ts `StageOutcome`).
   */
  emptyListing?: number;
  /**
   * Commits the page, once it is kept: only for one with no events, which
   * no ack ever commits (`commitTakenPage`).
   */
  commit: () => Promise<CommitOutcome>;
}

/**
 * A poll whose sync answered `restart`: the failure to count, and, but
 * for one after the source failed (`stillFailed`), the restart mark to
 * move once it is counted. Never before: a failure not counted (another
 * read took the source's lease, or connect stopped in between) leaves the
 * mark as it was, and the next read gets the same answer. Connect
 * stopping after the count but before the mark has the next restart
 * counted with the same answer again, so a source failed by restarting
 * may be recorded failed twice: at least once, as the outbox delivers.
 */
export interface SyncRestart {
  restart: SourceError;
  mark?: () => Promise<boolean>;
}

/**
 * Why a poll staged nothing: the index refused the page (`Refusal`), or
 * the source was erased there (`erased`: it ended, and is to be stopped),
 * or the connection's owner's erasure began, or the connection is gone
 * (`gone`).
 */
export type NotStaged = Refusal | "erased" | "gone";

/** The index of `source`, by its connection, type and part. */
const indexOf = (
  env: Env,
  source: Pick<EventSource, "connectionId" | "type" | "resource">
) =>
  syncIndex(env, {
    connectionId: source.connectionId,
    feed: source.type,
    place: source.resource,
  });

/**
 * Erases the index of `source`, which ended, for good (sync-index.ts
 * `erase`): before its row goes, which lists the index until then. Again
 * changes nothing.
 */
export const eraseIndexOf = async (
  env: Env,
  source: Pick<EventSource, "id" | "connectionId" | "type" | "resource">
): Promise<void> => {
  await indexOf(env, source).erase(source.id);
};

/**
 * How often a source is listed again in full: once a day, the age a
 * copied reader list may reach (`readerProofMaxAgeMs`, one constant for
 * both, as core's own sync's `relistMs`). Some changes come with no signal
 * from the vendor (Microsoft gives none for unsharing one file): a relist
 * is what tells core of them, and of a record gone without a trace.
 */
export const relistMs = readerProofMaxAgeMs;

/**
 * When `source`, listed last at `listedAt` (null for never, or before the
 * index kept it), is due to be listed again: at its own time of day, from
 * a hash of its connection, type and place, so that many sources don't
 * relist in the same sync; the first such time after it was listed, so
 * always within `relistMs` of it. One never listed is due now.
 */
export const relistDueAt = async (
  source: Pick<EventSource, "connectionId" | "type" | "resource">,
  listedAt: number | null
): Promise<number> => {
  if (listedAt === null) {
    return 0;
  }
  const hash = await sha256Hex(
    JSON.stringify([source.connectionId, source.type, source.resource])
  );
  const phase = Number.parseInt(hash.slice(0, 12), 16) % relistMs;
  const since = (((listedAt - phase) % relistMs) + relistMs) % relistMs;
  return listedAt - since + relistMs;
};

/**
 * A relist (sync-index.ts) that can't read on from its cursor: the
 * vendor's `restart`, or a page that leads back to a checkpoint it
 * already reached. A failure of the relist alone: never the sync's
 * `resync`, which would have its source lose its place and list from the
 * start, holding its changes back. The next relist starts from none, at
 * once for a restart, at its next time of day for a cycle, which reading
 * again never mends (`countRelistFailure`).
 */
export class RelistLostError extends SourceError {
  /** Whether a page led back to a checkpoint the relist already reached. */
  readonly cycled: boolean;

  constructor(cause: SourceError, cycled: boolean) {
    super(cause.message, { retryAfterMs: cause.retryAfterMs });
    this.name = "RelistLostError";
    this.cycled = cycled;
  }
}

/** What a failed read of a relist was, as `relistFailed` counts it. */
const relistFailureOf = (error: unknown): "failed" | "lost" | "cycle" => {
  if (!(error instanceof RelistLostError)) {
    return "failed";
  }
  return error.cycled ? "cycle" : "lost";
};

/**
 * Counts a failed read of the relist `began` read against the relist
 * alone (sync-index.ts `relistFailed`), never its source (events.ts):
 * `RelistLostError` gives up its cursor, and a cycle, or the `limit`th
 * failure since the relist began, gives it up until its next time of day
 * after `now`, which is logged. Nothing for a read of another stream, nor
 * for a read whose lease (`leaseEnds`) a later read's outlasts.
 */
export const countRelistFailure = async (
  env: Env,
  source: EventSource,
  began: ReadPosition,
  error: unknown,
  { limit, now, leaseEnds }: { limit: number; now: number; leaseEnds: number }
): Promise<void> => {
  if (began.stream !== "relist") {
    return;
  }
  const retryAt = await relistDueAt(source, now);
  const counted = await indexOf(env, source).relistFailed(began, {
    kind: relistFailureOf(error),
    limit,
    retryAt,
    leaseEnds,
  });
  if (counted === "given_up") {
    log.error("events.sync_relist_given_up", {
      type: source.type,
      retryAt,
    });
  }
};

/**
 * Where a read of `source` at `now` begins, as its index and its
 * `lost_at` say: the stream, the checkpoint it reads from (null for its
 * start) and the page committed last. A listing under way goes on, and a
 * source that lost its place or has no changes to read on from lists from
 * the start. Otherwise its changes, but for its relist (sync-index.ts),
 * on its turn, once a page of changes committed since its last page or
 * failure: the next page of the one under way, or one from the start once
 * due (`relistDueAt`, and not before `relist_after`). So a relist that
 * fails, however often, never holds the changes back. None while the
 * source's changes fail (its `failures`) or are rate limited (its
 * `limited_since`): a relist touches none of the source's failures, wait
 * or told mark (events.ts), so it never ends or hides their stretch of
 * failing, nor of being limited.
 */
export const syncPositionOf = async (
  env: Env,
  source: EventSource,
  now: number
): Promise<ReadPosition> => {
  const standing = await indexOf(env, source).standing();
  const at = (stream: IndexStream, from: string | null): ReadPosition => ({
    source: source.id,
    stream,
    from,
    after: standing.after,
  });
  if (
    standing.listing !== null ||
    source.lostAt !== null ||
    standing.changes === null
  ) {
    return at("listing", standing.listing);
  }
  if (
    !standing.relistTurn ||
    source.failures > 0 ||
    source.limitedSince !== null
  ) {
    return at("changes", standing.changes);
  }
  if (standing.relist !== null) {
    return at("relist", standing.relist);
  }
  const due = Math.max(
    await relistDueAt(source, standing.listedAt),
    standing.relistAfter ?? 0
  );
  return now >= due ? at("relist", null) : at("changes", standing.changes);
};

/**
 * From when a read of `source` may read its relist again, as
 * `syncPositionOf` would begin it: at once (0) while one is under way,
 * else once its next is due. For a source whose changes read on, no
 * listing under way: events.ts waits no longer than this between its
 * quiet polls, so a relist starts on time.
 */
export const relistReadAt = async (
  env: Env,
  source: EventSource
): Promise<number> => {
  const standing = await indexOf(env, source).standing();
  if (standing.relist !== null) {
    return 0;
  }
  return Math.max(
    await relistDueAt(source, standing.listedAt),
    standing.relistAfter ?? 0
  );
};

/**
 * What each part of a page of the Brain's says of the page beside its
 * records (`brainPagePartSchema`): the stream it was read from, a relist
 * told as the listing it is, whether that stream has more pages, whether
 * it ends a listing that saw every record of its place, and some, and the
 * source that read it.
 */
type BrainTold = Pick<
  BrainPagePart,
  "stream" | "more" | "complete" | "began" | "source"
>;

/**
 * What a page of `source`, read from `stream` with `hasMore` after it,
 * tells core beside its records: for a source of the Brain's, its stream,
 * whether more follow, whether it ends a listing that saw every record of
 * its place, and some (`complete`: as its index deletes what that listing
 * didn't see, sync-index.ts `endsComplete`, core may take out what it
 * didn't name) and when that listing began (`began`), and the source
 * itself (`BrainTold`), so core knows a source started again, its index
 * erased, from the one it applied pages of; nothing for a workflow's, whose triggers get its records alone
 * (`recordsChangedSchema`).
 */
const toldOf = (
  source: Pick<EventSource, "consumer" | "id">,
  stream: IndexStream | "deletions",
  {
    hasMore,
    complete,
    began,
  }: { hasMore: boolean; complete: boolean; began?: number }
): BrainTold | undefined => {
  if (source.consumer !== "brain") {
    return undefined;
  }
  return {
    stream: stream === "relist" ? "listing" : stream,
    more: hasMore,
    complete,
    ...(complete && began !== undefined ? { began } : {}),
    source: source.id,
  };
};

/**
 * `changes` as the payloads of one page, `sequence`: as many parts as keep
 * each within `maxEventPayloadLength` bytes of UTF-8 JSON, each record and
 * ID in one of them, in order, each checked as core reads it, with what a
 * page of the Brain's says beside them (`told`). One part at least, with
 * no records where `changes` has none.
 */
const partsOf = (
  sequence: number,
  changes: Pick<RecordsChanged, "records" | "deleted">,
  told: BrainTold | undefined
): (RecordsChanged | BrainPagePart)[] => {
  // Each part is at most its base and its records' and IDs' JSON, a
  // comma each, all counted in bytes.
  let current: Pick<RecordsChanged, "records" | "deleted"> = {
    records: [],
    deleted: [],
  };
  const parts = [current];
  let length = partBaseLength;
  /** The part `item` goes in: the last, or a new one where it wouldn't fit. */
  const partFor = (item: Json): typeof current => {
    const size = utf8Length(JSON.stringify(item)) + 1;
    if (
      length + size > maxEventPayloadLength &&
      current.records.length + current.deleted.length > 0
    ) {
      current = { records: [], deleted: [] };
      parts.push(current);
      length = partBaseLength;
    }
    length += size;
    return current;
  };
  for (const record of changes.records) {
    partFor(record).records.push(record);
  }
  for (const id of changes.deleted) {
    partFor(id).deleted.push(id);
  }
  return parts.map((part, at) => {
    const payload = { sequence, part: at + 1, parts: parts.length, ...part };
    return told === undefined
      ? recordsChangedSchema.parse(payload)
      : brainPagePartSchema.parse({ ...payload, ...told });
  });
};

/**
 * What names a page's events to core (`pageDigest`): where it was read
 * from and what it read.
 */
interface ReadPage {
  source: Pick<EventSource, "connectionId" | "type" | "resource">;
  position: {
    stream: IndexStream | "deletions";
    from: string | null;
    after: string | null;
  };
  records: readonly { id: string; hash: string }[];
  deleted: readonly string[];
  kept: readonly string[];
  checkpoint: string | null;
  hasMore: boolean;
}

/**
 * The ID a page's events share before their part (`${digest}.${part}`),
 * the same exactly when the page is read again from the same place with
 * the same content, so core's start key (connection and event ID) knows a
 * page sent again: after connect stopped between core's ack and the
 * commit, or a sync read the source in between, or a commit that failed.
 * What core is told makes it another: a record's hash (any change of a
 * record), an ID deleted or left out, and the place it was read from, the
 * index's page committed last (`after`) included, which an erase or a
 * listing given up moves on. One limit: a page read again with exactly
 * the content of an earlier read at the same place has that read's IDs,
 * though another read came between (see the threat model above).
 *
 * The checkpoint it leads to and whether more follow are no part of what
 * core is told, and core needs neither: they are a trade. On a stream of
 * changes they narrow that limit, a page whose records reverted but whose
 * vendor's checkpoint moved on getting other IDs. But a vendor that
 * answers a fresh checkpoint on every call (a time watermark, a delta
 * link) gives a page read again other IDs too, and a trigger runs twice
 * for it, as before these IDs. Kept so: a second run is the safer
 * failure than a change skipped. Its outbox key stays the index's page's
 * own (`key`), which the ack commits by.
 *
 * The SHA-256 (`crypto.subtle`) of the UTF-8 of this JSON array, in this
 * order: the text `grasp.sync-page.v1`; the source's connection, type and
 * part (the empty text for the account's own); the stream (`changes`,
 * `listing`, `relist`, or `deletions` for a page of a listing's
 * deletions, read from no checkpoint, with no records, IDs left out or
 * checkpoint); the checkpoint read from and the page committed last, each
 * null for none; an array of
 * `[id, hash]` for each record in the page's order; the deleted IDs in
 * the page's order; the IDs left out, sorted by UTF-16 code units; the
 * checkpoint it leads to, or null; and whether more follow. Strings,
 * nulls, booleans and arrays only: JSON quotes and escapes every string
 * and brackets every array, so two different inputs never make the same
 * text. Lowercase hexadecimal.
 */
const pageDigest = async (page: ReadPage): Promise<string> =>
  await sha256Hex(
    JSON.stringify([
      "grasp.sync-page.v1",
      page.source.connectionId,
      page.source.type,
      page.source.resource,
      page.position.stream,
      page.position.from,
      page.position.after,
      page.records.map(({ id, hash }) => [id, hash]),
      page.deleted,
      page.kept.toSorted(),
      page.checkpoint,
      page.hasMore,
    ])
  );

/** What of a connection its records are hashed by (`hashedOf`). */
type HashedBy = Pick<
  Connection,
  "provider" | "ownerUserId" | "accountId" | "verifiedEmail"
>;

/**
 * `connection` as it is once its page is read, if `source` of it is still
 * there to read for as the page is about to be staged: its connection not
 * removed nor disconnected, nor its owner's erasure begun; and a source
 * of the Brain's still where it may read (brain-places.ts
 * `brainMayRead`), so a place an admin unpicked while the vendor answered
 * stages nothing. Its account as the read left it: a renewal during the
 * read may have confirmed its address.
 */
const stillReadFor = async (
  env: Env,
  connection: Connection,
  source: EventSource
): Promise<HashedBy | undefined> =>
  await drizzle(env.DB)
    .select({
      provider: connections.provider,
      ownerUserId: connections.ownerUserId,
      accountId: connections.accountId,
      verifiedEmail: connections.verifiedEmail,
    })
    .from(connections)
    .where(
      and(
        eq(connections.id, connection.id),
        ne(connections.status, "disconnected"),
        not(ownerErased(connection.id)),
        source.consumer === "brain"
          ? brainMayRead({
              connectionId: source.connectionId,
              type: source.type,
              resource: source.resource,
            })
          : undefined
      )
    )
    .get();

/**
 * Events `pageId.part` of a page staged as `sequence`, telling core of
 * `changes`, and of what a page of the Brain's says beside them (`told`),
 * each ID `digest.part` (`pageDigest`).
 */
const eventsOf = (
  digest: string,
  pageId: string,
  sequence: number,
  changes: Pick<RecordsChanged, "records" | "deleted">,
  told: BrainTold | undefined
): ReadEvent[] =>
  partsOf(sequence, changes, told).map((payload) => ({
    id: `${digest}.${payload.part}`,
    key: `${pageId}.${payload.part}`,
    payload,
  }));

/** A page of a finished listing's deletions of `source`, as events.ts keeps it. */
const deletionsRead = async (
  env: Env,
  source: EventSource,
  page: DeletionPage
): Promise<SyncRead> => {
  const digest = await pageDigest({
    source,
    position: { stream: "deletions", from: null, after: page.after },
    records: [],
    deleted: page.deleted,
    kept: [],
    checkpoint: null,
    hasMore: page.hasMore,
  });
  return {
    stream: "deletions",
    events: eventsOf(
      digest,
      page.pageId,
      page.sequence,
      { records: [], deleted: page.deleted },
      toldOf(source, "deletions", { hasMore: page.hasMore, complete: false })
    ),
    provenance: page.deleted,
    changed: 0,
    deleted: page.deleted.length,
    hasMore: page.hasMore,
    dropped: 0,
    relist: false,
    commit: async () => await indexOf(env, source).commit(page.pageId),
  };
};

/**
 * What a vendor's `restart` of the read `began` comes to (`readSyncPage`):
 * a relist's is thrown as `RelistLostError`; otherwise the index gives up
 * the listing under way and counts it.
 */
const restartOf = async (
  index: ReturnType<typeof indexOf>,
  source: EventSource,
  began: ReadPosition,
  error: SourceError
): Promise<SyncRestart | { notStaged: NotStaged }> => {
  if (began.stream === "relist") {
    throw new RelistLostError(error, false);
  }
  const answer = await index.restart(began);
  if (answer === "stale" || answer === "erased") {
    return { notStaged: answer };
  }
  if (answer === "first") {
    return {
      restart: error,
      mark: async () => await index.markRestart(source.id, "none"),
    };
  }
  // Fails the source on the second, and on each after it.
  const again = new SourceError(
    "The sync restarted again before it read any changes since its last restart",
    { resync: true, failsSource: true }
  );
  return answer === "again"
    ? {
        restart: again,
        mark: async () => await index.markRestart(source.id, "restarted"),
      }
    : { restart: again };
};

/**
 * What a page of the read `began` that comes back to a checkpoint its
 * stream already reached comes to (`readSyncPage`): a relist's is thrown
 * as `RelistLostError`; a listing is given up and fails the source,
 * unless a newer read overtook it or the source was erased.
 */
const cycleOf = async (
  index: ReturnType<typeof indexOf>,
  began: ReadPosition
): Promise<"stale" | "erased"> => {
  if (began.stream === "relist") {
    throw new RelistLostError(
      new SourceError(
        "The relist came back to a checkpoint it already reached"
      ),
      true
    );
  }
  const abandoned = await index.abandonListing(began);
  if (abandoned === "stale" || abandoned === "erased") {
    return abandoned;
  }
  throw new SourceError(
    "The listing came back to a checkpoint it already reached",
    { retryAfterMs: maxWaitMs, failsSource: true }
  );
};

/**
 * Reads the next page of `sync` at `source` on `connection`, from where
 * the read began (`began`, as `syncPositionOf` answered), counted
 * against the sync's budget, and stages it in the source's index: what
 * events.ts is to keep of it and how to commit it, or why nothing was
 * staged (`NotStaged`), the source then read again by a later sync. While
 * a finished listing's deletions are left, the page is the next of them,
 * read from no vendor. A
 * listing that comes back to a checkpoint it already reached is given up
 * and fails the source (`failsSource`). A `restart` gives up the listing
 * under way, so the source lists from the start, and is answered as a
 * `SyncRestart` to count: a second one before a page of changes
 * committed since fails the source outright, as does each after it,
 * which events.ts tells once and reads only daily (`failSyncRead`): a
 * finished listing would otherwise end the stretch each time, and a
 * source that restarts on every checkpoint would list over and over,
 * never told. Neither is taken for a read another overtook
 * since it began: the index gives up nothing of the newer read's listing,
 * and the read is `stale`, counting nothing. Nor is a page of a read whose
 * lease, ending at `leaseEnds`, another read took since: the index keeps
 * the newer read's page (`stale`). A relist's page (sync-index.ts) is read
 * as a listing's; a `restart` of it, or one that comes back to a
 * checkpoint the relist already reached, is thrown as `RelistLostError`, a
 * failure of the relist alone (`countRelistFailure`), never the sync's.
 * The read began at `readAt`, on the clock its lease ends by.
 */
export const readSyncPage = async (
  env: Env,
  sync: DeclaredEvent,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget,
  lease: { readAt: number; leaseEnds: number },
  began: ReadPosition
): Promise<SyncRead | SyncRestart | { notStaged: NotStaged }> => {
  const { readAt, leaseEnds } = lease;
  const index = indexOf(env, source);
  // A source erased here is stopped before its vendor is asked anything.
  const deletions = await index.nextDeletions(source.id, leaseEnds);
  if (deletions === "stale" || deletions === "erased") {
    return { notStaged: deletions };
  }
  if (deletions !== null) {
    return await deletionsRead(env, source, deletions);
  }
  const mode: SyncMode = began.stream === "changes" ? "changes" : "listing";
  let page: SyncPollResult;
  try {
    page = await pollDeclaredSync(
      env,
      sync,
      { mode, cursor: began.from, resource: source.resource },
      connection,
      budget
    );
  } catch (error) {
    if (!(error instanceof SourceError && error.resync)) {
      throw error;
    }
    return await restartOf(index, source, began, error);
  }
  const current = await stillReadFor(env, connection, source);
  if (current === undefined) {
    return { notStaged: "gone" };
  }
  const hashed = await Promise.all(
    page.records.map(async (record) => ({
      id: idOf(record),
      hash: await recordHash(hashedOf(sync, current, record)),
      partOf: partOfRecord(sync, record),
    }))
  );
  const staged = await index.stage({
    ...began,
    leaseEnds,
    readAt,
    whole: isWhole(page, mode),
    records: hashed,
    deleted: page.deleted,
    kept: page._meta[droppedIdsMetaKey],
    checkpoint: page.cursor,
    hasMore: page.hasMore,
  });
  if (staged.outcome === "cycle") {
    return { notStaged: await cycleOf(index, began) };
  }
  if (staged.outcome !== "staged") {
    return { notStaged: staged.outcome };
  }
  // What changed and went, in the page's order.
  const changed = new Set(staged.changed);
  const records = page.records.filter((record) => changed.has(idOf(record)));
  const gone = new Set(staged.deleted);
  const deleted = page.deleted.filter((id) => gone.has(id));
  const brain = toldOf(source, began.stream, {
    hasMore: page.hasMore,
    complete: staged.complete === true,
    ...(staged.began === undefined ? {} : { began: staged.began }),
  });
  // A listing's end is told the Brain even where nothing it saw changed,
  // so core knows the listing ended (`brainPagePartSchema`): its relist's
  // too, a listing to core. Never an empty page of changes.
  const told =
    records.length + deleted.length > 0 ||
    (brain?.stream === "listing" && !page.hasMore);
  const read = told
    ? await pageDigest({
        source,
        position: began,
        records: hashed,
        deleted: page.deleted,
        kept: page._meta[droppedIdsMetaKey],
        checkpoint: page.cursor,
        hasMore: page.hasMore,
      })
    : "";
  const events = told
    ? eventsOf(
        read,
        staged.pageId,
        staged.sequence,
        { records, deleted },
        brain
      )
    : [];
  return {
    stream: began.stream,
    events,
    provenance: [...staged.changed, ...staged.deleted],
    changed: staged.changed.length,
    deleted: staged.deleted.length,
    hasMore: page.hasMore,
    dropped: page._meta[droppedEventsMetaKey],
    relist: mode === "changes" && !isWhole(page, mode),
    ...(staged.emptyListing === undefined
      ? {}
      : { emptyListing: staged.emptyListing }),
    commit: async () => await index.commit(staged.pageId),
  };
};

/**
 * Commits the page `pageId` of `source` once core took every one of its
 * events (events.ts `ackConnectorEvents`): its events' outbox keys name
 * the page and the part (`${pageId}.${part}`).
 */
export const commitTakenPage = async (
  env: Env,
  source: Pick<EventSource, "connectionId" | "type" | "resource">,
  pageId: string
): Promise<CommitOutcome> => await indexOf(env, source).commit(pageId);

/**
 * Discards the page `pageId` of `source`, which core won't take in full
 * (events.ts `ackConnectorEvents`), before any more of its events go: a
 * commit of it is refused from then on. A page of the relist counts as
 * its failed read (sync-index.ts `discard`): the `limit`th since it began
 * gives it up until its next time of day after `now`, which is logged, as
 * `countRelistFailure` does.
 */
export const discardPage = async (
  env: Env,
  source: Pick<EventSource, "connectionId" | "type" | "resource">,
  pageId: string,
  { limit, now }: { limit: number; now: number }
): Promise<void> => {
  const retryAt = await relistDueAt(source, now);
  const discarded = await indexOf(env, source).discard(pageId, {
    limit,
    retryAt,
  });
  if (discarded === "given_up") {
    log.error("events.sync_relist_given_up", {
      type: source.type,
      retryAt,
    });
  }
};

/**
 * Gives up the listing a read of `source` that began at `began` was
 * reading, once its source failed too often in a row (events.ts): it
 * deletes nothing, and the source lists from the start again. Gives up
 * nothing of a newer read's listing (`stale`), nor when none is under
 * way.
 */
export const abandonFailedListing = async (
  env: Env,
  source: EventSource,
  began: ReadPosition
): Promise<void> => {
  if (began.stream === "listing") {
    await indexOf(env, source).abandonListing(began);
  }
};

/** The page an event of a sync's page belongs to, by its outbox key's ID (`commitTakenPage`). */
export const pageOfEvent = (eventId: string): string =>
  eventId.slice(0, eventId.lastIndexOf("."));

// The content of a sync of Brain items' records (runtime/connector's
// `brainItem`, `ContentDeclaration`), read for core by ID. The ways it can
// go wrong, which the tests start from:
//
// - Content read through a connection for something the Brain never
//   synced: only IDs the source's index holds are read (`held`): those
//   its committed pages told core, and those of the one page of the
//   source the Brain's lane of the outbox holds for core, taken and not
//   yet settled (`pagesHeldFor`), so core reads a page's content before
//   it acks it, and keeps nothing owed of its own. Any other is answered
//   as not held (`notHeld`), never sent: a page core hasn't taken yet, or
//   an item deleted since, is a race, not a fault.
// - Content of a place the Brain may no longer read, or never could: the
//   statement that finds the source checks, as the read's guard, the one
//   rule of where the Brain reads (brain-places.ts `brainMayRead`, as
//   every other step of its sources does), so an unpick, or a release
//   that makes the sync one the Brain no longer reads there, refuses the
//   read at once, before the next sync stops the source.
// - Content of a page the Brain doesn't hold: the outbox's pages are read
//   for the source found alone, which is the Brain's, so never another
//   source's page, a workflow's or one at another place. The index serves
//   a page's records only while that page is the one it has staged, in
//   the transaction that reads them (`held`): a page discarded (core
//   rejected it, or it failed too often, events.ts `discardPage`) is no
//   longer staged, whether or not its events have gone yet; one replaced
//   by a later read is another page; one committed is the index's
//   records. The page's events gone while it is still staged (an ack
//   between removing them and its commit) leave it not held until the
//   commit lands: the race answers not held, never content.
// - Content of a place no longer synced, or of a source that ended: only
//   a source still listened for is read (its `event_sources` row, in the
//   same read as the connection), and its index answers for that source
//   alone: one erased (stopped, or stopping, its row not yet gone) is
//   refused before anything is sent, whatever a source picked again at
//   the place since has listed (sync-index.ts `held`).
// - A sync that isn't the release's, or carries no Brain items: only a
//   release's connector's sync of Brain items with `content`
//   (`declaredSyncOf`) is read, on a native connection to that connector,
//   for its provider (`reportsDeclared`), of someone whose erasure hasn't
//   begun. A connector made from a URL declares none.
// - A read reaching past the sync: the isolate's egress lets through only
//   the read action's routes, the sync's own and its content routes, the
//   read action's resource bound to the place where a route names it
//   (where none does, the connector's code alone holds it there, as the
//   runtime's `ownRouteProblem` says), `{item}` in those routes to the
//   IDs read (a sync's own route under a route of its action's, where the
//   action has no resource, among them), and a content route's `{item}` and the parts of an ID
//   (`content.itemId`) bound together to one ID read, never one ID's part
//   with another's, nor a part of no ID read (`contentServer`).
// - A free parameter reaching past the item: only the one the sync
//   declares (`content.free`), as a content route's last segment, under
//   parameters all bound to one ID read: a child of that item, such as an
//   attachment of a message read (Gmail's, whose ID changes on every
//   read), never under the place alone, nor a container.
// - A read past a page's bounds: at most `syncPageLimits.requests` IDs,
//   each once, or the request is refused whole; the answer checked again
//   as outside input (`syncContentResultSchemaOf`: only the IDs read, each
//   once, content of the shared shape, within a page's content bytes), or
//   refused whole as a failure.

/**
 * What a content read answers: the content of the IDs read, as the
 * connector's server answered and connect checked it (an ID it left out
 * is the Brain's to ask for again), and the IDs the source's index doesn't
 * hold, which were not read.
 */
export interface SyncContents {
  contents: SyncContentResult["contents"];
  notHeld: string[];
}

/**
 * What a content read that failed is refused with: the connection's
 * pause or its end as such, the vendor's or the isolate's failure as
 * `sync.provider_failed`; anything else as it was.
 */
const contentFailure = (error: unknown): unknown => {
  if (connectErrors.codeOf(error) === "connect.connection_inactive") {
    return syncErrors.create("sync.inactive");
  }
  const paused = pausedWait(error);
  if (paused !== undefined) {
    return syncErrors.create("sync.throttled", paused);
  }
  if (
    connectionErrors.codeOf(error) !== undefined ||
    error instanceof McpError
  ) {
    return syncErrors.create("sync.provider_failed");
  }
  return error;
};

/** The server's `answer` for `ids`, checked as outside input, or refused whole. */
const checkedContents = (
  ids: readonly string[],
  answer: unknown
): SyncContents["contents"] => {
  let checked: SyncContentResult | undefined;
  try {
    checked = syncContentResultSchemaOf(ids).safeParse(answer).data;
  } catch {
    // Reading it may throw on one nested deep.
    checked = undefined;
  }
  if (checked === undefined) {
    throw syncErrors.create("sync.provider_failed");
  }
  return checked.contents;
};

/**
 * The pages of the source `source` of `connectionId` whose events wait in
 * the outbox, by their outbox keys (`[source, "<page>.<part>"]`, `pageOfEvent`): of a
 * source of the Brain's, the page its lane holds for core, taken and not
 * yet settled, one at most (events.ts keeps a source's page only while
 * none of its other pages is there).
 */
const pagesHeldFor = async (
  db: D1Database,
  connectionId: string,
  source: string
): Promise<string[]> => {
  const rows = await drizzle(db)
    .select({
      event: sql<string>`json_extract(${connectorEvents.key}, '$[1]')`,
    })
    .from(connectorEvents)
    .where(
      and(
        eq(connectorEvents.connectionId, connectionId),
        sql`json_extract(${connectorEvents.key}, '$[0]') = ${source}`
      )
    );
  return [...new Set(rows.map(({ event }) => pageOfEvent(event)))];
};

/**
 * The sync of Brain items, its connection and its source at the Brain,
 * whose items `request` names (`SyncContentRequest`): refused
 * (`sync.invalid`) for more IDs than a page may request, an ID twice, or
 * a place that isn't the sync's kind; `sync.not_found` for a sync,
 * connection or source still listened for there is none of to read, and
 * `sync.inactive` for a connection paused.
 */
const brainContentSourceOf = async (env: Env, request: unknown) => {
  const { connectionId, type, place, ids } = syncErrors.parse(
    "sync.invalid",
    syncContentRequestSchema,
    request
  );
  if (
    ids.length > syncPageLimits.requests ||
    new Set(ids).size !== ids.length
  ) {
    throw syncErrors.create("sync.invalid");
  }
  const sync = declaredSyncOf(type);
  if (
    sync?.declared.record !== "brainItem" ||
    sync.declared.content === undefined
  ) {
    throw syncErrors.create("sync.not_found");
  }
  // The place is the read action's resource, and none where it has none.
  const field = sync.action.resource;
  if ((field === null) !== (place === "")) {
    throw syncErrors.create("sync.invalid");
  }
  // Only a source the Brain still reads, read as that source: a place no
  // longer synced is read no more (events.ts `stopSource` erases its
  // index, then deletes its row), and the index answers for the source it
  // names, never for one erased (sync-index.ts `held`). Only where the
  // Brain may read it now, in the same statement (`brainMayRead`).
  const found = await drizzle(env.DB)
    .select({ connection: connections, source: eventSources.id })
    .from(connections)
    .innerJoin(
      eventSources,
      and(
        eq(eventSources.connectionId, connections.id),
        eq(eventSources.type, type),
        eq(eventSources.resource, place),
        eq(eventSources.consumer, "brain")
      )
    )
    .where(
      and(
        eq(connections.id, connectionId),
        not(ownerErased(connectionId)),
        brainMayRead({
          connectionId: eventSources.connectionId,
          type: eventSources.type,
          resource: eventSources.resource,
        })
      )
    )
    .get();
  const connection = found?.connection;
  if (
    found === undefined ||
    connection === undefined ||
    connection.status === "disconnected" ||
    !reportsDeclared(sync, connection)
  ) {
    throw syncErrors.create("sync.not_found");
  }
  if (connection.status !== "active") {
    throw syncErrors.create("sync.inactive");
  }
  return {
    sync,
    connection,
    source: found.source,
    field,
    connectionId,
    type,
    place,
    ids,
  };
};

/**
 * Commits the items `request` names of the page of the Brain's source
 * that core holds taken, and not yet settled, with no hash
 * (sync-index.ts `withhold`): items whose content core couldn't read at
 * the version the page names, which the next page that names them, the
 * daily relist's included, hands again. Refused as a content read is
 * (`brainContentSourceOf`), and `sync.not_found` where nothing was
 * withheld: the page `sequence` names isn't the one core holds (settled,
 * or replaced by a newer read), or has none of the items.
 */
export const withholdSyncRecords = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { sequence, ...asked } = syncErrors.parse(
    "sync.invalid",
    syncWithholdRequestSchema,
    request
  );
  const { connectionId, type, place, ids, source } = await brainContentSourceOf(
    env,
    asked
  );
  const done = await syncIndex(env, {
    connectionId,
    feed: type,
    place,
  }).withhold(
    source,
    { sequence, ids },
    await pagesHeldFor(env.DB, connectionId, source)
  );
  if (done !== "withheld") {
    throw syncErrors.create("sync.not_found");
  }
};

/**
 * Reads the content of the items `request` names, of a release's sync of
 * Brain items on a connection, in a fresh isolate of its connector (the
 * threat model above), those its source's index holds; the others are
 * answered as not held. Refused as `brainContentSourceOf` says.
 */
export const readSyncContent = async (
  env: Env,
  request: unknown
): Promise<SyncContents> => {
  const { sync, connection, source, field, connectionId, type, place, ids } =
    await brainContentSourceOf(env, request);
  const holds = await syncIndex(env, {
    connectionId,
    feed: type,
    place,
  }).held(source, ids, await pagesHeldFor(env.DB, connectionId, source));
  // A source erased here ended, its row going next: nothing of it is read.
  if (holds === "erased") {
    throw syncErrors.create("sync.not_found");
  }
  const held = new Set(holds);
  // One the index doesn't hold (a page core hasn't taken yet, or deleted
  // since) is answered as such, never read.
  const asked = ids.filter((id) => held.has(id));
  const notHeld = ids.filter((id) => !held.has(id));
  if (asked.length === 0) {
    return { contents: [], notHeld };
  }
  let answer: unknown;
  try {
    const server = await contentServer(
      env,
      connection,
      sync.connector,
      sync,
      field === null ? null : place,
      asked
    );
    answer = await server.send(syncContentMethod, {
      name: sync.name,
      arguments: field === null ? {} : { [field]: place },
      ids: asked,
    });
  } catch (error) {
    throw contentFailure(error);
  }
  return { contents: checkedContents(asked, answer), notHeld };
};

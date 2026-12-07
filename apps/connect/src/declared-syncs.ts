import {
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  isWhole,
} from "@grasp-os/runtime/connector";
import type { SyncMode, SyncPollResult } from "@grasp-os/runtime/connector";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { Json } from "@grasp-os/shared/json";
import {
  maxEventDataBytes,
  maxEventIdLength,
  maxEventPayloadLength,
  maxPollEvents,
} from "@grasp-os/shared/poll-limits";
import { recordsChangedSchema } from "@grasp-os/shared/workflows";
import type { RecordsChanged } from "@grasp-os/shared/workflows";
import { and, eq, not } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Connection } from "./connections.ts";
import { connections } from "./db/schema.ts";
import { pollDeclaredSync } from "./declared-events.ts";
import type { DeclaredEvent } from "./declared-events.ts";
import { ownerErased } from "./erased-people.ts";
import { SourceError, maxWaitMs } from "./event-kinds.ts";
import type { EventSource, ReadEvent, RequestBudget } from "./event-kinds.ts";
import { recordHash, syncIndex } from "./sync-index.ts";
import type {
  CommitOutcome,
  DeletionPage,
  IndexStream,
  ReadPosition,
  Refusal,
} from "./sync-index.ts";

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
//    checkpoint reads them; any other lists from the start.
// 2. The page, read in a fresh isolate of the connector, checked as
//    outside input (declared-events.ts `pollDeclaredSync`). A page that
//    failed stages nothing and sends nothing; the next poll reads it
//    again. A `restart` gives up the listing under way (`restart(at)`); a
//    second one before a page of changes committed since, one on the
//    checkpoint the restart's own listing ended with included, fails the
//    source, once; each after it until changes are read waits an hour.
// 3. Staged in the index, each record by its hash, which answers what
//    changed: an unchanged record is never sent again. Each record the
//    page left out is kept as the index has it, never deleted. Not for a
//    connection whose owner's erasure began.
// 4. Kept by events.ts in one batch with its audit event: the page's
//    changed records and deleted IDs as `records.changed`, in as many
//    parts as keep each within what core takes of an event
//    (`maxEventPayloadLength`), and where the source stands.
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
//   commits it. A source picked again at the same place is another: it
//   lists from the start, under other event IDs. Connecting again makes
//   a new connection with its own index.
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
// - A listing that goes round, its checkpoints coming back: the index
//   refuses the page (`cycle`), and the source fails at once.
// - A listing whose page keeps failing: once its source failed
//   `failedLimit` times in a row (events.ts), each failure counted gives
//   the listing up (`abandonFailedListing`), deleting nothing, and the
//   source lists from the start again, with a fresh cursor, which helps
//   when the failure is tied to the listing's cursor. A listing runs only
//   while the source lost its place or has no changes to read on from,
//   and giving up changes neither, so its changes stay held back until a
//   listing finishes. Each page kept counts failures afresh, so giving up
//   again takes `failedLimit` failures in a row, and that stretch of
//   failing is told once: the source keeps when it was told
//   (`failing_told_at`) through the pages read again up to the one that
//   fails, until a page ends a listing or isn't one of its (events.ts
//   `toldKept`). A listing that fails for a broken token is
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

/**
 * The most characters of a part's JSON around its records and IDs: the
 * widest sequence, and part numbers no wider than a page's records and
 * IDs, as each part holds one at least.
 */
const partBaseLength = JSON.stringify({
  sequence: Number.MAX_SAFE_INTEGER,
  part: 2 * maxPollEvents,
  parts: 2 * maxPollEvents,
  records: [],
  deleted: [],
}).length;

/**
 * The most characters a record takes in a part, with its comma: its JSON
 * is at most `maxEventDataBytes` of UTF-8 (the runtime's check), and no
 * character of JSON takes fewer bytes than the UTF-16 units it counts.
 */
const recordLengthMax = maxEventDataBytes + 1;

/**
 * The most characters a deleted ID takes in a part: at most
 * `maxEventIdLength` UTF-16 units, each escaped at worst as six (a
 * control character's `\u` and four digits), its quotes and its comma.
 */
const idLengthMax = 6 * maxEventIdLength + 3;

/**
 * The most parts a page is written as (`partsOf`): 40 at these limits. A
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

/** One poll's page of a source, staged in its index: what events.ts keeps, and the commit. */
export interface SyncRead {
  /** The stream it was read from, or `deletions` for a page of a listing's deletions. */
  stream: IndexStream | "deletions";
  /** The page's `records.changed` events: none when nothing changed. */
  events: ReadEvent[];
  /** The IDs of the records it changed and deleted, for the audit log. */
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
 * Where a read of `source` begins, as its index and its `lost_at` say:
 * the stream, the checkpoint it reads from (null for its start) and the
 * page committed last.
 */
export const syncPositionOf = async (
  env: Env,
  source: EventSource
): Promise<ReadPosition> => {
  const index = indexOf(env, source);
  const listing = await index.checkpoint("listing");
  const listed = {
    source: source.id,
    stream: "listing",
    from: listing.checkpoint,
    after: listing.after,
  } as const;
  if (listing.checkpoint !== null || source.lostAt !== null) {
    return listed;
  }
  const changes = await index.checkpoint("changes");
  return changes.checkpoint === null
    ? listed
    : {
        source: source.id,
        stream: "changes",
        from: changes.checkpoint,
        after: changes.after,
      };
};

/**
 * `changes` as the payloads of one page, `sequence`: as many parts as keep
 * each within `maxEventPayloadLength` as JSON, each record and ID in one
 * of them, in order, each checked as core reads it.
 */
const partsOf = (
  sequence: number,
  changes: Pick<RecordsChanged, "records" | "deleted">
): RecordsChanged[] => {
  // Each part is at most its base and its records' and IDs' JSON, a
  // comma each.
  let current: Pick<RecordsChanged, "records" | "deleted"> = {
    records: [],
    deleted: [],
  };
  const parts = [current];
  let length = partBaseLength;
  /** The part `item` goes in: the last, or a new one where it wouldn't fit. */
  const partFor = (item: Json): typeof current => {
    const size = JSON.stringify(item).length + 1;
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
  return parts.map((part, at) =>
    recordsChangedSchema.parse({
      sequence,
      part: at + 1,
      parts: parts.length,
      ...part,
    })
  );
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
 * `listing`, or `deletions` for a page of a listing's deletions, read
 * from no checkpoint, with no records, IDs left out or checkpoint); the
 * checkpoint read from and the page committed last, each null for none;
 * an array of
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

/**
 * Whether `connection` is still there to read for: not removed, nor its
 * owner's erasure begun.
 */
const stillReadFor = async (
  env: Env,
  connection: Connection
): Promise<boolean> =>
  (await drizzle(env.DB)
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(eq(connections.id, connection.id), not(ownerErased(connection.id)))
    )
    .get()) !== undefined;

/**
 * Events `pageId.part` of a page staged as `sequence`, telling core of
 * `changes`, each ID `digest.part` (`pageDigest`).
 */
const eventsOf = (
  digest: string,
  pageId: string,
  sequence: number,
  changes: Pick<RecordsChanged, "records" | "deleted">
): ReadEvent[] =>
  partsOf(sequence, changes).map((payload) => ({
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
    events: eventsOf(digest, page.pageId, page.sequence, {
      records: [],
      deleted: page.deleted,
    }),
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
 * committed since fails the source, and each after it waits an hour,
 * failing nothing more. Neither is taken for a read another overtook
 * since it began: the index gives up nothing of the newer read's listing,
 * and the read is `stale`, counting nothing. Nor is a page of a read whose
 * lease, ending at `leaseEnds`, another read took since: the index keeps
 * the newer read's page (`stale`).
 */
export const readSyncPage = async (
  env: Env,
  sync: DeclaredEvent,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget,
  leaseEnds: number,
  began: ReadPosition
): Promise<SyncRead | SyncRestart | { notStaged: NotStaged }> => {
  const index = indexOf(env, source);
  const deletions = await index.nextDeletions(source.id, leaseEnds);
  if (deletions === "stale") {
    return { notStaged: "stale" };
  }
  if (deletions !== null) {
    return await deletionsRead(env, source, deletions);
  }
  const mode: SyncMode = began.stream;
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
    // Failed once, on the second; any after it is an hour's wait more.
    const again = new SourceError(
      "The sync restarted again before it read any changes since its last restart",
      { resync: true, retryAfterMs: maxWaitMs, failsSource: answer === "again" }
    );
    return answer === "again"
      ? {
          restart: again,
          mark: async () => await index.markRestart(source.id, "restarted"),
        }
      : { restart: again };
  }
  if (!(await stillReadFor(env, connection))) {
    return { notStaged: "gone" };
  }
  const hashed = await Promise.all(
    page.records.map(async (record) => ({
      id: idOf(record),
      hash: await recordHash(record),
    }))
  );
  const staged = await index.stage({
    ...began,
    leaseEnds,
    records: hashed,
    deleted: page.deleted,
    kept: page._meta[droppedIdsMetaKey],
    checkpoint: page.cursor,
    hasMore: page.hasMore,
  });
  if (staged.outcome === "cycle") {
    const abandoned = await index.abandonListing(began);
    if (abandoned === "stale" || abandoned === "erased") {
      return { notStaged: abandoned };
    }
    throw new SourceError(
      "The listing came back to a checkpoint it already reached",
      { retryAfterMs: maxWaitMs, failsSource: true }
    );
  }
  if (staged.outcome !== "staged") {
    return { notStaged: staged.outcome };
  }
  // What changed and went, in the page's order.
  const changed = new Set(staged.changed);
  const records = page.records.filter((record) => changed.has(idOf(record)));
  const gone = new Set(staged.deleted);
  const deleted = page.deleted.filter((id) => gone.has(id));
  const told = records.length + deleted.length > 0;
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
    ? eventsOf(read, staged.pageId, staged.sequence, { records, deleted })
    : [];
  return {
    stream: mode,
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
 * commit of it is refused from then on.
 */
export const discardPage = async (
  env: Env,
  source: Pick<EventSource, "connectionId" | "type" | "resource">,
  pageId: string
): Promise<void> => {
  await indexOf(env, source).discard(pageId);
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

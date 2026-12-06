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
import type { CommitOutcome, IndexStream, Refusal } from "./sync-index.ts";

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
// - A listing that saw nothing while the index holds records: its last
//   page has no events (a listing names no deletions), so the poll
//   commits it, which answers `empty` and changes nothing; this poll
//   counts it a failed read, and the next reads the listing's last page
//   again, from the same checkpoint, never deleting everything (GRA-2471
//   decides more).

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
 * Where `source` reads on from, as its index and its `lost_at` say:
 * the stream, the checkpoint (null for its start) and the page committed
 * last.
 */
const positionOf = async (
  index: ReturnType<typeof indexOf>,
  source: EventSource
): Promise<{
  stream: IndexStream;
  checkpoint: string | null;
  after: string | null;
}> => {
  const listing = await index.checkpoint("listing");
  if (listing.checkpoint !== null || source.lostAt !== null) {
    return { stream: "listing", ...listing };
  }
  const changes = await index.checkpoint("changes");
  return changes.checkpoint === null
    ? { stream: "listing", ...listing }
    : { stream: "changes", ...changes };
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
  position: { stream: IndexStream; from: string | null; after: string | null };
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
 * part (the empty text for the account's own); the stream; the checkpoint
 * read from and the page committed last, each null for none; an array of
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
 * Reads the next page of `sync` at `source` on `connection`, counted
 * against the sync's budget, and stages it in the source's index: what
 * events.ts is to keep of it and how to commit it, or why nothing was
 * staged (`NotStaged`), the source then read again by a later sync. A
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
  leaseEnds: number
): Promise<SyncRead | SyncRestart | { notStaged: NotStaged }> => {
  const index = indexOf(env, source);
  const at = await positionOf(index, source);
  const mode: SyncMode = at.stream;
  // Where this read began, for the index to change nothing for a read
  // another has overtaken since.
  const began = {
    source: source.id,
    stream: at.stream,
    from: at.checkpoint,
    after: at.after,
  };
  let page: SyncPollResult;
  try {
    page = await pollDeclaredSync(
      env,
      sync,
      { mode, cursor: at.checkpoint, resource: source.resource },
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
    ? partsOf(staged.sequence, { records, deleted }).map((payload) => ({
        id: `${read}.${payload.part}`,
        key: `${staged.pageId}.${payload.part}`,
        payload,
      }))
    : [];
  return {
    events,
    provenance: [...staged.changed, ...staged.deleted],
    changed: staged.changed.length,
    deleted: staged.deleted.length,
    hasMore: page.hasMore,
    dropped: page._meta[droppedEventsMetaKey],
    // A listing that left out a record it couldn't name deletes nothing
    // at its end: GRA-2471, with the deletions a listing's end reports.
    // Until then nothing sends them.
    relist: mode === "changes" && !isWhole(page, mode),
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

/** The page an event of a sync's page belongs to, by its outbox key's ID (`commitTakenPage`). */
export const pageOfEvent = (eventId: string): string =>
  eventId.slice(0, eventId.lastIndexOf("."));

import { droppedEventsMetaKey, isWhole } from "@grasp-os/runtime/connector";
import type { SyncMode, SyncPollResult } from "@grasp-os/runtime/connector";
import type { Json } from "@grasp-os/shared/json";
import type { RecordsChanged } from "@grasp-os/shared/workflows";

import type { Connection } from "./connections.ts";
import { pollDeclaredSync } from "./declared-events.ts";
import type { DeclaredEvent } from "./declared-events.ts";
import { SourceError, maxWaitMs, outboxedEventJson } from "./event-kinds.ts";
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
//    checkpoint reads them; any other lists from the start. While
//    `lost_at` is set, a listing under way began after it: a `restart` of
//    a listing abandons it (`abandonListing`) before `lost_at` is set.
// 2. The page, read in a fresh isolate of the connector, checked as
//    outside input (declared-events.ts `pollDeclaredSync`). A page that
//    failed stages nothing and sends nothing; the next poll reads it
//    again.
// 3. Staged in the index, each record by its hash, which answers what
//    changed: an unchanged record is never sent again.
// 4. Kept by events.ts in one batch with its audit event: the page's
//    changed records and deleted IDs as one event, or as parts of one
//    under `outboxRowMaxBytes` each, and where the source stands.
// 5. Committed (`commit`). A source reads its next page only once core
//    took every event of the one before (events.ts), so its pages reach
//    core in order, one at a time.
//
// The ways it can go wrong, and how each is closed:
//
// - A crash between staging and the outbox: the staged page is replaced
//   by the next stage, read from the same place. Nothing was sent.
// - A crash between the outbox and the commit: the page reached the
//   outbox and the index didn't move. Once core took it, the same page is
//   read again from the same place, staged again with a higher sequence,
//   and its changes sent again: records twice, nothing lost.
// - Two syncs reading one source at once, its lease outrun: both stage
//   from the same place, the later stage replaces the earlier, whose
//   commit is then `stale`. Its events reached the outbox: core gets the
//   page twice, nothing lost.
// - A page that would not fit an outbox row: a valid page is up to some
//   1.95 MB of records and IDs, against D1's limit of 2,000,000 bytes a
//   row, the envelope besides. Its changes go as several events, each
//   under `outboxRowMaxBytes`, in the one batch, and the index commits the
//   page once.
// - A listing that saw nothing while the index holds records: its commit
//   answers `empty` and changes nothing; this poll counts it a failed read
//   and lists again, never deleting everything (GRA-2471 decides more).

/**
 * Most bytes of one outbox row's event a sync's page writes, as JSON:
 * half of D1's 2,000,000 bytes a row, the margin for the row's other
 * columns and for D1's own measure.
 */
export const outboxRowMaxBytes = 1024 * 1024;

/**
 * The most parts a page could be written as, as `part` and `parts` are
 * measured: one record or ID each, at most.
 */
const mostParts = 200;

/** Bytes of `text` as UTF-8. */
const utf8Bytes = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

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
  /** Whether it ends a listing, so the source has its place again. */
  ends: boolean;
  /** Commits the page, once its events are kept. */
  commit: () => Promise<CommitOutcome>;
}

/**
 * Where `source` reads on from, as its index and its `lost_at` say:
 * the stream, the checkpoint (null for its start) and the page committed
 * last.
 */
const positionOf = async (
  index: ReturnType<typeof syncIndex>,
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
 * `changes` as the events of one page, `sequence`: one, or as many parts
 * as keep each under `outboxRowMaxBytes` as `envelope` writes it, each
 * record and ID in one of them, in order.
 */
const partsOf = (
  envelope: (payload: RecordsChanged) => string,
  sequence: number,
  changes: Pick<RecordsChanged, "records" | "deleted">
): RecordsChanged[] => {
  // The envelope with the widest part numbers a page can have: each part
  // is at most this plus its records' and IDs' JSON and their commas.
  const base = utf8Bytes(
    envelope({
      sequence,
      part: mostParts,
      parts: mostParts,
      records: [],
      deleted: [],
    })
  );
  let current: Pick<RecordsChanged, "records" | "deleted"> = {
    records: [],
    deleted: [],
  };
  const parts = [current];
  let bytes = base;
  /** The part `item` goes in: the last, or a new one where it wouldn't fit. */
  const partFor = (item: Json): typeof current => {
    // Its JSON and the comma before it.
    const size = utf8Bytes(JSON.stringify(item)) + 1;
    if (
      bytes + size > outboxRowMaxBytes &&
      current.records.length + current.deleted.length > 0
    ) {
      current = { records: [], deleted: [] };
      parts.push(current);
      bytes = base;
    }
    bytes += size;
    return current;
  };
  for (const record of changes.records) {
    partFor(record).records.push(record);
  }
  for (const id of changes.deleted) {
    partFor(id).deleted.push(id);
  }
  return parts.map((part, at) => ({
    sequence,
    part: at + 1,
    parts: parts.length,
    ...part,
  }));
};

/**
 * Reads the next page of `sync` at `source` on `connection`, counted
 * against the sync's budget, and stages it in the source's index: what
 * events.ts is to keep of it and how to commit it, or why the index took
 * nothing (`Refusal`), the source then read again by the next sync. A
 * `restart` of a listing abandons it, so the source lists from the
 * start; one of a listing that itself began from a restart fails the
 * source (`failsSource`).
 */
export const readSyncPage = async (
  env: Env,
  sync: DeclaredEvent,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget
): Promise<SyncRead | { refused: Refusal }> => {
  const index = syncIndex(env, {
    connectionId: source.connectionId,
    feed: source.type,
    place: source.resource,
  });
  const at = await positionOf(index, source);
  const mode: SyncMode = at.stream;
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
    if (mode === "listing") {
      await index.abandonListing();
    }
    if (mode === "listing" && source.lostAt !== null) {
      throw new SourceError(
        "The sync restarted again in a listing begun from a restart",
        { resync: true, retryAfterMs: maxWaitMs, failsSource: true }
      );
    }
    throw error;
  }
  const hashed = await Promise.all(
    page.records.map(async (record) => ({
      id: idOf(record),
      hash: await recordHash(record),
    }))
  );
  const staged = await index.stage({
    stream: at.stream,
    from: at.checkpoint,
    after: at.after,
    records: hashed,
    deleted: page.deleted,
    checkpoint: page.cursor,
    hasMore: page.hasMore,
  });
  if (staged.outcome !== "staged") {
    return { refused: staged.outcome };
  }
  const changed = new Set(staged.changed);
  const records = page.records.filter((record) => changed.has(idOf(record)));
  const told = records.length + staged.deleted.length > 0;
  const { action } = sync.declared;
  const events = told
    ? partsOf(
        (payload) =>
          outboxedEventJson(source, connection, action, {
            id: `${staged.pageId}.${mostParts}`,
            payload,
          }),
        staged.sequence,
        { records, deleted: staged.deleted }
      ).map((payload) => ({ id: `${staged.pageId}.${payload.part}`, payload }))
    : [];
  return {
    events,
    provenance: [...staged.changed, ...staged.deleted],
    changed: staged.changed.length,
    deleted: staged.deleted.length,
    hasMore: page.hasMore,
    dropped: page._meta[droppedEventsMetaKey],
    // A listing that left a record out keeps it, or deletes nothing at its
    // end: GRA-2471, with the deletions a listing's end reports. Until
    // then nothing sends them.
    relist: mode === "changes" && !isWhole(page, mode),
    ends: mode === "listing" && !page.hasMore,
    // Committed as soon as its events are in the outbox, durably: a page
    // core never takes (48 failed deliveries, rejected, its connection
    // disconnected) is lost to core while the index moved on, so a changed
    // record waits until it changes again and a deletion is lost.
    // GRA-2471 commits only once core took every event of the page.
    commit: async () => await index.commit(staged.pageId),
  };
};

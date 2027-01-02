import type { AuditEntry } from "@grasp-os/shared/audit";
import type { BrainPolled } from "@grasp-os/shared/brain-sync";
import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import { connectErrors } from "@grasp-os/shared/connect";
import { syncEventSourcesSchema } from "@grasp-os/shared/connector-events";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import type { SourceEventDetail } from "@grasp-os/shared/notifications";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  provenanceGroups,
  recordEventIf,
  recordEventsIf,
  recordEventWith,
} from "../audit.ts";
import type { Connection } from "../connectors/connections.ts";
import { markIfGrantLacks, pausedWait } from "../credentials/tokens.ts";
import { connections, connectorEvents, eventSources } from "../db/schema.ts";
import type { SourceConsumer } from "../db/schema.ts";
import {
  connectionOwnerErased,
  ownerErased,
} from "../erasure/erased-people.ts";
import {
  abandonFailedListing,
  countRelistFailure,
  readSyncPage,
  relistReadAt,
  syncPositionOf,
} from "../sync/declared-syncs.ts";
import type { NotStaged, SyncRead } from "../sync/declared-syncs.ts";
import type { CommitOutcome, ReadPosition } from "../sync/sync-index.ts";
import { declaredTypeSeparator } from "./declared-types.ts";
import {
  backoffMs,
  maxWaitMs,
  requestBudget,
  SourceError,
} from "./event-kinds.ts";
import type {
  EventSource,
  PollAnswer,
  ReadEvent,
  RequestBudget,
} from "./event-kinds.ts";
import { listenedFor, listenedOf, reconcile } from "./event-listening.ts";
import type {
  Listened,
  ListenedAs,
  ListenedEvent,
  ListenedSync,
} from "./event-listening.ts";
import {
  dropDisconnected,
  dropExpiredPutOff,
  eventsPerRead,
  outboxHeld,
  outboxMax,
} from "./event-outbox.ts";
import {
  atOf,
  consumerMayRead,
  failedLimit,
  foundAgain,
  isSyncSql,
  kindOf,
  kinds,
  readLeaseMs,
  sameCursor,
  sourceAtSql,
  sourceEntry,
  stopSource,
} from "./event-sources.ts";

// Reading the sources that are due (event-sources.ts says where that
// stands in the whole).
//
// Every type's sources are read through one poll (`EventKind.poll`,
// shaped like MCP's `events/poll`: event-kinds.ts), from the cursor the
// last one left, or without one (`PollRequest.cursor`). Connect keeps each
// source's cursor, when it's due, its failures and the outbox; the poll
// only reads. A poll that answers `truncated` with no fresh cursor loses
// its cursor, as one whose cursor the provider no longer has does: it
// starts again without one; one with a fresh cursor keeps it, and the
// audit log records the possible gap (`PollAnswer`).
//
// Besides connect's own types, a release's connector's declared events
// (declared-events.ts), each polled with its own egress, held to the
// event's read action as a call of it is, and its answer checked as
// outside input. And its declared syncs, polled where a listener names
// one, by the same rule and only where a workflow may read the sync
// (`mayReadSync`), a page a poll, staged in the source's index and kept
// as `records.changed` (sync/declared-syncs.ts): a sync's source keeps no
// cursor here, is never primed, and reads its next page only once core
// took the one before, the deletions a finished listing found going to
// core the same way, a page of them a poll, before it reads on; one that
// ends takes its index and its waiting pages with it (`stopSource`). It
// is read, as any source, only while the outbox has room for a read
// (`eventsPerRead`), never less than the most parts a page is written as
// (sync/declared-syncs.ts `pagePartsMax`), each an event like any other.
//
// Reads use the connection's token, which never leaves connect. A read
// stops once it has `readMaxItems` items (at most a page more); more
// waits for the next read (`hasMore`), which is due at once, so the next
// sync reads it: a sync polls each source that is due once (one of the
// Brain's twice while it is relisted: `pollDue`), priming one that has no
// position yet (a poll from now), reading it from the next sync on. A
// read that fails, or whose result can't be kept, waits longer after each
// failure, up to an hour, or as long as the provider asks; a source that
// failed `failedLimit` times in a row is recorded in the audit log, and,
// when it was refused access (401, 403, 404), read only daily from then
// on. One whose service no connection fixes
// (`SourceError.noConnectionFixes`) is recorded as failed, never as
// refused, and waits an hour at least between tries, also while it is
// being primed. A sync's source is held otherwise (`failSyncRead`): one
// that failed `syncFailedLimit` times in a row is recorded in the audit
// log once, and read only daily from then on, until a page of its changes
// is kept or someone signs in to its connection again; a vendor's rate
// limit counts no failure; and one whose polls find nothing new waits
// longer after each, up to 15 minutes, a minute again after a page with
// changes (`quietWaitMs`). One sync sends at most `requestsPerSync`
// requests to providers, of every source together, and starts polls only
// for `syncTimeMs`, a few at once (`pollsAtOnce`): once too few requests
// or no time is left, it stops, and the sources still due go on in the
// next (`pollDue`). One connector polls fewer at once
// (`connectorPollsAtOnce`), and a place that frees goes to the one that
// holds the fewest, so a slow or hanging one never holds up the others.

/**
 * A source that has no position yet and is primed before it is read, as
 * SQL: one of connect's own types that reads on from a position
 * (`EventKind.primed`), or any declared event's (its type has the
 * separator), which a poll from no cursor answers from now; never a
 * sync's, which keeps no cursor here (sync/declared-syncs.ts).
 */
const unprimedSql = (): SQL =>
  and(
    isNull(eventSources.cursor),
    or(
      inArray(
        eventSources.type,
        Object.entries(kinds).flatMap(([type, kind]) =>
          kind.primed ? [type] : []
        )
      ),
      and(
        sql`instr(${eventSources.type}, ${declaredTypeSeparator}) > 0`,
        not(isSyncSql())
      )
    )
  ) ?? sql`0`;

/** How often a source is read, at most. */
export const pollIntervalMs = 60_000;

/**
 * How long a sync goes on starting polls, from when it begins polling
 * (after it has reconciled where it listens and dropped what core will
 * never get; the Brain's, from before it reads its listings of places,
 * which take one poll's time of it at most: sync/brain-listings.ts): it
 * starts none after. A poll begun just before overruns
 * it: a declared event's by reading, and maybe refreshing, the
 * connection's credential and then its own `pollTimeoutMs`
 * (declared-events.ts); one of connect's own types' by its token and each
 * of its requests' `requestTimeoutMs` (event-kinds.ts).
 */
export const syncTimeMs = 45_000;

/** Most sources one sync polls at once. */
const pollsAtOnce = 6;

/**
 * Most sources of one connector a sync polls at once (`connectorOfType`):
 * fewer than `pollsAtOnce`, so a connector that hangs leaves room for the
 * others.
 */
const connectorPollsAtOnce = 4;

/** How long a source of a connection that isn't active waits. */
export const inactiveWaitMs = 15 * 60_000;

/**
 * Requests one sync sends out, at most, priming and reading together,
 * whichever the provider, each access token too (it may be refreshed):
 * well inside the subrequests a Worker invocation may send. A hard bound:
 * a read that would pass it stops there and keeps its cursor
 * (`RequestBudget.spend`).
 */
export const requestsPerSync = 400;

/**
 * Requests a read takes, as a rule: its token, a few pages, and a batch
 * request per 50 of Gmail's messages. A source is read only while this
 * much of the sync's budget is left, so a read is rarely cut off; one
 * that is keeps its cursor, and the sources left are read by the next
 * sync, from where they are.
 */
export const requestsPerRead = 20;

/** How long a source read only daily waits between tries. */
const dailyWaitMs = 24 * 60 * 60_000;

/**
 * Failures in a row after which the audit log says a sync's source is
 * failing, once (`failSyncRead`), and it is read only daily from then on,
 * until a page of its changes is kept or someone signs in to its
 * connection again (`signedInSources`). Some two days of tries, its waits backing off to
 * an hour. A page that keeps failing is never skipped: its records would
 * be lost to everyone reading the sync.
 */
export const syncFailedLimit = 48;

/** The longest a sync's source waits while its polls find nothing new. */
const quietMaxWaitMs = 15 * 60_000;

/**
 * How long a sync's source waits after its `quiet`th poll in a row that
 * found nothing new: a minute, doubling, to `quietMaxWaitMs` (1, 2, 4, 8,
 * 15 minutes). A page with changes has it read again in a minute.
 */
const quietWaitMs = (quiet: number): number =>
  Math.min(pollIntervalMs * 2 ** Math.max(quiet - 1, 0), quietMaxWaitMs);

/** The statuses that say the connection can't read the source. */
const refusedStatuses = new Set([401, 403, 404]);

/** A read's hold on `source` by default, as SQL: its cursor as read. */
const heldBy = (source: EventSource): SQL => sameCursor(source) ?? sql`0`;

/** What a poll found, when it could read on from its cursor or a fresh one. */
type Polled = PollAnswer & { cursor: string };

/**
 * What a read keeps (`keepRead`): its events, where its source reads on
 * from (none for a sync's page, whose index keeps it), whether more is
 * waiting, and what it may have lost.
 */
interface Kept {
  events: ReadEvent[];
  cursor: string | null;
  hasMore: boolean;
  truncated?: boolean;
  dropped?: number;
}

/**
 * Takes the source for one read: moves its next read past the lease, only
 * if no one else did first, its consumer may still read there
 * (`consumerMayRead`: an admin's unpick since this sync listed it leaves
 * it unread) and its connection's owner's erasure hasn't begun, all read
 * in the statement that takes it. Whether it was taken.
 */
const takeSource = async (
  db: D1Database,
  source: EventSource,
  now: number
): Promise<boolean> => {
  const until = new Date(now + readLeaseMs);
  const taken = await drizzle(db)
    .update(eventSources)
    .set({ pollAt: until, leasedUntil: until })
    .where(
      and(
        eq(eventSources.id, source.id),
        eq(eventSources.pollAt, source.pollAt),
        consumerMayRead(source.consumer, atOf(source)),
        not(ownerErased(source.connectionId))
      )
    )
    .returning({ id: eventSources.id });
  return taken.length > 0;
};

/** That `source` is still leased by the read that took it at `now`, so no other's lease is undone. */
const leasedAt = (source: EventSource, now: number): SQL =>
  and(
    eq(eventSources.id, source.id),
    eq(eventSources.pollAt, new Date(now + readLeaseMs))
  ) ?? sql`0`;

/**
 * Polls `source` as its type does, counted against the sync's budget. A
 * `truncated` answer with no fresh cursor is thrown as a cursor the
 * provider no longer has is (`SourceError.resync`), so the two are taken
 * alike: the source loses its cursor, and its next poll has none. One
 * with a fresh cursor is a poll that succeeded (`PollAnswer`).
 */
const pollSource = async (
  env: Env,
  listened: ListenedEvent,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget
): Promise<Polled> => {
  const answer = await listened.poll(env, source, connection, budget);
  const { cursor } = answer;
  if (cursor === null) {
    throw new SourceError(
      (answer.truncated === true ? answer.reason : undefined) ??
        "The poll can't read on from the source's cursor",
      { resync: true }
    );
  }
  return { ...answer, cursor };
};

/** Longest ID an event takes (core's `connectorEventSchema`). */
const eventIdMaxLength = 200;

/**
 * The ID an event is delivered under, and an item named in the audit
 * log's provenance (a sync's record too, whose ID may be longer than an
 * audit identifier): the provider's ID of the item, or, when that is
 * longer than an event's ID may be, its hash. Either is the same for the
 * same item read again, which is all the ID is for (the outbox's key, but
 * a sync page's part's, keyed by its page: `ReadEvent`; core's trigger
 * key; the audit log's provenance). The payload of connect's own types
 * carries the provider's ID in full whichever it is; a declared event's
 * carries what its connector put in it, and a sync's page its records'.
 */
const eventIdOf = async (id: string): Promise<string> =>
  id.length <= eventIdMaxLength ? id : `sha256:${await sha256Hex(id)}`;

/** What a sync's page tells `keepRead`. */
type KeptPage = Pick<
  SyncRead,
  "provenance" | "changed" | "deleted" | "relist" | "stream" | "emptyListing"
> & {
  /**
   * The read's hold on its source, as SQL: its lease, as the read took it.
   * A sync's source keeps no cursor to tell a read another overtook.
   */
  held: SQL;
};

/**
 * What a read's audit event counts: its events, or the records a sync's
 * page changed and deleted.
 */
const countsOf = (
  events: number,
  sync: KeptPage | undefined
): Record<string, number> =>
  sync === undefined
    ? { count: events }
    : { count: sync.changed, deleted: sync.deleted };

/**
 * When the source lost its place, as a page whose changes left a record
 * out sets it, unless it was lost already.
 */
const lostOf = (sync: KeptPage | undefined, at: number) =>
  sync?.relist === true
    ? { lostAt: sql`coalesce(${eventSources.lostAt}, ${at})` }
    : {};

/**
 * What the audit log says of the last page of a listing that saw nothing
 * over records the index holds: recorded with the page's keeping, before
 * its commit, so never lost (sync/declared-syncs.ts). Such a page has no
 * events: nothing seen changes nothing, and a listing names no deleted
 * IDs (`syncPollResultSchemaOf`).
 */
const emptyOf = (
  sync: KeptPage | undefined
): Record<string, number | boolean> =>
  sync?.emptyListing === undefined
    ? {}
    : { emptyListing: true, records: sync.emptyListing };

/**
 * The audit event of a kept read with no events that left something out:
 * records its connector's server `dropped`, changes past a `truncated`
 * page, or, as `empty` says, an empty listing's gap. One event says all.
 */
const lostEntryOf = (
  source: EventSource,
  dropped: number,
  truncated: boolean,
  empty: Record<string, number | boolean>
): AuditEntry | undefined => {
  if (dropped > 0) {
    return sourceEntry("connection.events.dropped", source, {
      reason: "not_declared",
      count: dropped,
      ...(truncated ? { truncated: true } : {}),
      ...empty,
    });
  }
  return truncated || Object.keys(empty).length > 0
    ? sourceEntry("connection.events.truncated", source, empty)
    : undefined;
};

/**
 * Whether a kept read ends its source's stretch of failing: any read of
 * a source that isn't a sync's; of a sync's, only a page of its changes.
 * A listing's pages, the last included, and the deletions a finished
 * listing found are no proof the source reads on: a listing given up at
 * a page that keeps failing reads the pages before it again, and one
 * whose sync restarts on every checkpoint finishes each time, then fails
 * on its changes (sync/declared-syncs.ts `stillFailed`). So such a stretch is
 * told once (`failSyncRead`), however often its listing runs.
 */
const endsStretch = (sync: Pick<KeptPage, "stream"> | undefined): boolean =>
  sync === undefined || sync.stream === "changes";

/**
 * What a kept read leaves of its source's stretch of failing: told no
 * more (`failing_told_at` cleared) once it ended (`endsStretch`), else as
 * it was.
 */
const toldKept = (
  sync: Pick<KeptPage, "stream"> | undefined
): { failingToldAt?: null } =>
  endsStretch(sync) ? { failingToldAt: null } : {};

/**
 * The failures in a row a kept read leaves its source: none, but for a
 * sync's page that doesn't end its stretch (`endsStretch`) of a source
 * that failed `failedLimit` times in a row already, which leaves them as
 * they were, so the stretch counts on to the limit (`syncFailedLimit`),
 * however often its listing is given up or finishes. A listing's pages
 * that fail now and then, below the limit, count afresh after each page.
 */
const failuresKept = (
  sync: Pick<KeptPage, "stream"> | undefined
): number | SQL =>
  endsStretch(sync)
    ? 0
    : sql`CASE WHEN ${eventSources.failures} >= ${failedLimit} THEN ${eventSources.failures} ELSE 0 END`;

/**
 * What a kept read sets of its source's stretch of failing: its failures
 * (`failuresKept`) and told mark (`toldKept`), and the end of any rate
 * limit it was held by (`limited_since`, `waitedOutLimit`): the vendor
 * answered. None of these for a page of the daily relist. A relist is
 * read only while the source has no failures (sync/declared-syncs.ts
 * `syncPositionOf`), and its pages say nothing of whether the source's
 * changes read on: a relist touches none of the source's failure state,
 * so it never ends or hides a stretch.
 */
const stretchKept = (
  sync: Pick<KeptPage, "stream"> | undefined
): { failures?: number | SQL; failingToldAt?: null; limitedSince?: null } =>
  sync?.stream === "relist"
    ? {}
    : { failures: failuresKept(sync), ...toldKept(sync), limitedSince: null };

/**
 * When a read's source is due next, as keeping it sets: at once with more
 * to read, else in a minute. For a sync's page (`sync`) only if it has
 * events (`told`): no read takes the source until core took them all
 * (`dueSources`), and its ack commits the page. One with none stays
 * leased until `readSyncSource` commits it.
 */
const nextPollOf = (
  hasMore: boolean,
  sync: KeptPage | undefined,
  told: boolean,
  at: number
): { pollAt?: Date } =>
  sync === undefined || told
    ? { pollAt: new Date(at + (hasMore ? 0 : pollIntervalMs)) }
    : {};

/**
 * What a kept read sets of its source's quiet polls: a sync's page with
 * changes (`told` events) ends them, written only if there were any. A
 * relist's page, and a page of the deletions a finished relist found,
 * leave them as they were: what they tell came with no signal from the
 * vendor, and says nothing of how often the source changes. A page of
 * deletions meets quiet polls only after a relist: a listing's pages all
 * end them (`nextQuietPoll`, this) before its deletions are read.
 */
const quietEnded = (
  source: EventSource,
  sync: KeptPage | undefined,
  told: number
): { quiet?: number } =>
  sync !== undefined &&
  sync.stream !== "relist" &&
  sync.stream !== "deletions" &&
  told > 0 &&
  source.quiet > 0
    ? { quiet: 0 }
    : {};

/**
 * That no event of `sourceId` core hasn't taken is in the outbox but those
 * keyed `keys`, as SQL: a sync's page is kept only while core has taken
 * every event of the one before (sync/declared-syncs.ts), its own events,
 * written in the same batch, left aside. One core put off (`triggered_at`)
 * was taken: its page was committed as it was put off.
 */
const noOtherPage = (sourceId: string, keys: readonly string[]): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${connectorEvents}
    WHERE ${connectorEvents.sourceId} = ${sourceId}
      AND ${connectorEvents.triggeredAt} IS NULL
      AND ${connectorEvents.key} NOT IN (SELECT value FROM json_each(${JSON.stringify(keys)})))`;

/**
 * That a read still holds its source, as SQL: its cursor as it was read,
 * or for a sync's page its lease (`KeptPage.held`) while no other page of
 * the source is in the outbox (`noOtherPage`), its own events keyed
 * `keys`.
 */
const holdOf = (
  source: EventSource,
  sync: KeptPage | undefined,
  keys: readonly string[]
): SQL =>
  (sync === undefined
    ? sameCursor(source)
    : and(sync.held, noOtherPage(source.id, keys))) ?? sql`0`;

/**
 * That a read is still to be kept, as SQL: it still holds its source
 * (`hold`, as `holdOf` says), its consumer may still read there
 * (`consumerMayRead`); and for a sync's page, its connection's owner's
 * erasure not begun.
 */
const keptWhere = (
  hold: SQL,
  source: EventSource,
  connection: Connection,
  sync: KeptPage | undefined
): SQL =>
  and(
    hold,
    consumerMayRead(source.consumer, atOf(source)),
    sync === undefined ? undefined : not(ownerErased(connection.id))
  ) ?? sql`0`;

/**
 * What a read that left `dropped` records out and kept `kept` events sets
 * `dropping_since` to: when it began, if it left any out; cleared, if it
 * kept events and left none out; as it was otherwise.
 */
const droppingOf = (
  dropped: number,
  kept: number,
  droppingSince: SQL
): { droppingSince?: SQL | null } => {
  if (dropped > 0) {
    return { droppingSince };
  }
  return kept > 0 ? { droppingSince: null } : {};
};

/**
 * What a read found, kept: the events in the outbox, where to read on
 * from and when, in one batch with its audit event, one per read: a
 * `connection.events.read` with how many events it found, whether its
 * cursor was truncated, and how many its connector's server left out
 * (`dropped`), naming the items it read as far as one event holds them
 * (`provenanceGroups`), the rest in `connection.events.read.provenance`
 * events with the same request ID, as a call's are (audit.ts
 * `auditCall`). A read that found nothing to keep records what it lost
 * alone: what its server left out (`connection.events.dropped`, its
 * `count`, and `truncated` with it), else the possible gap
 * (`connection.events.truncated`). Each is recorded only if the read's
 * cursor is kept (`sameCursor`): a read that outlived its lease, its
 * source read on by another sync since, keeps no cursor and records
 * nothing, so two syncs that read from one cursor record it once.
 *
 * A read that left records out sets when its source began to
 * (`dropping_since`), unless it already had; one that kept events and
 * left none out clears it, and a read that found nothing leaves it. Its
 * audit event names it (`droppingSince`), read in the same transaction as
 * it is set: the owners of the source's triggers are told once each time
 * it is set, each by that time (core's workflows/connector-source-notices.ts),
 * never once a poll: every record of a connector that matches nothing is left
 * out, poll after poll, and a quiet poll in between says nothing of
 * whether records fit again.
 *
 * `read_at` moves only with a read that reached the end of what the
 * provider had: a read that stopped with more to come leaves it, so the
 * reads that take the rest still count as new what arrived since the last
 * one that caught up (`newSince`), however long ago that was. An item
 * read twice meanwhile is the same event (the outbox's key, and core's).
 *
 * A sync's page (`sync`) keeps no cursor, its checkpoint being its
 * index's (sync/declared-syncs.ts): its events are its `records.changed`, its
 * audit event counts the records it changed and deleted and names their
 * IDs, and one whose changes left a record out has its source list again
 * (`lost_at`). It is kept only while no other page of its source is in
 * the outbox. With events, its source is due as the page says, read once
 * core took them all, whose ack commits the page; with none, its source
 * stays leased until `readSyncSource` commits it.
 *
 * Whether it wrote: its writes run only where `keptWhere` holds, in the
 * same transaction as that is read, so a sync's page is committed only
 * when they ran.
 */
const keepRead = async (
  env: Env,
  source: EventSource,
  connection: Connection,
  action: string,
  found: Kept,
  readAt: Date,
  sync?: KeptPage
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const events = await Promise.all(
    found.events.map(async (event) => {
      const id = await eventIdOf(event.id);
      return {
        id,
        key: JSON.stringify([source.id, event.key ?? id]),
        payload: event.payload,
        stamp: event.stamp,
      };
    })
  );
  const done = new Date();
  const hold = holdOf(
    source,
    sync,
    events.map((event) => event.key)
  );
  const truncated = found.truncated === true;
  const { dropped = 0 } = found;
  // When the source began leaving records out, as this read leaves it.
  const droppingSince = sql`coalesce(${eventSources.droppingSince}, ${done.getTime()})`;
  // What a sync's page kept is the records it told, not its events: a
  // listing's end told the Brain with nothing changed keeps none.
  const dropping = droppingOf(
    dropped,
    sync === undefined ? events.length : sync.changed + sync.deleted,
    droppingSince
  );
  const update = db
    .update(eventSources)
    .set({
      cursor: found.cursor,
      // A sync's page with no events is committed after this, and its
      // stretch of failing ends only once it is (`readSyncSource`).
      ...(sync !== undefined && events.length === 0 ? {} : stretchKept(sync)),
      ...(found.hasMore ? {} : { readAt }),
      ...nextPollOf(found.hasMore, sync, events.length > 0, done.getTime()),
      ...quietEnded(source, sync, events.length),
      updatedAt: done,
      ...dropping,
      ...lostOf(sync, done.getTime()),
    })
    .where(keptWhere(hold, source, connection, sync))
    .returning({ id: eventSources.id });
  // Never for a connection whose owner's erasure began: a read that was
  // out as it began keeps nothing of theirs after it
  // (erasure/person-erasure.ts). Only while the read still holds its source
  // (its cursor, read before the update that moves it, or a sync's lease): a
  // read another sync overtook keeps nothing, and the sync that holds it reads
  // its events again.
  const inserts: BatchItem<"sqlite">[] = events.map((event) =>
    db
      .insert(connectorEvents)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${event.key},
          ${connection.id},
          ${JSON.stringify({
            id: event.id,
            connection: connection.id,
            owner: connection.ownerUserId,
            ...(source.resource === "" ? {} : { resource: source.resource }),
            action,
            type: source.type,
            payload: event.payload,
            ...(event.stamp === undefined ? {} : { stamp: event.stamp }),
          })},
          0, ${done.getTime()}, ${done.getTime()}, NULL
          WHERE NOT ${ownerErased(connection.id)}
            AND EXISTS (SELECT 1 FROM ${eventSources}
              WHERE ${keptWhere(hold, source, connection, sync)})`
      )
      .onConflictDoNothing()
  );
  // Read on the source's row as it stood before this read's update.
  const kept = {
    from: eventSources,
    where: keptWhere(hold, source, connection, sync),
    ...(dropped > 0
      ? {
          counted: { droppingSince },
        }
      : {}),
  };
  if (dropped > 0) {
    // For Grasp's staff, as every lost event is (`events.dropped`): a
    // connector whose vendor's records don't fit its event, by its type
    // and how many, never what the records say.
    log.error("events.left_out", { type: source.type, count: dropped });
  }
  if (events.length === 0) {
    const lost = lostEntryOf(source, dropped, truncated, emptyOf(sync));
    if (lost !== undefined) {
      return await recordEventIf(env, lost, kept, [update]);
    }
    const updated = await update;
    return updated.length > 0;
  }
  const [first = [], ...rest] = provenanceGroups(
    sync === undefined
      ? events.map(({ id }) => id)
      : await Promise.all(sync.provenance.map(eventIdOf))
  );
  const common = {
    actor: { type: "system" },
    target: { type: "connection", id: connection.id },
    requestId: crypto.randomUUID(),
  } satisfies Partial<AuditEntry>;
  const where = {
    type: source.type,
    ...(source.resource === "" ? {} : { resource: source.resource }),
    consumer: source.consumer,
  };
  // A listing of the Brain's that saw nothing still tells core its end
  // (sync/declared-syncs.ts): the gap is recorded as when it tells nothing.
  const empty = emptyOf(sync);
  const gap =
    Object.keys(empty).length === 0
      ? []
      : [
          {
            from: kept.from,
            where: kept.where,
            entry: sourceEntry("connection.events.truncated", source, empty),
          },
        ];
  const others = [
    ...rest.map((group) => ({
      from: kept.from,
      where: kept.where,
      entry: {
        ...common,
        action: "connection.events.read.provenance",
        provenance: group,
        detail: where,
      },
    })),
    ...gap,
  ];
  const writes = [...inserts, update];
  // Every event's condition is read before the update moves the cursor:
  // the writes go with the last of them.
  const [wrote = false] = await recordEventsIf(env, [
    {
      ...kept,
      entry: {
        ...common,
        action: "connection.events.read",
        provenance: first,
        detail: {
          ...where,
          ...countsOf(events.length, sync),
          ...(truncated ? { truncated: true } : {}),
          ...(dropped > 0 ? { dropped } : {}),
        },
      },
      writes: others.length === 0 ? writes : [],
    },
    ...others.map((other, at) => ({
      ...other,
      writes: at === others.length - 1 ? writes : [],
    })),
  ]);
  return wrote;
};

/**
 * Puts off a source whose connection is paused (`connect.rate_limited`)
 * until the pause ends, with no failure counted: its vendor asked every
 * caller to wait, not this source alone. A sync's read waits it out as its
 * own rate limit instead (`waitedOutLimit`). Only while `held`, the read's
 * hold on the source (by default its cursor as read). Whether it was
 * paused.
 */
const waitedOutPause = async (
  env: Env,
  source: EventSource,
  error: unknown,
  held: SQL = heldBy(source)
): Promise<boolean> => {
  const paused = pausedWait(error);
  if (paused === undefined) {
    return false;
  }
  await drizzle(env.DB)
    .update(eventSources)
    .set({ pollAt: new Date(Date.now() + paused.retryAfterMs) })
    .where(held);
  return true;
};

/**
 * How long a source waits after its `failures`th failure in a row, not a
 * refusal: as long as the provider asked, or backing off to `maxWait`;
 * for a service no connection fixes (`noConnectionFixes`), an hour at
 * least, primed or not, as nothing but switching it on changes it.
 */
const failedWait = (
  error: SourceError | undefined,
  failures: number,
  maxWait: number
): number => {
  // The provider's own wait as it gave it; only a computed one is capped.
  const wait = error?.retryAfterMs ?? Math.min(backoffMs(failures), maxWait);
  return error?.noConnectionFixes === true ? Math.max(wait, maxWaitMs) : wait;
};

/**
 * How many times in a row a sync's `source` failed with this failure: one
 * more, or `syncFailedLimit` at least for one that fails it outright.
 */
const failuresAfter = (
  source: EventSource,
  error: SourceError | undefined
): number =>
  error?.failsSource === true
    ? Math.max(source.failures + 1, syncFailedLimit)
    : source.failures + 1;

/**
 * What the audit log records of a source's failures in a row, beside its
 * type and part (`sourceEntry`): the status it last failed with, and what
 * the failure was where no change to the connection helps, so the inbox
 * says what does and offers no way to the connection (core's
 * workflows/connector-source-notices.ts reads it as `SourceEventDetail`): the
 * service isn't switched on for Grasp, the company's own settings there
 * don't allow Grasp, or the source itself failed. Never so of a refusal
 * (`failRead`).
 */
const failedDetail = (
  sourceError: SourceError | undefined,
  failures: number
): Pick<SourceEventDetail, "serviceOff" | "orgBlocked" | "failsSource"> & {
  status?: number;
  failures: number;
} => ({
  ...(sourceError?.status === undefined ? {} : { status: sourceError.status }),
  failures,
  ...(sourceError?.serviceOff === true ? { serviceOff: true } : {}),
  ...(sourceError?.orgBlocked === true ? { orgBlocked: true } : {}),
  ...(sourceError?.failsSource === true ? { failsSource: true } : {}),
});

/**
 * Whether a source's `failures`th failure in a row, failing with
 * `sourceError`, is a refusal (`failRead`).
 */
const refusedAt = (
  sourceError: SourceError | undefined,
  failures: number
): boolean =>
  sourceError?.noConnectionFixes !== true &&
  sourceError?.status !== undefined &&
  !sourceError.throttled &&
  refusedStatuses.has(sourceError.status) &&
  failures >= failedLimit;

/**
 * A read that failed, or whose result couldn't be kept: the source waits
 * longer, or as long as the provider asked, and starts over when its
 * cursor is gone (from its last read, where the provider can). Its
 * `failedLimit`th failure in a row is recorded in the audit log, once a
 * stretch of failing (unless `failing_told_at` says it was told already,
 * set with the event and cleared as `toldKept` says): as
 * refused when the provider refused access, and the source is read only
 * daily for as long as it is; as failed for any other reason, and it goes
 * on being tried. A service no connection fixes (`noConnectionFixes`) is
 * never refused, and waits an hour at least, primed or not: nothing but
 * switching it on changes it. Recorded only if the failure is counted,
 * while the read still holds the source by its cursor as read, so a read
 * that outlived its lease, its source read on by another sync since,
 * counts nothing and so records nothing. A sync's source fails otherwise
 * (`failSyncRead`).
 */
const failRead = async (
  env: Env,
  source: EventSource,
  error: unknown,
  maxWait = maxWaitMs
): Promise<void> => {
  const db = drizzle(env.DB);
  const sourceError = error instanceof SourceError ? error : undefined;
  const held = heldBy(source);
  const failures = source.failures + 1;
  const refused = refusedAt(sourceError, failures);
  const wait = refused
    ? dailyWaitMs
    : failedWait(sourceError, failures, maxWait);
  log.warn("events.read_failed", {
    type: source.type,
    failures,
    ...(sourceError?.status === undefined
      ? {}
      : { status: sourceError.status }),
    ...errorFields(error),
  });
  const now = new Date();
  // The stretch of failing is told at the limit, once: the source keeps
  // when it was told until the stretch ends (`toldKept`).
  const tells = failures === failedLimit;
  const update = db
    .update(eventSources)
    .set({
      failures,
      pollAt: new Date(now.getTime() + wait),
      ...(sourceError?.resync === true ? { cursor: null, lostAt: now } : {}),
      ...(tells
        ? {
            failingToldAt: sql`coalesce(${eventSources.failingToldAt}, ${now.getTime()})`,
          }
        : {}),
      updatedAt: now,
    })
    .where(held);
  if (!tells) {
    await update;
    return;
  }
  // Recorded only for a stretch not told yet, read before the update: one
  // told already keeps the time it was told.
  await recordEventWith(
    env,
    [update],
    sourceEntry(
      refused ? "connection.events.refused" : "connection.events.failed",
      source,
      // The cause of this, the last of the failures, is what it carries.
      failedDetail(sourceError, failures)
    ),
    {
      from: eventSources,
      where: and(held, isNull(eventSources.failingToldAt)) ?? sql`0`,
      read: "before",
    }
  );
};

/**
 * How long a sync's read was rate limited for, if it was: as long as the
 * vendor asked (`throttled`), a minute if it didn't say; or as long as
 * its connection's pause has left (`connect.rate_limited`), which a rate
 * limit of another read on the connection set (network/egress.ts): the same
 * vendor's limit, which would otherwise reach only the first source read.
 */
const limitOf = (
  error: unknown
): { waitMs: number; sourceError?: SourceError } | undefined => {
  if (error instanceof SourceError) {
    return error.throttled && !error.resync && !error.failsSource
      ? { waitMs: error.retryAfterMs ?? pollIntervalMs, sourceError: error }
      : undefined;
  }
  const paused = pausedWait(error);
  return paused === undefined ? undefined : { waitMs: paused.retryAfterMs };
};

/**
 * Puts off a sync's source whose read was rate limited (`limitOf`) for
 * as long as the limit asks, but a day at least for one read only daily,
 * with no failure counted, while the read holds its lease (`leased`).
 * Whether it was rate limited. A read of the daily relist too, which
 * then gives way to the source's changes (`syncReadFailed`).
 *
 * As a rate limit counts no failure, a source limited on every read
 * would never reach `syncFailedLimit`, however long it lasts: the source
 * keeps when it was first limited (`limited_since`) until a read of it
 * is kept (`stretchKept`) or its connection is signed in to again
 * (`signedInSources`), and a limit more than a day after that tells its
 * people as a failing source's stretch is told (`failSyncRead`): once,
 * marked `rateLimited` (which core's workflows/connector-source-notices.ts
 * reads). The event and the told mark (`failing_told_at`) are written in one
 * transaction under one condition, read before the update: the lease
 * held, the mark unset, and `limited_since` over a day old, so a sign-in
 * that starts the day over while the read is out leaves both unwritten.
 */
const waitedOutLimit = async (
  env: Env,
  source: EventSource,
  error: unknown,
  leased: SQL
): Promise<boolean> => {
  const limit = limitOf(error);
  if (limit === undefined) {
    return false;
  }
  const { sourceError } = limit;
  log.warn("events.read_throttled", {
    type: source.type,
    ...(sourceError?.status === undefined
      ? {}
      : { status: sourceError.status }),
  });
  const now = Date.now();
  // One read only daily (`syncFailedLimit`) waits its day at least.
  const least = source.failures >= syncFailedLimit ? dailyWaitMs : 0;
  const dayAgo = now - dailyWaitMs;
  const tells =
    source.limitedSince !== null &&
    source.limitedSince.getTime() < dayAgo &&
    source.failingToldAt === null;
  const update = drizzle(env.DB)
    .update(eventSources)
    .set({
      pollAt: new Date(now + Math.max(limit.waitMs, least)),
      limitedSince: sql`coalesce(${eventSources.limitedSince}, ${now})`,
      ...(tells
        ? {
            // As the event's condition says, on the row as it was.
            failingToldAt: sql`CASE WHEN ${eventSources.limitedSince} < ${dayAgo} THEN coalesce(${eventSources.failingToldAt}, ${now}) ELSE ${eventSources.failingToldAt} END`,
          }
        : {}),
      updatedAt: new Date(now),
    })
    .where(leased);
  if (!tells) {
    await update;
    return true;
  }
  await recordEventWith(
    env,
    [update],
    sourceEntry("connection.events.failed", source, {
      ...failedDetail(sourceError, source.failures),
      ...({ rateLimited: true } satisfies Pick<
        SourceEventDetail,
        "rateLimited"
      >),
    }),
    {
      from: eventSources,
      where:
        and(
          leased,
          isNull(eventSources.failingToldAt),
          lt(eventSources.limitedSince, new Date(dayAgo))
        ) ?? sql`0`,
      read: "before",
    }
  );
  return true;
};

/**
 * A failed read of the daily relist (`began`, at `now`): the source is
 * due again after the poll interval, or as long as the vendor asked
 * (`retryAfterMs`) if longer, its failures, wait, told mark and
 * quiet polls untouched, as they are its changes' (sync/declared-syncs.ts
 * `syncPositionOf`), and the failure is counted against the relist alone
 * (sync/declared-syncs.ts `countRelistFailure`). Only while the read holds its
 * lease (`leased`): one that outlived it counts nothing.
 */
const failRelistRead = async (
  env: Env,
  source: EventSource,
  error: unknown,
  leased: SQL,
  began: ReadPosition,
  now: number
): Promise<void> => {
  log.warn("events.sync_relist_failed", {
    type: source.type,
    ...errorFields(error),
  });
  const retryAfterMs =
    error instanceof SourceError ? (error.retryAfterMs ?? 0) : 0;
  const held = await drizzle(env.DB)
    .update(eventSources)
    .set({
      pollAt: new Date(Date.now() + Math.max(pollIntervalMs, retryAfterMs)),
      updatedAt: new Date(),
    })
    .where(leased)
    .returning({ id: eventSources.id });
  if (held.length === 0) {
    return;
  }
  // The read's own lease, as it staged under: a later read's page is kept.
  await countRelistFailure(env, source, began, error, {
    limit: failedLimit,
    now,
    leaseEnds: now + readLeaseMs,
  }).catch((countError: unknown) => {
    log.error("events.sync_relist_failure_uncounted", {
      type: source.type,
      ...errorFields(countError),
    });
  });
};

/**
 * A sync's read that failed (`readSyncSource`), begun at `readAt`. One
 * of the daily relist is the relist's alone (`failRelistRead`): it counts
 * nothing, waits nothing and tells nothing of the source's, and is never
 * read while the source fails. Any other is held as `failRead` holds any
 * other source's but in three ways, a rate limit never reaching it: the
 * vendor asked every caller to call less, which says nothing of the
 * source, so it waits and counts no failure (`syncReadFailed`,
 * `waitedOutLimit`). Each `failedLimit`th failure in a row of a stretch (the 10th,
 * 20th, and so on) gives up the listing the read began at (`began`,
 * unknown when the read failed before it knew, or when it was a restart,
 * which gave its listing up itself): the next listing starts from the
 * start, with a fresh cursor, which helps when the failure is tied to the
 * listing's cursor. A listing runs only while the source has lost its
 * place or has no changes to read on from, and giving up changes neither,
 * so the changes stay held back until a listing finishes. The pages such
 * a listing reads again, and the listing's last page too, leave the
 * failures as they were (`failuresKept`), so the stretch goes on counting
 * across the listings given up or finished, and a stray failure in it
 * keeps the listing's place. At its
 * `syncFailedLimit`th failure in a row, or at once for one that fails it
 * outright (`failsSource`), the audit log says so, once, in the same
 * transaction, as refused when the provider refused access, else as
 * failed, which tells the owners of its triggers (core's
 * workflows/connector-source-notices.ts), and the source is read only daily
 * from then on. It keeps when it was told (`failing_told_at`), so each daily
 * failure after tells nothing, until a page of its changes is kept
 * (`toldKept`) or someone signs in to its connection again
 * (`signedInSources`). Nothing
 * is recorded before that, not at `failedLimit` as for other sources (one
 * stretch, one notice), and a refusal backs off as any failure does. Any
 * failure ends a run of quiet polls. Every write only while the read
 * holds its lease (`leased`, its `poll_at` as the read took it): a read
 * that outlived it, its source taken since by another sync, which may
 * have read it well, or by a sign-in, counts nothing, tells nothing and
 * gives up no listing. Whether it counted a failure, as its own write
 * says.
 */
const failSyncRead = async (
  env: Env,
  source: EventSource,
  error: unknown,
  leased: SQL,
  began?: ReadPosition,
  readAt = Date.now()
): Promise<boolean> => {
  if (began?.stream === "relist") {
    await failRelistRead(env, source, error, leased, began, readAt);
    return false;
  }
  const sourceError = error instanceof SourceError ? error : undefined;
  const now = Date.now();
  const failures = failuresAfter(source, sourceError);
  const failing = failures >= syncFailedLimit;
  log.warn("events.read_failed", {
    type: source.type,
    failures,
    ...(sourceError?.status === undefined
      ? {}
      : { status: sourceError.status }),
    ...errorFields(error),
  });
  const update = drizzle(env.DB)
    .update(eventSources)
    .set({
      failures,
      quiet: 0,
      pollAt: new Date(
        now +
          (failing ? dailyWaitMs : failedWait(sourceError, failures, maxWaitMs))
      ),
      ...(failing
        ? {
            failingToldAt: sql`coalesce(${eventSources.failingToldAt}, ${now})`,
          }
        : {}),
      ...(sourceError?.resync === true
        ? { cursor: null, lostAt: new Date(now) }
        : {}),
      updatedAt: new Date(now),
    })
    .where(leased)
    .returning({ id: eventSources.id });
  let counted: boolean;
  if (failing) {
    // Told once, at the limit: it keeps when, as any source's stretch of
    // failing (`failing_told_at`), so its daily failures tell nothing more.
    const { written } = await recordEventWith(
      env,
      [update],
      sourceEntry(
        refusedAt(sourceError, failures)
          ? "connection.events.refused"
          : "connection.events.failed",
        source,
        failedDetail(sourceError, failures)
      ),
      {
        from: eventSources,
        where: and(leased, isNull(eventSources.failingToldAt)) ?? sql`0`,
        read: "before",
      }
    );
    const [failed] = written;
    counted = Array.isArray(failed) && failed.length > 0;
  } else {
    const written = await update;
    counted = written.length > 0;
  }
  if (counted && began !== undefined && failures % failedLimit === 0) {
    await abandonFailedListing(env, source, began).catch(
      (abandonError: unknown) => {
        log.error("events.sync_listing_kept", {
          type: source.type,
          ...errorFields(abandonError),
        });
      }
    );
  }
  return counted;
};

/**
 * Gives the failing sync sources of connection `connectionId` their next
 * read now, their failures and that they were told forgotten, as someone
 * signs in to it again (credentials/oauth.ts): the statement, for the batch
 * that keeps the new sign-in, under its condition `signedIn`, whose
 * `connection.reconnected` event records it. Their `poll_at` moves, so a
 * read still out with the old sign-in no longer holds its lease
 * (`failSyncRead`) and counts nothing against the new one. A sync source
 * the vendor rate limits, failing in no other way (no failures, told of
 * its limit or not), only starts its stretch of limits over, told no
 * more (`limited_since`, `failing_told_at`, `waitedOutLimit`): it still
 * waits as long as the vendor asked, its read under way too. Sync sources
 * that weren't failing or limited are left as they are, their reads
 * under way too, and every other source as any sign-in leaves it: its
 * reads are held by their cursor (`failRead`), not a lease a sign-in
 * could take back.
 */
export const signedInSources = (
  db: DrizzleD1Database,
  connectionId: string,
  signedIn: SQL
) => {
  const now = new Date();
  // Failing: told of its failures, or not yet. One with none is limited.
  const failing = sql`${eventSources.failures} > 0`;
  return db
    .update(eventSources)
    .set({
      // Due now, but never the very time it had: a read whose lease ends
      // now would still hold it.
      pollAt: sql`CASE WHEN NOT (${failing}) THEN ${eventSources.pollAt} WHEN ${eventSources.pollAt} = ${now.getTime()} THEN ${now.getTime() - 1} ELSE ${now.getTime()} END`,
      failures: 0,
      failingToldAt: null,
      limitedSince: null,
      quiet: sql`CASE WHEN ${failing} THEN 0 ELSE ${eventSources.quiet} END`,
      updatedAt: now,
    })
    .where(
      and(
        eq(eventSources.connectionId, connectionId),
        isSyncSql(),
        or(
          failing,
          isNotNull(eventSources.failingToldAt),
          isNotNull(eventSources.limitedSince)
        ),
        sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${signedIn})`
      )
    );
};

/**
 * Marks `connection` for connecting again when its vendor refused a poll
 * of a declared event or sync for the connection's access
 * (`SourceError.accessDenied`), by the rule of a refused call of the
 * poll's read action (credentials/tokens.ts `markIfGrantLacks`): only where the
 * provider asks by class, its grant lacks a right of the action's class,
 * and that class is on for anyone (`classesOn`, as core sent it), which
 * connecting again then gives. A class switched off is never marked for:
 * connecting again wouldn't give its rights, and each poll would ask
 * again. Connect's own types (`readAs` none) are never marked here.
 * Whether it marked the connection now: a marking that fails is logged,
 * and the read's failure then counted as any other.
 */
const markIfRefusedForRights = async (
  env: Env,
  { listened, source, connection }: PolledSource,
  error: unknown,
  classesOn: readonly CompanyToolClass[]
): Promise<boolean> => {
  if (
    !(error instanceof SourceError) ||
    !error.accessDenied ||
    listened.readAs === undefined
  ) {
    return false;
  }
  try {
    return await markIfGrantLacks(env, connection.id, {
      ...listened.readAs,
      classesOn,
    });
  } catch (markError) {
    log.error("events.refusal_unmarked", {
      type: source.type,
      ...errorFields(markError),
    });
    return false;
  }
};

/**
 * What a sync weighs a refused poll by: the classes core says are on
 * (`markIfRefusedForRights`), and the connections this sync found
 * stopped, by a refusal it marked or a read refused as inactive
 * (`waitedForConnection`), whose other sources it no longer reads.
 */
export interface Refusals {
  classesOn: readonly CompanyToolClass[];
  stopped: Set<string>;
}

/** Whether `connection` is active, as this sync last found it. */
export const activeNow = ({ id, status }: Connection, { stopped }: Refusals) =>
  status === "active" && !stopped.has(id);

/**
 * Whether a source's failed read was its connection's, not its own: the
 * connection is paused (`waitedOutPause`), it stopped being active since
 * this sync listed it (`connect.connection_inactive`), or the vendor
 * refused the poll for rights connecting again gives and the connection
 * is marked for that now (`markIfRefusedForRights`). A stopped
 * connection's source waits as an inactive connection's does (`pollDue`),
 * while its read still holds it (`held`), and nothing is counted or told
 * of it: a failure would wait the connection out longer than connecting
 * again takes, and tell of it as the source's. The connection's other
 * sources due in this sync wait with it, unread (`Refusals.stopped`).
 */
const waitedForConnection = async (
  env: Env,
  polled: PolledSource,
  error: unknown,
  refusals: Refusals,
  held: SQL
): Promise<boolean> => {
  if (await waitedOutPause(env, polled.source, error, held)) {
    return true;
  }
  const stopped =
    connectErrors.codeOf(error) === "connect.connection_inactive" ||
    (await markIfRefusedForRights(env, polled, error, refusals.classesOn));
  if (!stopped) {
    return false;
  }
  refusals.stopped.add(polled.connection.id);
  await drizzle(env.DB)
    .update(eventSources)
    .set({ pollAt: new Date(Date.now() + inactiveWaitMs) })
    .where(held);
  return true;
};

/** A source being polled, as it is read: how it is listened for, and on which connection. */
interface PolledSource {
  listened: ListenedAs;
  source: EventSource;
  connection: Connection;
}

/**
 * Reads one source that is due, and keeps what it found, if the outbox
 * has `room` for it: how many events it kept, none when it had no room or
 * the sync's budget ran out (the source is left as it was, due, for a
 * later sync).
 */
const readSource = async (
  env: Env,
  listened: ListenedEvent,
  source: EventSource,
  connection: Connection,
  room: number,
  budget: RequestBudget,
  refusals: Refusals
): Promise<number> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  if (!(await takeSource(env.DB, source, now))) {
    return 0;
  }
  try {
    const found = await pollSource(env, listened, source, connection, budget);
    if (found.events.length > room) {
      // Kept nothing, nor moved on: read again once there's room.
      await db
        .update(eventSources)
        .set({ pollAt: source.pollAt })
        .where(leasedAt(source, now));
      return 0;
    }
    await keepRead(
      env,
      source,
      connection,
      listened.action,
      found,
      new Date(now)
    );
    return found.events.length;
  } catch (error) {
    if (error instanceof SourceError && error.spent) {
      // Not the source's failure: read again by the next sync.
      await db
        .update(eventSources)
        .set({ pollAt: source.pollAt })
        .where(leasedAt(source, now));
      return 0;
    }
    if (
      await waitedForConnection(
        env,
        { listened, source, connection },
        error,
        refusals,
        heldBy(source)
      )
    ) {
      return 0;
    }
    await failRead(env, source, error);
    return 0;
  }
};

/**
 * Answers a sync's page staged for nothing (`notStaged`): a source whose
 * index was erased for it ended, though it is still listed (a sync that
 * stopped it died before removing it, while another still listened
 * there), so it is stopped now, and started afresh, as another source, by
 * the next sync that wants it; one whose connection is gone or whose
 * owner's erasure began is left as it is; any other is due again
 * (`dueAgain`).
 */
const refusedPage = async (
  env: Env,
  source: EventSource,
  notStaged: NotStaged,
  dueAgain: PromiseLike<unknown>
): Promise<void> => {
  log.warn("events.sync_page_refused", {
    type: source.type,
    outcome: notStaged,
  });
  if (notStaged === "erased") {
    await stopSource(env, source);
  } else if (notStaged !== "gone") {
    await dueAgain;
  }
};

/**
 * When a sync's source whose page had nothing to tell is read next: once
 * it `caughtUp` (committed, nothing more to read: no listing to go on
 * with, finish or begin, no deletions it found left), after one more
 * quiet poll, waiting longer (`quietWaitMs`) but never past when its
 * daily relist may read (sync/declared-syncs.ts `relistReadAt`), so the relist
 * starts on time; at
 * once while that is now, a relist under way or due, its quiet polls as
 * they were, to go on from once it finished. Otherwise at once, its quiet
 * polls ended.
 */
const nextQuietPoll = async (
  env: Env,
  source: EventSource,
  caughtUp: boolean
): Promise<{ pollAt: Date; quiet?: number }> => {
  if (!caughtUp) {
    return { pollAt: new Date(), quiet: 0 };
  }
  // An index that can't say reads on at once: its next read asks it again.
  const relistAt = await relistReadAt(env, source).catch((error: unknown) => {
    log.error("events.sync_relist_unknown", {
      type: source.type,
      ...errorFields(error),
    });
    return 0;
  });
  const now = Date.now();
  if (relistAt <= now) {
    return { pollAt: new Date(now) };
  }
  const quiet = source.quiet + 1;
  return {
    pollAt: new Date(Math.min(now + quietWaitMs(quiet), relistAt)),
    quiet,
  };
};

/**
 * A sync's read that failed (`readSyncSource`), holding its lease
 * (`leased`), begun at `readAt` where `began` says: a rate limit, the
 * vendor's or its connection's pause, is waited out as the source's own
 * (`waitedOutLimit`), the relist's too: it starts the source's stretch of
 * limits, and no relist is read while that lasts (sync/declared-syncs.ts
 * `syncPositionOf`), so the next read is of its changes, which counts
 * toward telling; a relist read only behind a pause would never reach
 * it. A failure that was its
 * connection's waits with it (`waitedForConnection`); any other fails
 * the read (`failSyncRead`). Whether it was rate limited.
 */
const syncReadFailed = async (
  env: Env,
  polled: PolledSource,
  error: unknown,
  read: {
    refusals: Refusals;
    leased: SQL;
    began: ReadPosition | undefined;
    readAt: number;
  }
): Promise<boolean> => {
  const { source } = polled;
  const { refusals, leased, began, readAt } = read;
  if (await waitedOutLimit(env, source, error, leased)) {
    return true;
  }
  if (!(await waitedForConnection(env, polled, error, refusals, leased))) {
    await failSyncRead(env, source, error, leased, began, readAt);
  }
  return false;
};

/**
 * Whether a source is caught up once `read`, a page with nothing to tell,
 * was committed as `outcome` says: only on a page of its own that ends
 * nothing and begins nothing. A relist's goes on; a finished listing may
 * have left deletions to send, and its changes come next; a page that left
 * a record out lists again.
 */
const caughtUpOn = (read: SyncRead, outcome: CommitOutcome): boolean =>
  read.stream !== "relist" &&
  outcome === "committed" &&
  !read.hasMore &&
  !read.relist;

/** Counts a read of `source` from `began` in `listings`, by type, if a listing or a relist. */
const countListing = (
  listings: Map<string, number> | undefined,
  { type }: EventSource,
  { stream }: ReadPosition
): void => {
  if (stream !== "changes") {
    listings?.set(type, (listings.get(type) ?? 0) + 1);
  }
};

/** What a poll of a source did. */
interface PollResult {
  /** How many events it kept. */
  kept: number;
  /**
   * When the source is due, if its daily relist is to be read now: its
   * changes were read to their end and had nothing to tell core.
   */
  relistAt?: Date;
  /** Whether a sync's read was rate limited (`waitedOutLimit`). */
  limited?: boolean;
}

/**
 * Reads the next page of one sync source that is due (sync/declared-syncs.ts),
 * a page of the deletions a finished listing found while any are left,
 * and keeps it: what it did, or `null` when the sync's budget
 * ran out (the source is left as it was, due, for a later sync; its
 * staged page is replaced by the next). The caller reads it only while
 * the outbox has room for a read (`eventsPerRead`), never less than its
 * largest page (`pagePartsMax`). A page with events is committed by the
 * ack of the last of them (`ackConnectorEvents`), and its source is due
 * as the page says (at once with more to read, else in a minute), read
 * once core took them all. A page with none is committed here once its
 * keeping wrote, the source leased until then. A page staged for nothing
 * (the index refused it, or the connection's owner's erasure began) keeps
 * nothing, and a source whose index was erased for it is stopped
 * (`stopSource`); one whose keeping wrote nothing (the source dropped, the
 * erasure begun since, another page of it still in the outbox) is never
 * committed. Once its last page is committed, a listing that began
 * because the source lost its place gives it back (`foundAgain`). A
 * failure is counted only while the read still holds its lease: one that
 * outlived it counts nothing. Once the source has failed `failedLimit`
 * times in a row, that failure and each `failedLimit`th after it give up
 * the listing the read was reading, and its `syncFailedLimit`th tells its
 * owners once and has it read only daily (`failSyncRead`).
 * A page with nothing to tell that caught up is one more quiet poll, its
 * next waiting longer (`nextQuietPoll`).
 * Where the read begins, the daily relist's turn included, is the
 * index's (`syncPositionOf`), at this read's `now`. One that begins in a
 * listing or a relist is counted by its type in `listings`, whatever
 * comes of it: it asks the vendor for a page all the same.
 */
export const readSyncSource = async (
  env: Env,
  listened: ListenedSync,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget,
  refusals: Refusals,
  listings?: Map<string, number>
): Promise<PollResult | null> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  if (!(await takeSource(env.DB, source, now))) {
    return { kept: 0 };
  }
  const leased = leasedAt(source, now);
  const dueAgain = db
    .update(eventSources)
    .set({ pollAt: source.pollAt })
    .where(leased);
  let began: ReadPosition | undefined;
  try {
    began = await syncPositionOf(env, source, now);
    countListing(listings, source, began);
    const read = await readSyncPage(
      env,
      listened.sync,
      source,
      connection,
      budget,
      { readAt: now, leaseEnds: now + readLeaseMs },
      began
    );
    if ("restart" in read) {
      // The restart mark moves only once the failure is counted. A mark
      // that didn't move is the read's own trouble, not a failure to count
      // again: the next restart is answered the same (sync/declared-syncs.ts).
      if (
        await failSyncRead(env, source, read.restart, leased, undefined, now)
      ) {
        await read.mark?.().catch((error: unknown) => {
          log.error("events.sync_restart_unmarked", {
            type: source.type,
            ...errorFields(error),
          });
        });
      }
      return { kept: 0 };
    }
    if ("notStaged" in read) {
      await refusedPage(env, source, read.notStaged, dueAgain);
      return { kept: 0 };
    }
    const wrote = await keepRead(
      env,
      source,
      connection,
      listened.action,
      {
        events: read.events,
        cursor: null,
        hasMore: read.hasMore,
        dropped: read.dropped,
      },
      new Date(now),
      { ...read, held: leased }
    );
    if (!wrote) {
      return { kept: 0 };
    }
    if (read.events.length > 0) {
      // Core takes its events; the ack of the last commits the page.
      return { kept: read.events.length };
    }
    const outcome = await read.commit();
    const committed = outcome === "committed" || outcome === "finished";
    if (!committed) {
      log.warn("events.sync_commit_refused", {
        type: source.type,
        outcome,
        by: "read",
      });
    }
    // A relist's page is no quiet poll: the changes are read next, on
    // their turn, its quiet polls as they were.
    const caughtUp = caughtUpOn(read, outcome);
    const next =
      read.stream === "relist"
        ? { pollAt: new Date() }
        : await nextQuietPoll(env, source, caughtUp);
    await db
      .update(eventSources)
      .set({
        // Its stretch of failing ends only with the commit: a page that
        // never committed, or whose commit failed, ended nothing.
        ...(committed ? stretchKept(read) : {}),
        ...next,
        ...(outcome === "finished" ? foundAgain(now) : {}),
      })
      .where(leased);
    // Caught up and due again already: its relist is under way, or due.
    return caughtUp && next.pollAt.getTime() <= Date.now()
      ? { kept: 0, relistAt: next.pollAt }
      : { kept: 0 };
  } catch (error) {
    if (error instanceof SourceError && error.spent) {
      await dueAgain;
      return null;
    }
    const limited = await syncReadFailed(
      env,
      { listened, source, connection },
      error,
      { refusals, leased, began, readAt: now }
    );
    return { kept: 0, limited };
  }
};

/**
 * Reads one source that is due as its kind is read: a sync's a page
 * (`readSyncSource`), any other's as far as `room` allows
 * (`readSource`).
 */
const readDue = async (
  env: Env,
  listened: Listened,
  source: EventSource,
  connection: Connection,
  room: number,
  budget: RequestBudget,
  refusals: Refusals,
  listings: Map<string, number>
): Promise<PollResult> =>
  listened.sync === undefined
    ? {
        kept: await readSource(
          env,
          listened,
          source,
          connection,
          room,
          budget,
          refusals
        ),
      }
    : ((await readSyncSource(
        env,
        listened,
        source,
        connection,
        budget,
        refusals,
        listings
      )) ?? { kept: 0 });

/** Most sources one sync primes. */
const primesPerSync = 25;

/**
 * Requests a prime takes: its token and one request (a poll from now
 * reads no pages), or a declared event's two (declared-events.ts). A
 * source is primed only while this much of the sync's budget is left; one
 * that would take more stops at the budget's hard bound
 * (`RequestBudget.spend`) and is primed by the next sync.
 */
const requestsPerPrime = 2;

/**
 * The longest a source waits to be primed again after a failure that
 * isn't a refusal: the provider can't replay what arrives before its
 * position is taken, so priming is tried again soon.
 */
export const primeMaxWaitMs = 5 * 60_000;

/**
 * Takes where a new source of a type that reads on from a position
 * (`EventKind.primed`) stands now, as its first cursor, by a poll from now
 * (`cursor: null`, which answers no events), under the same lease as a
 * read, so two syncs never prime one source at once. It is read from the
 * next sync on, or primed by it once this one's budget is spent.
 *
 * Such a provider can't replay what arrived before its position was
 * taken. So a prime that fails is tried again after at most
 * `primeMaxWaitMs` (a refusal still waits daily, and a service not
 * switched on for Grasp hourly, as a read does), and one
 * that succeeds after failing records the gap, how long the source went
 * without a position, as `connection.events.primed_late`.
 */
const primeSource = async (
  env: Env,
  listened: ListenedEvent,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget,
  refusals: Refusals
): Promise<void> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  if (!(await takeSource(env.DB, source, now))) {
    return;
  }
  try {
    const { cursor } = await pollSource(
      env,
      listened,
      source,
      connection,
      budget
    );
    const primed = db
      .update(eventSources)
      .set({
        cursor,
        failingToldAt: null,
        failures: 0,
        lostAt: null,
        pollAt: new Date(now),
        updatedAt: new Date(),
      })
      .where(sameCursor(source));
    if (source.failures === 0) {
      await primed;
      return;
    }
    // Since it lost its cursor, or, never primed, since it started.
    const since = (source.lostAt ?? source.createdAt).getTime();
    await recordEventIf(
      env,
      sourceEntry("connection.events.primed_late", source, {
        failures: source.failures,
        delayMs: now - since,
      }),
      { from: eventSources, where: sameCursor(source) ?? sql`0` },
      [primed]
    );
  } catch (error) {
    if (error instanceof SourceError && error.spent) {
      await db
        .update(eventSources)
        .set({ pollAt: source.pollAt })
        .where(leasedAt(source, now));
      return;
    }
    if (
      !(await waitedForConnection(
        env,
        { listened, source, connection },
        error,
        refusals,
        heldBy(source)
      ))
    ) {
      await failRead(env, source, error, primeMaxWaitMs);
    }
  }
};

/** That a source is none of `ids`, as SQL. */
const noneOf = (ids: readonly string[]): SQL =>
  sql`${eventSources.id} NOT IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/** That the connection of a row of `event_sources` isn't active, as SQL. */
const inactiveSql = (db: DrizzleD1Database): SQL =>
  notExists(
    db
      .select({ id: connections.id })
      .from(connections)
      .where(
        and(
          eq(connections.id, eventSources.connectionId),
          eq(connections.status, "active")
        )
      )
  );

/**
 * Has `consumer`'s due sources of connections that aren't active wait, but
 * none of `skipped`; those with no position yet stay due, to be primed as
 * soon as their connection is active again.
 */
const waitInactive = async (
  db: DrizzleD1Database,
  consumer: SourceConsumer,
  skipped: readonly string[]
): Promise<void> => {
  const now = Date.now();
  await db
    .update(eventSources)
    .set({ pollAt: new Date(now + inactiveWaitMs) })
    .where(
      and(
        eq(eventSources.consumer, consumer),
        lte(eventSources.pollAt, new Date(now)),
        not(unprimedSql()),
        noneOf(skipped),
        inactiveSql(db)
      )
    );
};

/** A source that is due, as `dueSources` lists it. */
interface DueSource {
  id: string;
  connectionId: string;
  type: string;
  pollAt: Date;
  /** Whether it has no position yet, and is primed rather than read. */
  unprimed: boolean;
}

/**
 * The sources due on active connections, in the order they fell due, but
 * one to prime counts as due `primeMaxWaitMs` earlier: what arrives before
 * its position is taken is never told, so it goes ahead of the reads due up to
 * that long before it, and of no others. None of `skipped`. Nor a sync's source with a page core hasn't taken
 * yet: its pages reach core one at a time, in order (sync/declared-syncs.ts);
 * one whose triggers core started (`triggered_at`) is taken, its routing
 * to waiting runs put off.
 */
const dueSources = async (
  db: D1Database,
  consumer: SourceConsumer,
  skipped: readonly string[]
): Promise<DueSource[]> =>
  await drizzle(db)
    .select({
      id: eventSources.id,
      connectionId: eventSources.connectionId,
      type: eventSources.type,
      pollAt: eventSources.pollAt,
      unprimed: sql`${unprimedSql()}`.mapWith(Boolean),
    })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .where(
      and(
        eq(eventSources.consumer, consumer),
        consumerMayRead(consumer, sourceAtSql),
        lte(eventSources.pollAt, new Date()),
        not(connectionOwnerErased()),
        eq(connections.status, "active"),
        noneOf(skipped),
        sql`NOT (${isSyncSql()} AND ${eventSources.id} IN (
          SELECT ${connectorEvents.sourceId} FROM ${connectorEvents}
            WHERE ${connectorEvents.triggeredAt} IS NULL
        ))`
      )
    )
    .orderBy(
      sql`${eventSources.pollAt} - iif(${unprimedSql()}, ${primeMaxWaitMs}, 0)`
    );

/** `due` with its connection, unless its next read moved since it was listed. */
const stillDue = async (
  db: D1Database,
  due: DueSource
): Promise<{ source: EventSource; connection: Connection } | undefined> => {
  const [row] = await drizzle(db)
    .select({ source: eventSources, connection: connections })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .where(
      and(eq(eventSources.id, due.id), eq(eventSources.pollAt, due.pollAt))
    );
  return row;
};

/**
 * Has a source connect doesn't poll now wait: one of a type nothing
 * listens for (`listened` none), or whose connection isn't active. Only
 * while it is as this sync found it, as `takeSource` takes it, and its
 * connection still not active: a read under way, or a sign-in since, keeps
 * its own time.
 */
const waitUnpolled = async (
  env: Env,
  listened: Listened | undefined,
  source: EventSource
): Promise<void> => {
  const db = drizzle(env.DB);
  await db
    .update(eventSources)
    .set({ pollAt: new Date(Date.now() + inactiveWaitMs) })
    .where(
      and(
        eq(eventSources.id, source.id),
        eq(eventSources.pollAt, source.pollAt),
        listened === undefined ? undefined : inactiveSql(db)
      )
    );
};

/**
 * Who answers the polls of sources of `type`: the provider of one of
 * connect's own types, or the connector a declared type's name starts with.
 */
const connectorOfType = (type: string): string =>
  kindOf(type)?.provider ?? type.slice(0, type.indexOf(declaredTypeSeparator));

/**
 * Polls the sources that are due, a few at once (`pollsAtOnce`): the
 * longest due `primesPerSync` of those that have no position yet, each
 * primed (`primeSource`), and the rest, each read (`readDue`). Reads only
 * while the outbox has room for all the reads under way can find, so it
 * never holds more than `outboxMax`, and while the sync's request budget
 * has their worth left; primes go on meanwhile. Every poll starts before
 * `until`.
 *
 * One source of a connection is polled at a time, as providers limit how
 * many requests one account may have out, and at most
 * `connectorPollsAtOnce` of a connector. A place that frees goes to the
 * connector that holds the fewest, to its first source (`dueSources`). A
 * source a sync doesn't poll keeps its place, and one it polled waits for
 * its next poll, so each has its turn.
 *
 * Each source is polled once a sync, but one of the Brain's whose changes
 * had nothing to tell while its relist is under way or due: a page of the
 * relist follows, behind its connector's other sources. The two take
 * turns, so with one of them a sync the relist of a large mailbox, which
 * only the Brain reads, would take longer than its day. Never a second
 * page of the relist: a page of Gmail's takes some 40% of what Google
 * lets one person's account ask for a minute, and asking for more pauses
 * the connection for everything that uses it.
 *
 * It polls none of `skipped`: the sources this sync's reconcile meant to
 * stop and couldn't, which the next sync stops again. A poll the vendor
 * refuses is weighed against `classesOn`, the classes core says are on
 * (`markIfRefusedForRights`); once a read finds its connection stopped,
 * the connection's other sources wait as an inactive connection's do
 * (`waitedForConnection`).
 *
 * Answers whether it polled every source due, none left for the next sync,
 * the connectors a read of whose was rate limited, and the pages of
 * listings it read (`readSyncSource`).
 */
export const pollDue = async (
  env: Env,
  consumer: SourceConsumer,
  budget: RequestBudget,
  until: number,
  classesOn: readonly CompanyToolClass[],
  skipped: readonly string[]
): Promise<BrainPolled> => {
  const listings = new Map<string, number>();
  const limited = new Set<string>();
  let room = outboxMax - (await outboxHeld(env.DB, consumer));
  let primes = primesPerSync;
  const refusals: Refusals = { classesOn, stopped: new Set() };
  await waitInactive(drizzle(env.DB), consumer, skipped);
  const due = await dueSources(env.DB, consumer, skipped);
  /** The polls under way, by their connection. */
  const polling = new Map<string, Promise<void>>();
  /** How many polls each connector has under way. */
  const held = new Map<string, number>();

  /** Polls `next`, with `free` room in the outbox. */
  const poll = async (next: DueSource, free: number): Promise<PollResult> => {
    const found = await stillDue(env.DB, next);
    if (found === undefined) {
      return { kept: 0 };
    }
    const { source, connection } = found;
    const listened = listenedOf(source.type);
    if (listened === undefined || !activeNow(connection, refusals)) {
      await waitUnpolled(env, listened, source);
      return { kept: 0 };
    }
    if (next.unprimed && listened.sync === undefined) {
      await primeSource(env, listened, source, connection, budget, refusals);
      return { kept: 0 };
    }
    return await readDue(
      env,
      listened,
      source,
      connection,
      free,
      budget,
      refusals,
      listings
    );
  };

  /** Starts polling `next`, holding its places until it ends. */
  const start = (next: DueSource): void => {
    const connector = connectorOfType(next.type);
    const reserved = next.unprimed ? 0 : eventsPerRead;
    const free = room;
    room -= reserved;
    primes -= next.unprimed ? 1 : 0;
    held.set(connector, (held.get(connector) ?? 0) + 1);
    const run = async (): Promise<void> => {
      let polled: PollResult = { kept: 0 };
      try {
        polled = await poll(next, free);
      } catch (error) {
        log.error("events.source_failed", {
          type: next.type,
          ...errorFields(error),
        });
      }
      room += reserved - polled.kept;
      if (polled.limited === true) {
        limited.add(connector);
      }
      if (consumer === "brain" && polled.relistAt !== undefined) {
        due.push({ ...next, pollAt: polled.relistAt });
      }
      polling.delete(next.connectionId);
      held.set(connector, (held.get(connector) ?? 1) - 1);
    };
    polling.set(next.connectionId, run());
  };

  /**
   * The source to poll next: of those that may start, the first of the
   * connector that holds the fewest places.
   */
  const nextOf = (): DueSource | undefined => {
    // The reads under way may still take their worth of it.
    const mayRead =
      room >= eventsPerRead &&
      budget.left >= requestsPerRead * (polling.size + 1);
    let next: DueSource | undefined;
    let fewest = connectorPollsAtOnce;
    for (const source of due) {
      const holds = held.get(connectorOfType(source.type)) ?? 0;
      if (
        holds < fewest &&
        !polling.has(source.connectionId) &&
        (source.unprimed ? primes > 0 : mayRead)
      ) {
        next = source;
        fewest = holds;
      }
    }
    return next;
  };

  for (;;) {
    const goesOn =
      polling.size < pollsAtOnce &&
      budget.left >= requestsPerPrime &&
      Date.now() < until;
    const next = goesOn ? nextOf() : undefined;
    if (next !== undefined) {
      due.splice(due.indexOf(next), 1);
      start(next);
    } else if (polling.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- each poll that ends may let the next start
      await Promise.race(polling.values());
    } else {
      break;
    }
  }
  if (due.length > 0) {
    log.info("events.sources_left", {
      consumer,
      count: due.length,
      room,
      requests: budget.left,
      timeMs: Math.max(until - Date.now(), 0),
    });
  }
  return {
    all: due.length === 0,
    limited: [...limited],
    listings: Object.fromEntries(listings),
  };
};

/** `ConnectApi.syncEventSources`. */
export const syncEventSources = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { listeners, classesOn } = connectErrors.parse(
    "connect.invalid",
    syncEventSourcesSchema,
    request
  );
  const unstopped = await reconcile(
    env,
    "workflows",
    await listenedFor(env, listeners)
  );
  await dropDisconnected(env, "workflows");
  await dropExpiredPutOff(env, Date.now());
  const budget = requestBudget(requestsPerSync);
  await pollDue(
    env,
    "workflows",
    budget,
    Date.now() + syncTimeMs,
    classesOn,
    unstopped
  );
};

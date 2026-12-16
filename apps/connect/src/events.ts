import type { AuditEntry } from "@grasp-os/shared/audit";
import {
  brainDeltaRequestSchema,
  brainDroppedMax,
  brainSourcesSchema,
  connectErrors,
  connectorEventDayMs,
  connectorEventsAckSchema,
  connectorEventsTakeMax,
  syncEventSourcesSchema,
  toolClassOf,
} from "@grasp-os/shared/connect";
import type {
  BrainDeltaResult,
  BrainPlace,
  BrainSources,
  BrainSourcesHeld,
  BrainSyncState,
  CompanyToolClass,
  ConnectionEvent,
  EventListener,
  OutboxedConnectorEvent,
  OwnEventType,
} from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { SourceEventDetail } from "@grasp-os/shared/notifications";
import { syncPlaceSchema } from "@grasp-os/shared/sync";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import {
  oneRow,
  provenanceGroups,
  recordEventIf,
  recordEventsIf,
  recordEventWith,
} from "./audit.ts";
import type { GuardedChange } from "./audit.ts";
import {
  brainListedOf,
  brainListedSourcesOf,
  listBrainPlaces,
} from "./brain-listings.ts";
import { brainMayRead, effectivePick } from "./brain-places.ts";
import type { BrainAt } from "./brain-places.ts";
import type { Connection } from "./connections.ts";
import {
  connections,
  connectionTokens,
  connectorEvents,
  eventSources,
  syncPicks,
} from "./db/schema.ts";
import type { SourceConsumer } from "./db/schema.ts";
import {
  declaredEventOf,
  declaredSyncOf,
  declaredSyncTypes,
  declaredTypesOf,
  pollDeclared,
  pollTimeoutMs,
  reportsDeclared,
} from "./declared-events.ts";
import type { DeclaredEvent } from "./declared-events.ts";
import {
  abandonFailedListing,
  commitTakenPage,
  countRelistFailure,
  discardPage,
  eraseIndexOf,
  pageOfEvent,
  pagePartsMax,
  readSyncPage,
  relistReadAt,
  syncPositionOf,
} from "./declared-syncs.ts";
import type { NotStaged, SyncRead } from "./declared-syncs.ts";
import { declaredTypeSeparator } from "./declared-types.ts";
import { connectionOwnerErased, ownerErased } from "./erased-people.ts";
import {
  SourceError,
  backoffMs,
  maxWaitMs,
  readMaxItems,
  requestBudget,
} from "./event-kinds.ts";
import type {
  EventKind,
  PollAnswer,
  PollContext,
  PollRequest,
  ProviderAccess,
  RequestBudget,
  EventSource,
  ReadEvent,
} from "./event-kinds.ts";
import { googleEventKinds } from "./google-events.ts";
import { microsoftEventKinds } from "./graph-events.ts";
import { readerPauses } from "./pause.ts";
import type { CommitOutcome, ReadPosition } from "./sync-index.ts";
import { accessTokenFor, markIfGrantLacks, pausedWait } from "./tokens.ts";

// Events connections report, which start independent workflows (core's
// workflows/connector-events.ts). Connect can't reach core, so core drives
// it, as it drains connect's audit outbox: every minute its clock sends
// the listeners, every connector trigger holding a permission that lets
// it hear its event (`syncEventSources`); connect listens exactly there,
// reads what changed at the sources that are due, and keeps the events it
// read in its outbox; core then takes them, delivers them, and settles
// them. Which events a connection reports, core reads as a trigger is
// created (`connectionEvents`).
//
// Where connect listens is only ever what a listener's permission
// covers: the mailbox or drive the permission names, or the account's own
// for a permission on the whole connection; and on a personal connection
// only for its owner's (a listener of no owner, a workflow's binding on a
// shared connection, listens on a shared one alone). Each listener names
// the read action its permission allows (`EventListener.action`), and
// connect listens only
// where that is the type's own read action, as connect knows it
// (`mayListen`); core checks every event again as it delivers it, by the
// rule calls are authorized by.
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
// (declared-events.ts), each polled in a fresh isolate of the connector,
// held to the event's read action as a call of it is, and its answer
// checked as outside input. And its declared syncs, polled where a
// listener names one, by the same rule and only where a workflow may read
// the sync (`mayReadSync`), a page a poll, staged in the
// source's index and kept as `records.changed` (declared-syncs.ts): a
// sync's source keeps no cursor here, is never primed, and reads its next
// page only once core took the one before, the deletions a finished
// listing found going to core the same way, a page of them a poll, before
// it reads on; one that ends takes its index and its waiting pages with it
// (`stopSource`). It is read, as any source,
// only while the outbox has room for a read (`eventsPerRead`), never less
// than the most parts a page is written as (declared-syncs.ts
// `pagePartsMax`), each an event like any other.
//
// The Brain reads a release's syncs of Brain items the same way, through
// sources of its own (`consumer`: `brain`), never a workflow's listener:
// core names the connections it reads into the Brain and the syncs it
// takes (`syncBrainSources`), and connect starts a source of each of those
// syncs on them where the Brain's rule lets it (brain-places.ts
// `brainMayRead`, `brainSourcesOf`; a sync of places a personal
// connection's account lists, at each place connect's own listing of it
// found: brain-listings.ts), its pages going to
// the Brain's own lane of the outbox (`laneOf`), which core takes and
// settles apart (`takeBrainPages`, `ackBrainPages`). What could go wrong,
// and what stops it:
//
// - Someone but core naming a connection for the Brain: these are RPC
//   methods of connect's entrypoint, which only core reaches, through
//   its service binding. Core names every connection in each range it
//   sends. A revoked one stops in its range. Only a complete walk polls,
//   excluding failed stops from every range, even if their lease failed.
// - A sync core can't apply read for it: core names the syncs it takes
//   each time too, and connect reads no other. One it stops naming is
//   wanted nowhere, so that call's reconcile stops its sources, their
//   waiting pages with them, before it returns (`stopSource`): none is
//   taken after it. A stop that fails (its index unreachable) leaves the
//   source for the next call, as an unpick's did, unpolled meanwhile.
// - The Brain reading where it may no longer, as an admin unpicks a place
//   or a release changes a sync: the one rule of where it reads
//   (`brainMayRead`) is read in the statement of every step of its
//   sources (starting one, its poll, keeping what a read found, core's
//   take, its content reads), so each stops at once, before the next call
//   stops the source.
// - A workflow starting, stopping or reading a Brain source, or the
//   reverse: each consumer reconciles only its own sources, and a
//   workflow's listener never starts one of a sync of Brain items
//   (`mayReadSync`). An event's lane is its source's consumer, fixed when
//   the source starts: each take hands out, and each ack settles, only its
//   own lane's events, ignoring the other's IDs; and only a source of the
//   Brain's has its items' content read (declared-syncs.ts
//   `readSyncContent`).
// - One consumer's index handed to the other, as a release makes a sync
//   one of Brain items, or no longer one: a source starts only where no
//   source of either consumer is (the key leaves the consumer out), and
//   the consumer that no longer wants it stops its own, erasing its index
//   before its row goes (`stopSource`). The other's then lists from the
//   start.
// - A page counted as the Brain's before it has it: a page commits only
//   once core acked its last event, as a workflow's (`commitTakenPages`);
//   a page taken and never acked is taken again, and read again if its
//   index replaced it; an ack of a source stopped since commits nothing.
// - Content read for what the Brain doesn't hold: only the records of a
//   source of the Brain's that its committed pages told core, or that
//   the one page its lane holds for core names, bound to that page in
//   the index's transaction, so not once it is discarded, given up,
//   replaced or its source stopped (declared-syncs.ts `readSyncContent`).
// - The Brain starving the workflows, or the reverse: each has its own
//   call with its own budget, time and places, and room in the outbox is
//   counted by lane (`outboxHeld`).
// - A person erased whose Brain sources live on: their erasure erases the
//   index of every source of their connections, the Brain's too, before
//   their sources go (person-erasure.ts), and no source of theirs starts
//   once it began.
//
// Reads use the connection's token, which never leaves connect. A read
// stops once it has `readMaxItems` items (at most a page more); more waits
// for the next read (`hasMore`), which is due at once, so the next sync
// reads it: a sync polls each source that is due once, priming one that
// has no position yet (a poll from now), reading it from the next sync on.
// A read that fails, or whose result can't be kept,
// waits longer after each failure, up to an hour, or as long as the
// provider asks; a source that failed `failedLimit` times in a row is
// recorded in the audit log, and, when it was refused access (401, 403,
// 404), read only daily from then on. One whose service no connection
// fixes (`SourceError.noConnectionFixes`) is recorded as failed, never as
// refused, and waits an hour at least between tries, also while it is
// being primed. A sync's source is held otherwise (`failSyncRead`): one
// that failed `syncFailedLimit` times in a row is recorded in the audit
// log once, and read only daily from then on, until a page of its
// changes is kept or someone signs in to its connection again; a vendor's
// rate limit
// counts no failure; and one whose polls find
// nothing new waits longer after each, up to 15 minutes, a minute again
// after a page with changes (`quietWaitMs`). A source is read only while the
// outbox has room for all a read can find, so it never holds more than
// `outboxMax` events whose triggers haven't started: the sources' cursors
// keep their place meanwhile, and nothing is lost. Events core put off
// after starting their triggers (`triggered_at`, their routing to waiting
// runs waiting for its share) don't count: core drops each a day after
// it was read at most, so they are bounded by what core takes a minute,
// `connectorEventsTakeMax`, over that day (144,000), and one connection
// whose events many runs wait for never stops reading for every source. Events of a connection disconnected before core
// took them are never delivered, and are dropped. One sync sends at most
// `requestsPerSync` requests to providers, of every source together, and
// starts polls only for `syncTimeMs`, in the order they fell due, with
// places of their own for sources to prime and sources to read: once too
// few requests or no time is left, it stops, and the sources still due
// are polled by the next, before every source of their kind this one
// polled (`pollDue`). A connector's declared events share one poll's time
// of each sync: once its polls have taken that, its other sources wait
// for the next (`connectorShareMs`).

/**
 * Every event type connect reports itself, by type: exactly the release's
 * own types (`ownEventTypes`) but any a connector declares, each of which
 * the web words in the page's language.
 */
const kinds: Readonly<Record<string, EventKind>> = {
  ...microsoftEventKinds,
  ...googleEventKinds,
} satisfies Readonly<
  Record<Exclude<OwnEventType, `${string}/${string}`>, EventKind>
>;

/** That a source's type is a declared sync's, as SQL. */
const isSyncSql = (): SQL =>
  sql`${eventSources.type} IN (SELECT value FROM json_each(${JSON.stringify(declaredSyncTypes())}))`;

/** The source an outboxed event was read from, as SQL: its key's first item. */
const sourceOfEventSql = sql<string>`json_extract(${connectorEvents.key}, '$[0]')`;

/**
 * That an outboxed event is `consumer`'s, as SQL: read by a source of the
 * Brain's, or, for the workflows, by any other, or by a source that ended
 * since (one of connect's own types leaves its events behind; a sync's,
 * the Brain's every one, go with it: `stopSource`). A source's consumer
 * is fixed when it starts, so an event is never in both lanes, nor moves.
 */
const laneOf = (consumer: SourceConsumer): SQL => {
  const brain = sql`EXISTS (SELECT 1 FROM ${eventSources}
    WHERE ${eventSources.id} = ${sourceOfEventSql}
      AND ${eventSources.consumer} = 'brain')`;
  return consumer === "brain" ? brain : sql`NOT ${brain}`;
};

/**
 * A source that has no position yet and is primed before it is read, as
 * SQL: one of connect's own types that reads on from a position
 * (`EventKind.primed`), or any declared event's (its type has the
 * separator), which a poll from no cursor answers from now; never a
 * sync's, which keeps no cursor here (declared-syncs.ts).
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

/** The type `type` names, if it is one of connect's own. */
const kindOf = (type: string): EventKind | undefined =>
  Object.hasOwn(kinds, type) ? kinds[type] : undefined;

/**
 * Whether a source of `type` may have a sync index (sync-index.ts): any
 * of a declared type (its type has the separator), sync or event, of this
 * release or not; never one of connect's own types, which no release
 * declares. Never this release's manifest: a sync a release no longer
 * declares, or declares again as an event, still has the index its
 * sources wrote, until each is erased.
 *
 * So a declared event's source counts too. Stopping one erases an index
 * it never had (creating an object that holds only its counters and
 * the source, erased), and drops its waiting events, counted in the audit
 * event's `dropped`, which before stayed for core to deliver: a source
 * stops only once no trigger may listen there any more (its trigger gone
 * or moved, its connection disconnected, its owner erased).
 */
export const mayHoldIndex = (type: string): boolean =>
  type.includes(declaredTypeSeparator);

/** Most pages one read goes through. */
const readMaxPages = 5;
/** How often a source is read, at most. */
export const pollIntervalMs = 60_000;
/**
 * How long a sync goes on starting polls, from when it begins polling
 * (after it has reconciled where it listens and dropped what core will
 * never get; the Brain's, from before it reads its listings of places,
 * which take a connector's share of it at most: brain-listings.ts): it
 * starts none after. A poll begun just before overruns
 * it: a declared event's by reading, and maybe refreshing, the
 * connection's credential and then its own `pollTimeoutMs`
 * (declared-events.ts); one of connect's own types' by its token and each
 * of its requests' `requestTimeoutMs` (event-kinds.ts).
 */
export const syncTimeMs = 45_000;
/**
 * How long the polls of one connector's declared events may take in a
 * sync before its other sources wait for the next: one poll's time
 * (declared-events.ts `pollTimeoutMs`). A connector whose poll hangs, or
 * whose vendor answers each poll just inside its time, takes no more of
 * the sync than that, and the sources due after its own are polled in
 * the same sync; the poll begun just before its share ends can take as
 * long again. Connect's own types have none: a read of a few pages of one
 * mailbox may take longer, and every mailbox would wait for it.
 */
const connectorShareMs = pollTimeoutMs;
/** How long a read holds its source, so no other reads it at once. */
const readLeaseMs = 2 * 60_000;
/** How long a source of a connection that isn't active waits. */
export const inactiveWaitMs = 15 * 60_000;
/** Most sources one sync reads. */
const readsPerSync = 25;
/**
 * Requests one sync sends out, at most, priming and reading together,
 * whichever the provider, each access token too (it may be refreshed):
 * well inside a Worker invocation's 1,000 subrequests, with room for the
 * rest of the sync. A hard bound: a read that would pass it stops there
 * and keeps its cursor (`RequestBudget.spend`).
 */
export const requestsPerSync = 400;
/**
 * Requests a read takes, as a rule: its token, a few pages, and a batch
 * request per 50 of Gmail's messages. A source is read only while this
 * much of the sync's budget is left, so a read is rarely cut off; one
 * that is keeps its cursor, and the sources left are read by the next
 * sync, from where they are.
 */
const requestsPerRead = 20;
/** Events the outbox holds, whose triggers haven't started, before sources stop being read. */
export const outboxMax = 10_000;
/**
 * Failures in a row after which the audit log says a source is failing:
 * one refused access is read only daily from then on, any other goes on
 * being tried hourly.
 */
export const failedLimit = 10;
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

/**
 * That `source`'s cursor is still the one it was read with, as SQL: every
 * write of a cursor is conditional on it, so a sync never clears or
 * replaces a position another one saved since.
 */
const sameCursor = (source: EventSource) =>
  and(
    eq(eventSources.id, source.id),
    source.cursor === null
      ? isNull(eventSources.cursor)
      : eq(eventSources.cursor, source.cursor)
  );

/** A read's hold on `source` by default, as SQL: its cursor as read. */
const heldBy = (source: EventSource): SQL => sameCursor(source) ?? sql`0`;

/** A source's key: its connection, type and resource. */
const keyOf = (connectionId: string, type: string, resource: string): string =>
  JSON.stringify([connectionId, type, resource]);

/** Goes through a provider's pages, as `PollContext.pages` says. */
const pagesWith =
  (access: ProviderAccess): PollContext["pages"] =>
  async (page, start) => {
    const items: Awaited<ReturnType<typeof page>>["items"] = [];
    let url = start;
    for (let read = 0; read < readMaxPages; read += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each page names the next
      const { items: found, next, end } = await page(access, url);
      items.push(...found);
      if (end !== undefined) {
        return { items, cursor: end, hasMore: false };
      }
      if (next === undefined) {
        throw new SourceError("The provider handed back no link to go on");
      }
      url = next;
      if (items.length >= readMaxItems) {
        break;
      }
    }
    return { items, cursor: url, hasMore: true };
  };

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
 * The poll of `source` from where it stands: its cursor, or none
 * (`PollRequest.cursor`).
 */
const pollRequestOf = (source: EventSource): PollRequest => ({
  cursor: source.cursor,
  resource: source.resource,
  startedAt: source.createdAt,
  caughtUpAt: source.readAt,
});

/** How connect listens for an event type, and polls its sources. */
type ListenedEvent = ListenedAs & {
  /** Polls `source`, counted against the sync's `budget`. */
  poll: (
    env: Env,
    source: EventSource,
    connection: Connection,
    budget: RequestBudget
  ) => Promise<PollAnswer>;
  sync: undefined;
};

/** How connect listens for a declared sync, whose sources' pages it reads (declared-syncs.ts). */
type ListenedSync = ListenedAs & { sync: DeclaredEvent };

/** How connect listens for an event type or a sync. */
type Listened = ListenedEvent | ListenedSync;

/** What an event type and a sync share, as connect listens for them. */
interface ListenedAs {
  /** The read action whose data its events carry. */
  action: string;
  /** What it says happened, in English. */
  description: string;
  /** Whether a source of it is a part of the connection: never, either way, or always. */
  resource: ConnectionEvent["resource"];
  /** Whether its sources are primed before they're read (`EventKind.primed`). */
  primed: boolean;
  /**
   * The connector whose code polls it, whose polls share one poll's time
   * of a sync (`connectorShareMs`): a declared event's; none of connect's
   * own types.
   */
  connector: string | undefined;
  /** Whether `connection` reports it. */
  reports: (connection: Connection) => boolean;
  /** Whether a permission's `resource` (a part of the connection) is one of its sources. */
  isSource: (resource: string) => boolean;
  /**
   * Its read action's class, and whether it only reads, by which a poll
   * the vendor refuses is weighed as a refused call of the action is
   * (`markIfRefusedForRights`): a declared event's or sync's; none of
   * connect's own types.
   */
  readAs?: { toolClass: CompanyToolClass; readOnly: boolean };
}

/**
 * How connect listens for a declared event or sync, `declared`: by its
 * read action, its sources a part of the connection exactly where the
 * action takes one, on a native connection to its own connector.
 */
const listenedAsDeclared = (declared: DeclaredEvent): ListenedAs => ({
  action: declared.declared.action,
  description: declared.declared.description,
  resource: declared.action.resource === null ? "none" : "required",
  // A sync's source is never primed: its listing starts from none.
  primed: declared.declared.sync !== true,
  connector: declared.connector.manifest.name,
  reports: (connection) => reportsDeclared(declared, connection),
  isSource: () => true,
  readAs: {
    toolClass: toolClassOf(declared.action),
    readOnly: declared.action.readOnly,
  },
});

/**
 * How connect listens for `type`, if it does: one of its own, a declared
 * event, or a declared sync.
 */
const listenedOf = (type: string): Listened | undefined => {
  const kind = kindOf(type);
  if (kind !== undefined) {
    return {
      action: kind.action,
      description: kind.description,
      resource: kind.wholeConnection ? "optional" : "required",
      primed: kind.primed,
      connector: undefined,
      reports: (connection) =>
        connection.serverKind === "native" &&
        connection.provider === kind.provider &&
        connection.server === kind.server,
      isSource: kind.isResource,
      sync: undefined,
      poll: async (env, source, connection, budget) => {
        // The token may be refreshed: a request of its own.
        budget.spend();
        const access = {
          token: await accessTokenFor(env, connection.id),
          budget,
          pauses: readerPauses(env.DB, connection.id),
        };
        return await kind.poll(pollRequestOf(source), {
          connection,
          access,
          pages: pagesWith(access),
        });
      },
    };
  }
  const event = declaredEventOf(type);
  if (event !== undefined) {
    return {
      ...listenedAsDeclared(event),
      sync: undefined,
      poll: async (env, source, connection, budget) =>
        await pollDeclared(
          env,
          event,
          pollRequestOf(source),
          connection,
          budget
        ),
    };
  }
  const sync = declaredSyncOf(type);
  return sync === undefined ? undefined : { ...listenedAsDeclared(sync), sync };
};

/** The places picked on connections, each as `pickKey` names it. */
type Picked = ReadonlySet<string>;

/** A pick of `place` on `connectionId` for its sync `feed`, as `Picked` holds it. */
const pickKey = (connectionId: string, feed: string, place: string): string =>
  JSON.stringify([connectionId, feed, place]);

/**
 * Whether a workflow's listener may have connect read declared sync
 * `sync` on `connection`. Never a sync of the Brain's items: their titles
 * and readers are the Brain's to apply, by its reader rules, and a run
 * would get them without that filter (the Brain listens through a
 * listener of its own). Never one whose read action reaches others (a
 * read receipt, attendees told): a source reads every minute, unattended.
 * A sync that declares places is held to its connection's scope at
 * `place` (the listener's part of the connection): one that lists places
 * of the account itself only on a personal connection, one whose places
 * an admin picks only on a shared one where an admin picked `place` for
 * it (`picked`), any other on either. A place of either kind is a place
 * (`syncPlaceSchema`): one path segment, never `own`.
 */
const mayReadSync = (
  sync: DeclaredEvent,
  connection: Connection,
  place: string | null,
  picked: Picked
): boolean => {
  if (
    sync.declared.record === "brainItem" ||
    toolClassOf(sync.action) === "reach-others"
  ) {
    return false;
  }
  const places = sync.declared.places?.kind;
  if (places === undefined) {
    return true;
  }
  if (place === null || !syncPlaceSchema.safeParse(place).success) {
    return false;
  }
  switch (places) {
    case "listed": {
      return connection.scope === "personal";
    }
    case "picked": {
      return (
        connection.scope === "shared" &&
        picked.has(pickKey(connection.id, sync.name, place))
      );
    }
    default: {
      return places satisfies never;
    }
  }
};

/**
 * Whether `listened`'s sources may be `resource` of `connection` (null:
 * all of it), one that reports the type: exactly as the type has its
 * sources (the whole connection, a part, or either), a part only of the
 * kind the type reads, and a sync only as `mayReadSync` lets it, by the
 * places `picked`.
 */
const fitsSource = (
  listened: Listened,
  connection: Connection,
  resource: string | null,
  picked: Picked
): boolean =>
  listened.reports(connection) &&
  (resource === null
    ? listened.resource !== "required"
    : listened.resource !== "none" && listened.isSource(resource)) &&
  (listened.sync === undefined ||
    mayReadSync(listened.sync, connection, resource, picked));

/**
 * Whether `listener` may have connect listen on `connection` for its
 * type: one not disconnected, shared or its own; where the listener's
 * permission allows the type's own read action; and on a part of the
 * connection its sources may be (`fitsSource`).
 */
const mayListen = (
  listener: EventListener,
  listened: Listened,
  connection: Connection | undefined,
  picked: Picked
): connection is Connection =>
  connection !== undefined &&
  connection.status !== "disconnected" &&
  (connection.scope === "shared" ||
    connection.ownerUserId === listener.owner) &&
  listener.action === listened.action &&
  fitsSource(listened, connection, listener.resource, picked);

/**
 * `column IN (...ids)`, the IDs bound as one JSON parameter however many
 * there are: D1 binds at most 100 to a statement.
 */
const among = (column: SQLiteColumn, ids: readonly string[]): SQL =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/**
 * The connections `ids` name, but for one whose owner's erasure began:
 * connect listens on none of theirs, for a workflow or for the Brain, from
 * the moment it begins, not only once their connection is disconnected.
 */
const connectionsOf = async (
  db: D1Database,
  ids: readonly string[]
): Promise<Map<string, Connection>> => {
  const rows = await drizzle(db)
    .select()
    .from(connections)
    .where(and(among(connections.id, ids), not(connectionOwnerErased())));
  return new Map(rows.map((row) => [row.id, row]));
};

/** The pick a source of a sync of picked places starts at. */
interface SourcePick {
  connectionId: string;
  feed: string;
  place: string;
}

/** The places picked on `connectionIds` (`sync_picks`), for any sync. */
const picksOf = async (
  db: D1Database,
  connectionIds: readonly string[]
): Promise<SourcePick[]> =>
  await drizzle(db)
    .select({
      connectionId: syncPicks.connectionId,
      feed: syncPicks.feed,
      place: syncPicks.place,
    })
    .from(syncPicks)
    .where(among(syncPicks.connectionId, connectionIds));

/**
 * That `pick` is still picked, as SQL, for a source starting at it: true
 * for a source with no pick to hold to.
 */
const stillPickedSql = (pick: SourcePick | undefined): SQL =>
  pick === undefined
    ? sql`1`
    : sql`EXISTS (SELECT 1 FROM ${syncPicks}
        WHERE ${syncPicks.connectionId} = ${pick.connectionId}
          AND ${syncPicks.feed} = ${pick.feed}
          AND ${syncPicks.place} = ${pick.place})`;

/**
 * The events connection `connectionId` reports (`ConnectApi.connectionEvents`):
 * connect's own types for its provider and the events its release
 * connector declares, for a native connection; none for any other, or an
 * ID connect doesn't know.
 */
export const connectionEvents = async (
  env: Env,
  connectionId: unknown
): Promise<ConnectionEvent[]> => {
  const id = connectionIdSchema.safeParse(connectionId);
  if (!id.success) {
    return [];
  }
  const found = await connectionsOf(env.DB, [id.data]);
  const connection = found.get(id.data);
  if (connection === undefined) {
    return [];
  }
  return [...Object.keys(kinds), ...declaredTypesOf(connection.server)].flatMap(
    (type) => {
      const listened = listenedOf(type);
      return listened?.reports(connection) === true
        ? [
            {
              type,
              description: listened.description,
              action: listened.action,
              resource: listened.resource,
            },
          ]
        : [];
    }
  );
};

/** The places `picks` picked, each as `pickKey` names it. */
const pickedOf = (picks: readonly SourcePick[]): Picked =>
  new Set(
    picks.map(({ connectionId, feed, place }) =>
      pickKey(connectionId, feed, place)
    )
  );

/**
 * Whether connect would listen for `type` on `part` of connection
 * `connectionId` (null: all of it), as a listener there that it allows
 * otherwise (`ConnectApi.listensOn`): a connection not disconnected,
 * whose type's sources may be that part (`fitsSource`, as `mayListen`
 * asks, a sync's places picked now included). False for anything connect
 * doesn't know.
 */
export const listensOn = async (
  env: Env,
  connectionId: unknown,
  type: unknown,
  part: unknown
): Promise<boolean> => {
  const id = connectionIdSchema.safeParse(connectionId);
  if (
    !id.success ||
    typeof type !== "string" ||
    (part !== null && typeof part !== "string")
  ) {
    return false;
  }
  const listened = listenedOf(type);
  const found = await connectionsOf(env.DB, [id.data]);
  const connection = found.get(id.data);
  return (
    listened !== undefined &&
    connection !== undefined &&
    connection.status !== "disconnected" &&
    fitsSource(
      listened,
      connection,
      part,
      pickedOf(await picksOf(env.DB, [id.data]))
    )
  );
};

type SourceKey = Pick<EventSource, "connectionId" | "type" | "resource">;

/**
 * Whose source an audit event is of, as core reads it
 * (`SourceEventDetail.consumer`): named only for the Brain's, so an event
 * without it is a workflows' source's, as every one recorded before.
 * Core tells no trigger's owner of a source of the Brain's.
 */
const consumerOf = (consumer: SourceConsumer): { consumer?: "brain" } =>
  consumer === "brain" ? { consumer } : {};

/**
 * What the audit log says of a source: its connection, type and resource,
 * and whose it is (`consumerOf`).
 */
const sourceEntry = (
  action:
    | "connection.events.started"
    | "connection.events.stopped"
    | "connection.events.refused"
    | "connection.events.failed"
    | "connection.events.primed_late"
    | "connection.events.truncated"
    | "connection.events.dropped",
  {
    connectionId,
    type,
    resource,
    consumer,
  }: SourceKey & Pick<EventSource, "consumer">,
  detail: Record<string, number | string | boolean> = {}
): AuditEntry => ({
  actor: { type: "system" },
  action,
  target: { type: "connection", id: connectionId },
  // As core reads it (`SourceEventDetail`), with the record's own members.
  detail: {
    ...({
      type,
      ...(resource === "" ? {} : { resource }),
      ...consumerOf(consumer),
    } satisfies SourceEventDetail),
    ...detail,
  },
});

/**
 * Stops `source`, which no listener wants any more: its connection
 * disconnected or gone, or no trigger listening at its place. A source
 * that may have a sync index (`mayHoldIndex`) ends with it, its waiting
 * pages with it, in this order, each step safe to die after:
 *
 * 1. Takes the source's lease from any read of it in flight (as
 *    `takeSource` does, a value that read's lease isn't): what that read
 *    would keep, count or schedule is written only while its lease holds,
 *    in the statement that writes it (`keepRead`, `failRead`), so it
 *    writes nothing from here on, and no read starts on it for a lease.
 * 2. Erases its index for it (declared-syncs.ts `eraseIndexOf`), which
 *    refuses every write of it from then on, in the write's transaction.
 * 3. Removes it, its events waiting in the outbox (their count is the
 *    audit event's `dropped`) and its row, in one batch with its
 *    `connection.events.stopped`, only while the row is there.
 *
 * Its row lists the index to erase until the end: dying before 3 leaves
 * it, for the next sync to stop again, the erase changing nothing the
 * second time, and an erase that fails leaves everything as it was, the
 * lease aside, and throws. Never the other way round: a row gone before
 * its erase would leave an index nothing lists. Events core took before
 * the batch are core's: their ack commits nothing (`syncSourcesOf` finds
 * no row; an index refuses a page it erased).
 */
const stopSource = async (
  env: Env,
  source: SourceKey & Pick<EventSource, "id" | "consumer">
): Promise<void> => {
  const db = drizzle(env.DB);
  const own = eq(eventSources.id, source.id);
  const indexed = mayHoldIndex(source.type);
  if (indexed) {
    const until = sql`max(${eventSources.pollAt} + 1, ${Date.now() + readLeaseMs})`;
    await db
      .update(eventSources)
      .set({ pollAt: until, leasedUntil: until })
      .where(own);
    await eraseIndexOf(env, source);
  }
  const waiting = sql`${sourceOfEventSql} = ${source.id}`;
  await recordEventIf(
    env,
    sourceEntry("connection.events.stopped", source),
    {
      from: eventSources,
      where: own,
      ...(indexed
        ? {
            counted: {
              dropped: sql`SELECT count(*) FROM ${connectorEvents} WHERE ${waiting}`,
            },
          }
        : {}),
    },
    [
      ...(indexed ? [db.delete(connectorEvents).where(waiting)] : []),
      db.delete(eventSources).where(own),
    ]
  );
};

/** A source a consumer wants, by its key, with the pick it starts at, if any. */
type Wanted = Map<string, SourceKey & { pick?: SourcePick }>;

/**
 * Where the workflows' `listeners` may have connect listen
 * (`mayListen`), each place once.
 */
const listenedFor = async (
  env: Env,
  listeners: readonly EventListener[]
): Promise<Wanted> => {
  const ids = [...new Set(listeners.map(({ connection }) => connection))];
  const found = await connectionsOf(env.DB, ids);
  const picks = await picksOf(env.DB, ids);
  const picked = pickedOf(picks);
  const wanted: Wanted = new Map();
  for (const listener of listeners) {
    const listened = listenedOf(listener.type);
    const connection = found.get(listener.connection);
    if (
      listened !== undefined &&
      mayListen(listener, listened, connection, picked)
    ) {
      const resource = listener.resource ?? "";
      wanted.set(keyOf(connection.id, listener.type, resource), {
        connectionId: connection.id,
        type: listener.type,
        resource,
        ...(listened.sync?.declared.places?.kind === "picked"
          ? {
              pick: {
                connectionId: connection.id,
                feed: listened.sync.name,
                place: resource,
              },
            }
          : {}),
      });
    }
  }
  return wanted;
};

/**
 * The places `sync` could be read at on `connection`, before the Brain's
 * rule says where it may (`brainMayRead`): the whole connection (`''`)
 * and each place an admin picked for it there, a place being one
 * (`syncPlaceSchema`). None of a sync that isn't
 * of Brain items.
 */
const brainCandidatesOf = (
  sync: DeclaredEvent,
  connection: Connection,
  picks: readonly SourcePick[]
): string[] =>
  sync.declared.record === "brainItem"
    ? [
        "",
        ...picks.flatMap(({ connectionId, feed, place }) =>
          connectionId === connection.id &&
          feed === sync.name &&
          syncPlaceSchema.safeParse(place).success
            ? [place]
            : []
        ),
      ]
    : [];

/**
 * Where the Brain reads, of the connections and syncs core names for it:
 * each release sync of Brain items core takes, at each place of it
 * (`brainCandidatesOf`; for a sync of listed places, brain-listings.ts
 * `brainListedSourcesOf`) the Brain's rule allows (`brainMayRead`, read
 * in one statement), on each of them connect has that isn't
 * disconnected. A sync of picked places starts only where it is still
 * picked, as a workflow's does.
 */
const brainSourcesOf = async (
  env: Env,
  { connections: ids, syncs }: BrainSources
): Promise<Wanted> => {
  const named = [...new Set(ids)];
  const found = await connectionsOf(env.DB, named);
  const picks = await picksOf(env.DB, named);
  // Of the release's, only those core takes: one it no longer names is
  // wanted nowhere, so reconcile stops its sources as it would a sync the
  // release no longer declares as the Brain's.
  const taken = new Set(syncs);
  const candidates = [...found.values()].flatMap((connection) =>
    connection.status === "disconnected"
      ? []
      : declaredSyncTypes().flatMap((type) => {
          const sync = taken.has(type) ? declaredSyncOf(type) : undefined;
          return sync === undefined
            ? []
            : brainCandidatesOf(sync, connection, picks).map((resource) => ({
                connectionId: connection.id,
                type,
                resource,
                sync,
              }));
        })
  );
  // Aliased, and its columns named by it: the rule's own subquery reads a
  // `json_each` too (brain-places.ts `brainMayRead`).
  const candidate = sql`json_each(${JSON.stringify(
    candidates.map(({ connectionId, type, resource }) => [
      connectionId,
      type,
      resource,
    ])
  )}) AS brain_candidate`;
  const wanted: Wanted = new Map();
  // A sync of listed places, at each place of connect's last whole
  // listing (brain-listings.ts), by SQL alone.
  for (const source of await brainListedSourcesOf(env, {
    connections: ids,
    syncs,
  })) {
    wanted.set(
      keyOf(source.connectionId, source.type, source.resource),
      source
    );
  }
  if (candidates.length === 0) {
    return wanted;
  }
  const rows = await drizzle(env.DB).all<{ at: number }>(
    sql`SELECT brain_candidate.key AS at FROM ${candidate} WHERE ${brainMayRead(
      {
        connectionId: sql`json_extract(brain_candidate.value, '$[0]')`,
        type: sql`json_extract(brain_candidate.value, '$[1]')`,
        resource: sql`json_extract(brain_candidate.value, '$[2]')`,
      }
    )}`
  );
  const allowed = new Set(rows.map(({ at }) => at));
  for (const [
    at,
    { connectionId, type, resource, sync },
  ] of candidates.entries()) {
    if (!allowed.has(at)) {
      continue;
    }
    wanted.set(keyOf(connectionId, type, resource), {
      connectionId,
      type,
      resource,
      ...(sync.declared.places?.kind === "picked"
        ? { pick: { connectionId, feed: sync.name, place: resource } }
        : {}),
    });
  }
  return wanted;
};

/**
 * That `consumer` may read a source at `at` now, as SQL: for the Brain,
 * its rule (`brainMayRead`); a workflow's listener says its own.
 */
const consumerMayRead = (consumer: SourceConsumer, at: BrainAt): SQL =>
  consumer === "brain" ? brainMayRead(at) : sql`1`;

/** Where `source` is, as values, for `consumerMayRead`. */
const atOf = ({ connectionId, type, resource }: SourceKey): BrainAt => ({
  connectionId,
  type,
  resource,
});

/** Where the source of a row of `event_sources` is, as SQL. */
const sourceAtSql: BrainAt = {
  connectionId: eventSources.connectionId,
  type: eventSources.type,
  resource: eventSources.resource,
};

/** Source keys read at once during reconciliation, including revoked sources. */
const sourcesPerPage = 1000;

/**
 * Starts `consumer`'s sources where it wants them (`wanted`) and connect
 * doesn't read for it yet, and stops every other of its own in `scope`
 * (`stopSource`), each recorded in the audit log exactly when it happens;
 * never a source of the other consumer's. A source that can't be stopped
 * now (its index unreachable) stays, for the next sync, and the others go
 * on; its ID is returned, so this sync doesn't poll it.
 *
 * A source starts only where no source of either consumer is (the key
 * leaves the consumer out): the two never hold one place at once, nor its
 * index. A release that makes a sync one of Brain items, or no longer
 * one, has the consumer that wanted it stop its source, its index erased
 * with it, before the other starts its own, which lists from the start.
 *
 * A sync of picked places is wanted only at a place picked when the picks
 * are read, and starts only where it is still picked, read in the
 * statement that starts it. An admin's unpick after that read leaves a
 * running source until the next sync's reconcile, which reads the picks
 * afresh before it polls anything and stops it: what is read meanwhile
 * is at most this sync's one poll of it.
 */
const reconcile = async (
  env: Env,
  consumer: SourceConsumer,
  wanted: Wanted,
  scope?: SQL
): Promise<string[]> => {
  const db = drizzle(env.DB);
  const kept = new Set<string>();
  // Sources whose stop failed: none is polled in this sync, which may not
  // have moved its next read past the lease (`stopSource`'s first step).
  const unstopped: string[] = [];
  // A range can lose every connection at once, or one connection can
  // have many places. Walk the unique source keys, never an offset that
  // shifts as we stop sources, and leave the poll cursors in D1.
  const { id, connectionId, type, resource } = eventSources;
  let after: SQL | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- resume after the last source key
    const existing = await db
      .select({
        id,
        connectionId,
        type,
        resource,
        consumer: eventSources.consumer,
      })
      .from(eventSources)
      .where(and(eq(eventSources.consumer, consumer), scope, after))
      .orderBy(connectionId, type, resource)
      .limit(sourcesPerPage);
    const last = existing.at(-1);
    after =
      existing.length === sourcesPerPage && last !== undefined
        ? sql`(${connectionId}, ${type}, ${resource}) > (${last.connectionId}, ${last.type}, ${last.resource})`
        : undefined;
    for (const source of existing) {
      const key = keyOf(source.connectionId, source.type, source.resource);
      if (wanted.has(key)) {
        kept.add(key);
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- one change at a time, each audited
        await stopSource(env, source);
      } catch (error) {
        unstopped.push(source.id);
        log.error("events.source_stop_failed", {
          type: source.type,
          ...errorFields(error),
        });
      }
    }
  } while (after !== undefined);
  const now = new Date();
  for (const [key, source] of wanted) {
    if (kept.has(key)) {
      continue;
    }
    const same = and(
      eq(eventSources.connectionId, source.connectionId),
      eq(eventSources.type, source.type),
      eq(eventSources.resource, source.resource)
    );
    // oxlint-disable-next-line no-await-in-loop -- one change at a time, each audited
    await recordEventIf(
      env,
      sourceEntry("connection.events.started", {
        connectionId: source.connectionId,
        type: source.type,
        resource: source.resource,
        consumer,
      }),
      {
        from: connections,
        // Nowhere for a connection disconnected or whose owner's erasure
        // began, nor at a place unpicked since the picks were read, nor
        // for the Brain where its rule no longer allows.
        where:
          and(
            eq(connections.id, source.connectionId),
            ne(connections.status, "disconnected"),
            notExists(db.select().from(eventSources).where(same)),
            sql`NOT ${ownerErased(source.connectionId)}`,
            stillPickedSql(source.pick),
            consumerMayRead(consumer, atOf(source))
          ) ?? sql`0`,
      },
      // Under the same condition in its own statement: the event's
      // condition gates only the event, and a connection disconnected
      // since it was read, or whose owner's erasure began
      // (person-erasure.ts), starts listening nowhere, nor a sync of picked
      // places at a place no longer picked: each is read in the statement
      // that starts the source, never only before it.
      [
        db
          .insert(eventSources)
          .select(
            sql`SELECT ${crypto.randomUUID()}, ${source.connectionId},
              ${source.type}, ${source.resource}, NULL, ${now.getTime()}, 0,
              0, NULL, NULL, ${now.getTime()}, ${now.getTime()}, NULL, NULL,
              ${consumer}, NULL, NULL
              WHERE EXISTS (
                  SELECT 1 FROM ${connections}
                  WHERE ${connections.id} = ${source.connectionId}
                    AND ${connections.status} != 'disconnected'
                )
                AND NOT ${ownerErased(source.connectionId)}
                AND ${stillPickedSql(source.pick)}
                AND ${consumerMayRead(consumer, atOf(source))}
                AND NOT EXISTS (
                  SELECT 1 FROM ${eventSources}
                  WHERE ${eventSources.connectionId} = ${source.connectionId}
                    AND ${eventSources.type} = ${source.type}
                    AND ${eventSources.resource} = ${source.resource}
                )`
          )
          .onConflictDoNothing(),
      ]
    );
  }
  return unstopped;
};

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

/** Whether a read holds the source now (`takeSource`), rather than it waiting for its turn. */
const heldSql = (now: number): SQL =>
  sql`(${eventSources.leasedUntil} IS NOT NULL
    AND ${eventSources.leasedUntil} = ${eventSources.pollAt}
    AND ${eventSources.leasedUntil} > ${now})`;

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
 * its commit, so never lost (declared-syncs.ts). Such a page has no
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
 * on its changes (declared-syncs.ts `stillFailed`). So such a stretch is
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
 * read only while the source has no failures (declared-syncs.ts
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
 * every event of the one before (declared-syncs.ts), its own events,
 * written in the same batch, left aside. One core put off (`triggered_at`)
 * was taken: its page was committed as it was put off.
 */
const noOtherPage = (sourceId: string, keys: readonly string[]): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${connectorEvents}
    WHERE ${sourceOfEventSql} = ${sourceId}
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
 * it is set, each by that time (core's connector-source-notices.ts), never
 * once a poll: every record of a connector that matches nothing is left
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
 * index's (declared-syncs.ts): its events are its `records.changed`, its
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
  // out as it began keeps nothing of theirs after it (person-erasure.ts).
  // Only while the read still holds its source (its cursor, read before
  // the update that moves it, or a sync's lease): a read another sync
  // overtook keeps nothing, and the sync that holds it reads its events
  // again.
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
    ...consumerOf(source.consumer),
  };
  // A listing of the Brain's that saw nothing still tells core its end
  // (declared-syncs.ts): the gap is recorded as when it tells nothing.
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
 * connector-source-notices.ts reads it as `SourceEventDetail`): the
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
 * limit of another read on the connection set (egress.ts): the same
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
 * marked `rateLimited` (which core's connector-source-notices.ts reads).
 * The event and the told mark (`failing_told_at`) are written in one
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
 * quiet polls untouched, as they are its changes' (declared-syncs.ts
 * `syncPositionOf`), and the failure is counted against the relist alone
 * (declared-syncs.ts `countRelistFailure`). Only while the read holds its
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
 * connector-source-notices.ts), and the source is read only daily from
 * then on. It keeps when it was told (`failing_told_at`), so each daily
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
 * signs in to it again (oauth.ts): the statement, for the batch that
 * keeps the new sign-in, under its condition `signedIn`, whose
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
 * poll's read action (tokens.ts `markIfGrantLacks`): only where the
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
interface Refusals {
  classesOn: readonly CompanyToolClass[];
  stopped: Set<string>;
}

/** Whether `connection` is active, as this sync last found it. */
const activeNow = ({ id, status }: Connection, { stopped }: Refusals) =>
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
 * has `room` for it: how many events it kept, or `null` when it had no
 * room or the sync's budget ran out (the source is left as it was, due,
 * for a later sync).
 */
const readSource = async (
  env: Env,
  listened: ListenedEvent,
  source: EventSource,
  connection: Connection,
  room: number,
  budget: RequestBudget,
  refusals: Refusals
): Promise<number | null> => {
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
        .where(eq(eventSources.id, source.id));
      return null;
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
        .where(eq(eventSources.id, source.id));
      return null;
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
 * Gives a source back its place once a listing finished (`lost_at`),
 * unless it lost it again after `at`, when the listing's last page was
 * kept: a later loss lists again.
 */
const foundAgain = (at: number): { lostAt: SQL } => ({
  lostAt: sql`CASE WHEN ${eventSources.lostAt} <= ${at} THEN NULL ELSE ${eventSources.lostAt} END`,
});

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
 * daily relist may read (declared-syncs.ts `relistReadAt`), so the relist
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
 * limits, and no relist is read while that lasts (declared-syncs.ts
 * `syncPositionOf`), so the next read is of its changes, which counts
 * toward telling; a relist read only behind a pause would never reach
 * it. A failure that was its
 * connection's waits with it (`waitedForConnection`); any other fails
 * the read (`failSyncRead`).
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
): Promise<void> => {
  const { source } = polled;
  const { refusals, leased, began, readAt } = read;
  if (await waitedOutLimit(env, source, error, leased)) {
    return;
  }
  if (!(await waitedForConnection(env, polled, error, refusals, leased))) {
    await failSyncRead(env, source, error, leased, began, readAt);
  }
};

/**
 * Reads the next page of one sync source that is due (declared-syncs.ts),
 * a page of the deletions a finished listing found while any are left,
 * and keeps it: how many events it kept, or `null` when the sync's budget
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
 * index's (`syncPositionOf`), at this read's `now`.
 */
const readSyncSource = async (
  env: Env,
  listened: ListenedSync,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget,
  refusals: Refusals
): Promise<number | null> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  if (!(await takeSource(env.DB, source, now))) {
    return 0;
  }
  // The source as this read leased it: no other read's lease is undone.
  const leased =
    and(
      eq(eventSources.id, source.id),
      eq(eventSources.pollAt, new Date(now + readLeaseMs))
    ) ?? sql`0`;
  const dueAgain = db
    .update(eventSources)
    .set({ pollAt: source.pollAt })
    .where(leased);
  let began: ReadPosition | undefined;
  try {
    began = await syncPositionOf(env, source, now);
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
      // again: the next restart is answered the same (declared-syncs.ts).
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
      return 0;
    }
    if ("notStaged" in read) {
      await refusedPage(env, source, read.notStaged, dueAgain);
      return 0;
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
      return 0;
    }
    if (read.events.length > 0) {
      // Core takes its events; the ack of the last commits the page.
      return read.events.length;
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
    // their turn, its quiet polls as they were. Any other is caught up only
    // on a page that ends nothing and begins nothing: a finished listing
    // may have left deletions to send, and its changes come next; a page
    // that left a record out lists again.
    const next =
      read.stream === "relist"
        ? { pollAt: new Date() }
        : await nextQuietPoll(
            env,
            source,
            outcome === "committed" && !read.hasMore && !read.relist
          );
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
    return 0;
  } catch (error) {
    if (error instanceof SourceError && error.spent) {
      await dueAgain;
      return null;
    }
    await syncReadFailed(env, { listened, source, connection }, error, {
      refusals,
      leased,
      began,
      readAt: now,
    });
    return 0;
  }
};

/**
 * Reads one source that is due as its kind is read: a sync's a page
 * (`readSyncSource`), any other's as far as `room` allows
 * (`readSource`). How many events it kept, or `null` to stop reading.
 */
const readDue = async (
  env: Env,
  listened: Listened,
  source: EventSource,
  connection: Connection,
  room: number,
  budget: RequestBudget,
  refusals: Refusals
): Promise<number | null> =>
  listened.sync === undefined
    ? await readSource(
        env,
        listened,
        source,
        connection,
        room,
        budget,
        refusals
      )
    : await readSyncSource(env, listened, source, connection, budget, refusals);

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
 * next sync on. Whether the sync goes on: not once its budget is spent.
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
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  if (!(await takeSource(env.DB, source, now))) {
    return true;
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
      return true;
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
    return true;
  } catch (error) {
    if (error instanceof SourceError && error.spent) {
      await db
        .update(eventSources)
        .set({ pollAt: source.pollAt })
        .where(eq(eventSources.id, source.id));
      return false;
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
    return true;
  }
};

/**
 * A read's events at most: `readMaxItems` items and a page past them, of
 * no more than 50 (the page size connect asks providers for); a Gmail
 * read takes exactly `readMaxItems` at most. A read that still found
 * more than the room left would keep nothing (`readSource`). A sync's
 * page takes at most `pagePartsMax`, fewer, so one is never read and
 * staged for nothing.
 */
const eventsPerRead = Math.max(readMaxItems + 50, pagePartsMax);

/**
 * What the outbox holds of `consumer`'s lane (`laneOf`) whose triggers
 * haven't started, up to `outboxMax`: the room a read needs. Those core
 * put off (`triggered_at`) don't count: they leave within a day, dropped
 * by core, and one busy connection's waits never stop reading for every
 * source.
 */
const outboxHeld = async (
  db: D1Database,
  consumer: SourceConsumer
): Promise<number> => {
  const [row] = await drizzle(db).all<{ held: number }>(
    sql`SELECT count(*) AS held FROM (
      SELECT 1 FROM ${connectorEvents}
      WHERE ${connectorEvents.triggeredAt} IS NULL AND ${laneOf(consumer)}
      LIMIT ${outboxMax}
    )`
  );
  return row?.held ?? 0;
};

/**
 * How long each connector's polls took in one sync, by its name, against
 * its share (`connectorShareMs`). Connect's own types have no connector
 * here, and no share.
 */
const connectorShares = () => {
  const took = new Map<string, number>();
  const spent: string[] = [];
  return {
    /** The connectors whose polls took their share of the sync. */
    spent: (): readonly string[] => spent,
    /**
     * Counts a poll of `connector`'s, begun at `started`, against its
     * share: whether that spent it.
     */
    count: (connector: string | undefined, started: number): boolean => {
      if (connector === undefined) {
        return false;
      }
      const tookMs = (took.get(connector) ?? 0) + Date.now() - started;
      took.set(connector, tookMs);
      if (tookMs < connectorShareMs) {
        return false;
      }
      spent.push(connector);
      log.info("events.connector_share_spent", { connector, tookMs });
      return true;
    },
  };
};

/** The places a sync has left: for sources to prime, and to read. */
type Places = Record<"prime" | "read", number>;

/**
 * The sources due, in the order they fell due, each with its connection
 * and the kind of place it takes: the longest due `places.prime` of those
 * with no position yet, on active connections, and, while `reading`, the
 * longest due `places.read` of the rest. None this sync `polled` already,
 * and none of a connector whose polls took their share of it (`spent`):
 * those keep their place for the next sync, and give the places of this
 * one to the sources due after them. Nor a sync's source with a page core
 * hasn't taken yet: its pages reach core one at a time, in order
 * (declared-syncs.ts); one whose triggers core started (`triggered_at`)
 * is taken, its routing to waiting runs put off.
 */
const dueSources = async (
  db: D1Database,
  consumer: SourceConsumer,
  places: Places,
  reading: boolean,
  polled: readonly string[],
  spent: readonly string[]
) => {
  // A declared event's type starts with its connector's name and the
  // separator; connect's own types have no separator, so nothing.
  const prefixes = spent.map((name) => `${name}${declaredTypeSeparator}`);
  const eligible = sql`substr(${eventSources.type}, 1, instr(${eventSources.type}, ${declaredTypeSeparator}))
    NOT IN (SELECT value FROM json_each(${JSON.stringify(prefixes)}))
    AND ${eventSources.id} NOT IN (SELECT value FROM json_each(${JSON.stringify(polled)}))
    AND NOT (${isSyncSql()} AND ${eventSources.id} IN (
      SELECT ${sourceOfEventSql} FROM ${connectorEvents}
        WHERE ${connectorEvents.triggeredAt} IS NULL
    ))`;
  const dueOf = async (
    where: SQL | undefined,
    limit: number,
    place: keyof Places
  ) => {
    if (limit <= 0) {
      return [];
    }
    const rows = await drizzle(db)
      .select({ source: eventSources, connection: connections })
      .from(eventSources)
      .innerJoin(connections, eq(connections.id, eventSources.connectionId))
      .where(
        and(
          eq(eventSources.consumer, consumer),
          consumerMayRead(consumer, sourceAtSql),
          lte(eventSources.pollAt, new Date()),
          not(connectionOwnerErased()),
          eligible,
          where
        )
      )
      .orderBy(eventSources.pollAt)
      .limit(limit);
    return rows.map((row) => ({ ...row, place }));
  };
  return [
    ...(await dueOf(
      and(unprimedSql(), eq(connections.status, "active")),
      places.prime,
      "prime"
    )),
    ...(reading ? await dueOf(not(unprimedSql()), places.read, "read") : []),
  ].toSorted(
    (one, other) => one.source.pollAt.getTime() - other.source.pollAt.getTime()
  );
};

/**
 * Polls the sources that are due, in the order they fell due: the
 * longest due `primesPerSync` of those that have no position yet, each
 * primed (`primeSource`), and the longest due `readsPerSync` of the rest,
 * each read (`readSource`). Each kind has its own places, so new sources
 * are primed however many others are due, and a source is read however
 * many new ones wait, their first polls hanging or not. Reads only while
 * the outbox has room for all a read can find, so it never holds more
 * than `outboxMax`, and while the sync's request budget has a read's
 * worth left; primes go on meanwhile. Every poll only until `until`.
 *
 * A source a sync doesn't poll keeps its place: it is due longer than
 * every source of its kind the sync polled, each of which now waits for
 * its next poll, so the next sync comes to it before any of them. A slow
 * or failing source is polled at most once a sync, never ahead of one of
 * its kind due longer. Once a connector's polls have taken their share
 * of the sync (`connectorShareMs`), the sync polls none of its other
 * sources, and the places they held go to the sources due after them
 * (`dueSources`): a connector whose sources fill every place still leaves
 * the rest of the sync to the others. It polls none of `skipped`: the
 * sources this sync's reconcile meant to stop and couldn't, which the
 * next sync stops again. A poll the vendor refuses is weighed against
 * `classesOn`, the classes core says are on (`markIfRefusedForRights`);
 * once a read finds its connection stopped, the connection's other
 * sources wait as an inactive connection's do (`waitedForConnection`).
 */
const pollDue = async (
  env: Env,
  consumer: SourceConsumer,
  budget: RequestBudget,
  until: number,
  classesOn: readonly CompanyToolClass[],
  skipped: readonly string[]
): Promise<void> => {
  const db = drizzle(env.DB);
  let room = outboxMax - (await outboxHeld(env.DB, consumer));
  let reading = room >= eventsPerRead;
  if (!reading) {
    log.warn("events.outbox_full", { room });
  }
  const shares = connectorShares();
  const places: Places = { prime: primesPerSync, read: readsPerSync };
  const polled: string[] = [...skipped];
  const refusals: Refusals = { classesOn, stopped: new Set() };
  let due = await dueSources(env.DB, consumer, places, reading, polled, []);
  for (let next = due.shift(); next !== undefined; next = due.shift()) {
    const { source, connection, place } = next;
    if (budget.left < requestsPerPrime) {
      log.info("events.budget_spent", { left: budget.left });
      return;
    }
    if (Date.now() >= until) {
      log.info("events.time_spent", { left: budget.left });
      return;
    }
    const listened = listenedOf(source.type);
    places[place] -= 1;
    polled.push(source.id);
    const started = Date.now();
    try {
      if (listened === undefined || !activeNow(connection, refusals)) {
        // Only while it is as this sync found it, as `takeSource` takes
        // it, and its connection still not active: a read under way, or a
        // sign-in since, keeps its own time.
        // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
        await db
          .update(eventSources)
          .set({ pollAt: new Date(Date.now() + inactiveWaitMs) })
          .where(
            and(
              eq(eventSources.id, source.id),
              eq(eventSources.pollAt, source.pollAt),
              listened === undefined
                ? undefined
                : notExists(
                    db
                      .select({ id: connections.id })
                      .from(connections)
                      .where(
                        and(
                          eq(connections.id, source.connectionId),
                          eq(connections.status, "active")
                        )
                      )
                  )
            )
          );
      } else if (
        listened.sync === undefined &&
        listened.primed &&
        source.cursor === null
      ) {
        if (
          // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
          !(await primeSource(
            env,
            listened,
            source,
            connection,
            budget,
            refusals
          ))
        ) {
          log.info("events.budget_spent", { left: budget.left });
          return;
        }
      } else if (reading && budget.left < requestsPerRead) {
        reading = false;
        log.info("events.budget_spent", { left: budget.left });
      } else if (reading) {
        // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
        const kept = await readDue(
          env,
          listened,
          source,
          connection,
          room,
          budget,
          refusals
        );
        if (kept === null) {
          log.warn("events.read_stopped", { room, left: budget.left });
          return;
        }
        room -= kept;
        if (room < eventsPerRead) {
          reading = false;
          log.warn("events.outbox_full", { room });
        }
      }
    } catch (error) {
      log.error("events.source_failed", {
        type: source.type,
        ...errorFields(error),
      });
    }
    if (shares.count(listened?.connector, started)) {
      // oxlint-disable-next-line no-await-in-loop -- once a connector, bounded
      due = await dueSources(
        env.DB,
        consumer,
        places,
        reading,
        polled,
        shares.spent()
      );
    }
  }
};

/**
 * Drops the events of `consumer`'s lane (`laneOf`) of connections that
 * were disconnected (or no longer exist) before its consumer took them,
 * recorded in the audit log, one event per connection. Its consumer never
 * gets them meanwhile (`takeConnectorEvents`, `takeBrainPages`). Each connection's events go in one
 * batch with their event, which is recorded only if any are still there
 * and counts them in the same transaction: of two drops at once, one
 * records it, with the count it removed.
 */
const dropDisconnected = async (
  env: Env,
  consumer: SourceConsumer
): Promise<void> => {
  const db = drizzle(env.DB);
  const lane = laneOf(consumer);
  // Each connection the outbox holds events of, one index seek after
  // another (a skip-scan), so a day of put-off events isn't read whole
  // every minute; its events of this lane dropped only for one gone.
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE held(id) AS (
        SELECT min(connection_id) FROM connector_events
        UNION ALL
        SELECT (SELECT min(x.connection_id) FROM connector_events AS x
          WHERE x.connection_id > held.id)
        FROM held WHERE held.id IS NOT NULL)
      SELECT held.id AS connectionId
      FROM held LEFT JOIN connections AS c ON c.id = held.id
      WHERE held.id IS NOT NULL AND (c.id IS NULL OR c.status = 'disconnected')`
  ).all();
  const candidates = z
    .array(z.object({ connectionId: z.string() }))
    .parse(results);
  for (const { connectionId } of candidates) {
    const gone =
      and(
        eq(connectorEvents.connectionId, connectionId),
        lane,
        sql`NOT EXISTS (SELECT 1 FROM ${connections}
        WHERE ${connections.id} = ${connectionId}
          AND ${connections.status} != 'disconnected')`
      ) ?? sql`0`;
    // oxlint-disable-next-line no-await-in-loop -- one connection at a time, each audited
    await recordEventIf(
      env,
      {
        actor: { type: "system" },
        action: "connection.events.dropped",
        target: { type: "connection", id: connectionId },
        detail: { reason: "disconnected" },
      },
      {
        from: connectorEvents,
        where: gone,
        counted: {
          count: sql`SELECT count(*) FROM ${connectorEvents} WHERE ${gone}`,
        },
      },
      [db.delete(connectorEvents).where(gone)]
    );
  }
};

/**
 * Drops each event core put off and first read more than a day ago
 * (`connectorEventDayMs`) of a connection that isn't active: core takes
 * none of its events, so never acks one expired, and the day holds
 * whatever the connection's status. One audit event a connection, with
 * how many, counted as they go. Connections found one index seek after
 * another (a skip-scan of those holding put-off events).
 */
const dropExpiredPutOff = async (env: Env, now: number): Promise<void> => {
  const { results } = await env.DB.prepare(
    `WITH RECURSIVE owed(id) AS (
        SELECT min(connection_id) FROM connector_events
          WHERE triggered_at IS NOT NULL
        UNION ALL
        SELECT (SELECT min(x.connection_id) FROM connector_events AS x
          WHERE x.triggered_at IS NOT NULL AND x.connection_id > owed.id)
        FROM owed WHERE owed.id IS NOT NULL)
      SELECT owed.id AS connectionId FROM owed
        JOIN connections AS c ON c.id = owed.id AND c.status <> 'active'`
  ).all();
  const stopped = z
    .array(z.object({ connectionId: z.string() }))
    .parse(results);
  const db = drizzle(env.DB);
  const changes = stopped.flatMap(({ connectionId }): GuardedChange[] => {
    // Only the workflows' lane puts events off (`laneOf`).
    const owed = and(
      eq(connectorEvents.connectionId, connectionId),
      isNotNull(connectorEvents.triggeredAt),
      lte(connectorEvents.createdAt, new Date(now - connectorEventDayMs)),
      laneOf("workflows")
    );
    return owed === undefined
      ? []
      : [
          {
            entry: {
              actor: { type: "system" },
              action: "connection.events.dropped",
              target: { type: "connection", id: connectionId },
              detail: { reason: "expired" },
            },
            from: connectorEvents,
            where: owed,
            counted: {
              count: sql`SELECT count(*) FROM ${connectorEvents} WHERE ${owed}`,
            },
            writes: [db.delete(connectorEvents).where(owed)],
          },
        ];
  });
  const [first, ...rest] = changes;
  if (first !== undefined) {
    await recordEventsIf(env, [first, ...rest]);
  }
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

/** An outboxed event as connect hands it to core. */
const outboxedSchema = z.object({
  id: z.string(),
  event: z.string(),
  createdAt: z.number(),
  triggered: z.number(),
});

/** A place of a sync of the Brain's, as core and its answer name it. */
const brainPlaceKey = (connectionId: string, feed: string, place: string) =>
  JSON.stringify([connectionId, feed, place]);

/** The name of the sync of `type` (`<connector>/<sync>`), as core names it. */
const feedOfType = (type: string): string => type.slice(type.indexOf("/") + 1);

/**
 * Of the places core named as dropped (`dropped`), those connect still
 * reads for the Brain: a source's stop that failed, tried again at the
 * next call. Core erases none of them until then.
 */
const heldOf = async (
  env: Env,
  dropped: readonly BrainPlace[]
): Promise<BrainSourcesHeld["held"]> => {
  if (dropped.length === 0) {
    return [];
  }
  const asked = new Set(
    dropped.map(({ connectionId, feed, place }) =>
      brainPlaceKey(connectionId, feed, place)
    )
  );
  const rows = await drizzle(env.DB)
    .select({
      connectionId: eventSources.connectionId,
      type: eventSources.type,
      resource: eventSources.resource,
    })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, [
          ...new Set(dropped.map(({ connectionId }) => connectionId)),
        ])
      )
    );
  return rows.flatMap(({ connectionId, type, resource }) => {
    const feed = feedOfType(type);
    return asked.has(brainPlaceKey(connectionId, feed, resource))
      ? [{ connectionId, feed, place: resource }]
      : [];
  });
};

/**
 * The picks of each sync of picked places core takes (`syncs`) on each
 * shared connection it names that reports that sync (a native connection
 * to its connector, for its provider, as `brainMayRead` has it), with the
 * connection's version of them, read in one transaction so the two agree:
 * connect's fact, which core's copy follows (core's brain-sync.ts
 * `hideUnpickedPlaces`), a sync with none picked too. A completed
 * membership listing restricts these picks without editing them.
 */
const brainPicksOf = async (
  env: Env,
  { connections: ids, syncs }: BrainSources
): Promise<BrainSourcesHeld["picks"]> => {
  const picking = [...new Set(syncs)].flatMap((type) => {
    const sync = declaredSyncOf(type);
    return sync?.declared.places?.kind === "picked"
      ? [
          {
            name: sync.name,
            manifest: sync.connector.manifest,
            membership: sync.declared.places.membership,
          },
        ]
      : [];
  });
  const named = [...new Set(ids)];
  if (named.length === 0 || picking.length === 0) {
    return [];
  }
  const db = drizzle(env.DB);
  const [shared, picked] = await db.batch([
    db
      .select({
        id: connections.id,
        version: connections.syncPicksVersion,
        server: connections.server,
        provider: connections.provider,
      })
      .from(connections)
      .where(
        and(
          among(connections.id, named),
          eq(connections.scope, "shared"),
          eq(connections.serverKind, "native"),
          not(connectionOwnerErased())
        )
      ),
    db
      .select({
        connectionId: syncPicks.connectionId,
        feed: syncPicks.feed,
        place: syncPicks.place,
        effective: effectivePick().mapWith(Boolean),
      })
      .from(syncPicks)
      .where(among(syncPicks.connectionId, named)),
  ]);
  return shared.flatMap(({ id, version, server, provider }) =>
    picking.flatMap(({ name, manifest, membership }) =>
      server === manifest.name && provider === manifest.provider
        ? [
            {
              connectionId: id,
              feed: name,
              version: version ?? 0,
              places: picked
                .filter(
                  (pick) =>
                    pick.connectionId === id &&
                    pick.feed === name &&
                    (membership !== true || pick.effective)
                )
                .map(({ place }) => place),
            },
          ]
        : []
    )
  );
};

/**
 * `ConnectApi.syncBrainSources`: the Brain's sources, as
 * `syncEventSources` has the workflows', once the listings due of its
 * syncs of listed places are read (brain-listings.ts): reconciled to where it reads the
 * syncs core names on the connections it names (`brainSourcesOf`), but
 * at no place core names as dropped, picked again or not. Every other
 * Brain source in the range is stopped, its index erased and its waiting pages
 * with it, before this call returns. Then what core's copy follows is
 * read (`brainPicksOf`, brain-listings.ts `brainListedOf`), and which dropped places a stop that failed left
 * read (`heldOf`). The last range polls in global due order with the
 * time and requests left after all listings. It fills only the Brain's
 * lane of the outbox (`laneOf`), so a big listing for the Brain never
 * holds a workflow's events back, nor the reverse.
 */
export const syncBrainSources = async (
  env: Env,
  request: unknown
): Promise<BrainSourcesHeld> => {
  const named = connectErrors.parse(
    "connect.invalid",
    brainSourcesSchema,
    request
  );
  const dropped = new Set(
    named.dropped.map(({ connectionId, feed, place }) =>
      brainPlaceKey(connectionId, feed, place)
    )
  );
  const { after, through, progress } = named.range ?? {
    after: null,
    through: null,
  };
  const {
    start = after,
    startedAt = Date.now(),
    left = requestsPerSync,
    unstopped: prior = [],
  } = progress ?? {};
  if (left > requestsPerSync || startedAt > Date.now()) {
    throw connectErrors.create("connect.invalid");
  }
  const budget = requestBudget(left);
  // All ranges share one listing window and spend from the poll budget.
  const listUntil = startedAt + connectorShareMs;
  if (Date.now() < listUntil && budget.left > 0) {
    await listBrainPlaces(env, named, budget, listUntil);
  }
  const wanted = await brainSourcesOf(env, named);
  for (const [key, { connectionId, type, resource }] of wanted) {
    if (dropped.has(brainPlaceKey(connectionId, feedOfType(type), resource))) {
      wanted.delete(key);
    }
  }
  // Gaps in this range are revocations. Poll only after the walk has
  // returned to its starting boundary, including the open-ended tail.
  const scope = and(
    after === null ? undefined : gt(eventSources.connectionId, after),
    through === null ? undefined : lte(eventSources.connectionId, through)
  );
  const failed = await reconcile(env, "brain", wanted, scope);
  // Bound the continuation even during an outage. If the failures no
  // longer fit, keep reconciling but skip polling this entire run.
  const unstopped =
    prior === null || prior.length + failed.length > brainDroppedMax
      ? null
      : [...prior, ...failed];
  if (through === start) {
    await dropDisconnected(env, "brain");
  }
  const [held, picks, listed] = await Promise.all([
    heldOf(env, named.dropped),
    brainPicksOf(env, named),
    brainListedOf(env, named),
  ]);
  if (through !== start) {
    return {
      picks,
      listed,
      held,
      next: { start, after: through, startedAt, left: budget.left, unstopped },
    };
  }
  // No class is weighed as on: a poll of the Brain's the vendor refuses
  // marks no connection (`markIfRefusedForRights`), and fails as any other.
  if (unstopped !== null) {
    await pollDue(env, "brain", budget, startedAt + syncTimeMs, [], unstopped);
  }
  return { picks, listed, held };
};

/** Tight bounds for an on-demand personal Home delta sync (`syncBrainDelta`). */
const deltaRequestsMax = 60;
const deltaTimeMs = 8000;
const deltaSourcesMax = 12;

/**
 * `ConnectApi.syncBrainDelta`: bounded on-demand delta sync for one person's
 * personal mail and calendar Brain sources (e.g. when they click "Look again"
 * on Home). Wakes quiet sources (`failures = 0`, `limited_since IS NULL`,
 * connection unpaused, no pending outbox page) by moving `poll_at` to now —
 * never bypassing rate-limit or error backoff — then polls at most one page
 * per eligible source within tight request/time bounds and returns the waiting
 * Brain pages for those connections and syncs alone, and which connections
 * were not read to their end (`behind`): one held back, past the bounds, or
 * whose read failed or has more to come; and each of the person's that
 * needs them to sign in again, as nothing of it can be read. One read to its
 * end within the last `pollIntervalMs` is not behind, whoever read it.
 */
export const syncBrainDelta = async (
  env: Env,
  request: unknown
): Promise<BrainDeltaResult> => {
  const named = connectErrors.parse(
    "connect.invalid",
    brainDeltaRequestSchema,
    request
  );
  const connIds = [...new Set(named.connections)];
  const syncTypes = [...new Set(named.syncs)];
  if (connIds.length === 0 || syncTypes.length === 0) {
    return { polled: 0, pages: [], behind: [] };
  }
  const db = drizzle(env.DB);
  const now = Date.now();
  const activePersonalOwner = sql`EXISTS (SELECT 1 FROM ${connections}
    WHERE ${connections.id} = ${eventSources.connectionId}
      AND ${connections.status} = 'active'
      AND ${connections.scope} = 'personal'
      AND ${connections.ownerUserId} = ${named.ownerUserId}
      AND NOT ${connectionOwnerErased()})`;
  const notPaused = sql`NOT EXISTS (SELECT 1 FROM ${connectionTokens}
    WHERE ${connectionTokens.connectionId} = ${eventSources.connectionId}
      AND ${connectionTokens.pausedUntil} > ${now})`;
  const noPendingPage = sql`NOT EXISTS (SELECT 1 FROM ${connectorEvents}
    WHERE ${connectorEvents.triggeredAt} IS NULL
      AND ${sourceOfEventSql} = ${eventSources.id})`;

  // Wake every healthy source that isn't due yet, however soon it would be:
  // never one rate-limited (`limited_since`), failing (`failures > 0`),
  // paused, or that a regular sync is reading now (`heldSql`).
  await db
    .update(eventSources)
    .set({
      pollAt: new Date(now),
      quiet: 0,
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, connIds),
        among(eventSources.type, syncTypes),
        isSyncSql(),
        eq(eventSources.failures, 0),
        isNull(eventSources.limitedSince),
        gt(eventSources.pollAt, new Date(now)),
        not(heldSql(now)),
        consumerMayRead("brain", sourceAtSql),
        activePersonalOwner,
        notPaused,
        noPendingPage
      )
    );

  let polled = 0;
  let room = outboxMax - (await outboxHeld(env.DB, "brain"));
  if (room >= eventsPerRead) {
    const due = await db
      .select({ source: eventSources, connection: connections })
      .from(eventSources)
      .innerJoin(connections, eq(connections.id, eventSources.connectionId))
      .where(
        and(
          eq(eventSources.consumer, "brain"),
          among(eventSources.connectionId, connIds),
          among(eventSources.type, syncTypes),
          isSyncSql(),
          eq(eventSources.failures, 0),
          isNull(eventSources.limitedSince),
          lte(eventSources.pollAt, new Date(now)),
          consumerMayRead("brain", sourceAtSql),
          eq(connections.status, "active"),
          eq(connections.scope, "personal"),
          eq(connections.ownerUserId, named.ownerUserId),
          not(connectionOwnerErased()),
          notPaused,
          noPendingPage
        )
      )
      .orderBy(eventSources.pollAt)
      .limit(deltaSourcesMax);

    const budget = requestBudget(deltaRequestsMax);
    const until = Date.now() + deltaTimeMs;
    const refusals: Refusals = { classesOn: [], stopped: new Set() };
    for (const { source, connection } of due) {
      if (
        budget.left < requestsPerRead ||
        Date.now() >= until ||
        room < eventsPerRead
      ) {
        break;
      }
      const listened = listenedOf(source.type);
      if (listened?.sync === undefined || !activeNow(connection, refusals)) {
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- bounded delta pass, one source at a time
        const kept = await readSyncSource(
          env,
          listened,
          source,
          connection,
          budget,
          refusals
        );
        if (kept === null) {
          break;
        }
        polled += 1;
        room -= kept;
      } catch (error) {
        log.warn("events.delta_source_failed", {
          type: source.type,
          ...errorFields(error),
        });
      }
    }
  }

  const rows = await db
    .select({
      id: connectorEvents.id,
      event: connectorEvents.event,
      createdAt: connectorEvents.createdAt,
    })
    .from(connectorEvents)
    .innerJoin(connections, eq(connections.id, connectorEvents.connectionId))
    .where(
      and(
        lte(connectorEvents.retryAt, new Date()),
        eq(connections.status, "active"),
        eq(connections.scope, "personal"),
        eq(connections.ownerUserId, named.ownerUserId),
        not(connectionOwnerErased()),
        among(connectorEvents.connectionId, connIds),
        isNull(connectorEvents.triggeredAt),
        laneOf("brain"),
        sql`EXISTS (SELECT 1 FROM ${eventSources}
          WHERE ${eventSources.id} = ${sourceOfEventSql}
            AND ${among(eventSources.type, syncTypes)}
            AND ${brainMayRead(sourceAtSql)})`
      )
    )
    .orderBy(connectorEvents.retryAt)
    .limit(connectorEventsTakeMax);
  const behind = await db
    .selectDistinct({ id: eventSources.connectionId })
    .from(eventSources)
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        among(eventSources.connectionId, connIds),
        among(eventSources.type, syncTypes),
        isSyncSql(),
        consumerMayRead("brain", sourceAtSql),
        activePersonalOwner,
        sql`coalesce(${eventSources.readAt}, 0) < ${now - pollIntervalMs}`
      )
    );
  // Read last: a poll above may be what found the sign-in gone.
  const signedOut = await db
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        among(connections.id, connIds),
        eq(connections.status, "needs_reauth"),
        eq(connections.scope, "personal"),
        eq(connections.ownerUserId, named.ownerUserId),
        not(connectionOwnerErased())
      )
    );

  return {
    polled,
    pages: rows.map(({ id, event, createdAt }) => ({
      id,
      event,
      createdAt: createdAt.getTime(),
      triggered: false,
    })),
    behind: [...behind, ...signedOut].map(({ id }) => id),
  };
};

/**
 * `ConnectApi.brainSyncStates`: where each source of the Brain's stands
 * (`BrainSyncState`), for the staff's view of the Brain: its row, read in
 * one statement with its connection's provider, never a workflow's source
 * nor one of a disconnected connection (its source is stopping). Its
 * index is never read: one Durable Object per source, thousands for a
 * company, is no read for a staff page. The latest failed read is when
 * its row was last written while it fails: each failed read writes it
 * (`failSyncRead`, `waitedOutLimit`), as does a page its listing reads
 * within the stretch (`failuresKept`), which goes on with it. A source
 * whose connection needs connecting again is not read and fails no more
 * (`pollDue`), so that is said of its connection: when its row was last
 * written, as it was marked so (tokens.ts `markDead`). Nothing a
 * vendor said is kept on the row, so none is answered.
 */
export const brainSyncStates = async (env: Env): Promise<BrainSyncState[]> => {
  const rows = await drizzle(env.DB)
    .select({
      connectionId: eventSources.connectionId,
      type: eventSources.type,
      resource: eventSources.resource,
      failures: eventSources.failures,
      updatedAt: eventSources.updatedAt,
      limitedSince: eventSources.limitedSince,
      pollAt: eventSources.pollAt,
      provider: connections.provider,
      status: connections.status,
      connectionUpdatedAt: connections.updatedAt,
    })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .where(
      and(
        eq(eventSources.consumer, "brain"),
        not(eq(connections.status, "disconnected"))
      )
    );
  return rows.map((row): BrainSyncState => ({
    connectionId: row.connectionId,
    provider: row.provider,
    feed: feedOfType(row.type),
    place: row.resource,
    failedAt: row.failures > 0 ? row.updatedAt.getTime() : null,
    inactiveAt:
      row.status === "active" ? null : row.connectionUpdatedAt.getTime(),
    limitedSince: row.limitedSince?.getTime() ?? null,
    pollAt: row.pollAt.getTime(),
  }));
};

/**
 * `ConnectApi.takeConnectorEvents`: the workflows' events, never of a
 * source of the Brain's (`laneOf`), of active connections only, none
 * whose owner's erasure began (a disconnected connection's events, or an
 * erased person's, never start a run or wake one), in two
 * queues read in one batch: the oldest due whose triggers haven't started,
 * in order, at most `connectorEventsTakeMax`, so a trigger start never
 * waits behind an event's routing to waiting runs; then, as many at most,
 * those whose routing core put off (`triggered_at`), each connection's
 * oldest due first, then each one's second, and so on, so one connection's
 * backlog holds back another's put-off events by one place each, not by
 * all of its own.
 */
export const takeConnectorEvents = async (
  env: Env
): Promise<OutboxedConnectorEvent[]> => {
  const now = Date.now();
  const [fresh, putOff] = await env.DB.batch([
    env.DB.prepare(
      `SELECT e.id, e.event, e.created_at AS createdAt, 0 AS triggered
        FROM connector_events AS e
        JOIN connections AS c ON c.id = e.connection_id
        WHERE e.retry_at <= ? AND c.status = 'active' AND e.triggered_at IS NULL
          AND NOT (c.scope = 'personal' AND EXISTS (SELECT 1 FROM erased_people AS p
            WHERE p.user_id = c.owner_user_id))
          AND NOT EXISTS (SELECT 1 FROM event_sources AS s
            WHERE s.id = json_extract(e.key, '$[0]') AND s.consumer = 'brain')
        ORDER BY e.retry_at
        LIMIT ?`
    ).bind(now, connectorEventsTakeMax),
    // Each connection with put-off events, one index seek after another
    // (a skip-scan), and its oldest due, as many as one take hands at
    // most: never a day of them read whole.
    env.DB.prepare(
      `WITH RECURSIVE owed(id) AS (
          SELECT min(connection_id) FROM connector_events
            WHERE triggered_at IS NOT NULL
          UNION ALL
          SELECT (SELECT min(x.connection_id) FROM connector_events AS x
            WHERE x.triggered_at IS NOT NULL AND x.connection_id > owed.id)
          FROM owed WHERE owed.id IS NOT NULL)
        SELECT id, event, createdAt, 1 AS triggered FROM (
          SELECT e.id, e.event, e.created_at AS createdAt, e.retry_at,
            ROW_NUMBER() OVER (PARTITION BY e.connection_id
              ORDER BY e.retry_at, e.id) AS place
          FROM owed
          JOIN connections AS c ON c.id = owed.id AND c.status = 'active'
            AND NOT (c.scope = 'personal' AND EXISTS (SELECT 1 FROM erased_people AS p
              WHERE p.user_id = c.owner_user_id))
          JOIN connector_events AS e ON e.id IN (
            SELECT y.id FROM connector_events AS y
            WHERE y.connection_id = owed.id AND y.triggered_at IS NOT NULL
              AND y.retry_at <= ?
              AND NOT EXISTS (SELECT 1 FROM event_sources AS s
                WHERE s.id = json_extract(y.key, '$[0]') AND s.consumer = 'brain')
            ORDER BY y.retry_at, y.id
            LIMIT ?))
        ORDER BY place, retry_at
        LIMIT ?`
    ).bind(now, connectorEventsTakeMax, connectorEventsTakeMax),
  ]);
  return [...(fresh?.results ?? []), ...(putOff?.results ?? [])].map((row) => {
    const { id, event, createdAt, triggered } = outboxedSchema.parse(row);
    return { id, event, createdAt, triggered: triggered === 1 };
  });
};

/**
 * `ConnectApi.takeBrainPages`: the oldest events of the Brain's lane due
 * (`laneOf`), in order, of active connections only, none whose owner's
 * erasure began: such a connection's events never reach the Brain. Only
 * of a source the Brain's rule still allows (`brainMayRead`), read in the
 * same statement: a page of a place unpicked, or of a sync a release no
 * longer lets it read there, waits untaken until the next sync's
 * reconcile stops its source and drops it (`stopSource`).
 */
export const takeBrainPages = async (
  env: Env
): Promise<OutboxedConnectorEvent[]> => {
  const rows = await drizzle(env.DB)
    .select({
      id: connectorEvents.id,
      event: connectorEvents.event,
      createdAt: connectorEvents.createdAt,
    })
    .from(connectorEvents)
    .innerJoin(connections, eq(connections.id, connectorEvents.connectionId))
    .where(
      and(
        lte(connectorEvents.retryAt, new Date()),
        eq(connections.status, "active"),
        not(connectionOwnerErased()),
        isNull(connectorEvents.triggeredAt),
        laneOf("brain"),
        sql`EXISTS (SELECT 1 FROM ${eventSources}
          WHERE ${eventSources.id} = ${sourceOfEventSql}
            AND ${brainMayRead(sourceAtSql)})`
      )
    )
    .orderBy(connectorEvents.retryAt)
    .limit(connectorEventsTakeMax);
  // Never put off: the Brain starts no trigger.
  return rows.map(({ id, event, createdAt }) => ({
    id,
    event,
    createdAt: createdAt.getTime(),
    triggered: false,
  }));
};

/** Deliveries an event gets before it is dropped: about two days of tries. */
export const maxDeliveryAttempts = 48;

const outboxedEventSchema = z.object({
  connection: z.string(),
  type: z.string(),
});

/** An event dropped, and why, for the audit log. */
const droppedEntry = (
  event: string,
  detail: Record<string, string | number>
): AuditEntry => {
  let parsed: z.infer<typeof outboxedEventSchema> | undefined;
  try {
    parsed = outboxedEventSchema.safeParse(JSON.parse(event)).data;
  } catch {
    parsed = undefined;
  }
  return {
    actor: { type: "system" },
    action: "connection.events.dropped",
    ...(parsed === undefined
      ? {}
      : { target: { type: "connection", id: parsed.connection } }),
    detail: {
      ...(parsed === undefined ? {} : { type: parsed.type }),
      ...detail,
    },
  };
};

/**
 * The outboxed events `ids` name of `consumer`'s lane (`laneOf`), with
 * their attempts so far: one of the other lane's is left out, as one
 * settled already is.
 */
const outboxedRows = async (
  db: D1Database,
  consumer: SourceConsumer,
  ids: readonly string[]
) =>
  ids.length === 0
    ? []
    : await drizzle(db)
        .select({
          id: connectorEvents.id,
          key: connectorEvents.key,
          event: connectorEvents.event,
          attempts: connectorEvents.attempts,
          connectionId: connectorEvents.connectionId,
          createdAt: connectorEvents.createdAt,
          triggeredAt: connectorEvents.triggeredAt,
        })
        .from(connectorEvents)
        .where(and(among(connectorEvents.id, ids), laneOf(consumer)));

type OutboxedRow = Awaited<ReturnType<typeof outboxedRows>>[number];

const outboxKeySchema = z.tuple([z.string(), z.string()]);

/** An outboxed event's source and its own ID, as its key names them. */
const outboxKeyOf = (row: Pick<OutboxedRow, "key">) => {
  const [source, event] = outboxKeySchema.parse(JSON.parse(row.key));
  return { source, event };
};

/** A sync source, and each event of it in the outbox, by its page. */
interface OutboxedSync {
  source: EventSource;
  outboxed: { id: string; page: string }[];
}

/**
 * The sync sources (declared-syncs.ts) of `rows`, by ID, each with every
 * event of it in the outbox core hasn't taken: one it put off is of a page
 * committed already, never dropped with a page (`unsettled`).
 */
const syncSourcesOf = async (
  db: D1Database,
  rows: readonly Pick<OutboxedRow, "key">[]
): Promise<Map<string, OutboxedSync>> => {
  const ids = [...new Set(rows.map((row) => outboxKeyOf(row).source))];
  if (ids.length === 0) {
    return new Map();
  }
  const sources = await drizzle(db)
    .select()
    .from(eventSources)
    .where(and(among(eventSources.id, ids), isSyncSql()));
  const outboxed =
    sources.length === 0
      ? []
      : await drizzle(db)
          .select({ id: connectorEvents.id, key: connectorEvents.key })
          .from(connectorEvents)
          .where(
            sql`${connectorEvents.triggeredAt} IS NULL AND ${sourceOfEventSql} IN (SELECT value FROM json_each(${JSON.stringify(sources.map(({ id }) => id))}))`
          );
  return new Map(
    sources.map((source) => [
      source.id,
      {
        source,
        outboxed: outboxed.flatMap((row) => {
          const key = outboxKeyOf(row);
          return key.source === source.id
            ? [{ id: row.id, page: pageOfEvent(key.event) }]
            : [];
        }),
      },
    ])
  );
};

/**
 * Whether an outboxed event is still of a page not yet committed: its
 * triggers not started. A put-off event's page was committed as core took
 * it (`commitTakenPages`).
 */
const unsettled = (row: Pick<OutboxedRow, "triggeredAt">): boolean =>
  row.triggeredAt === null;

/** What core took in an ack: done, and put off once triggered. */
interface Taken {
  doneRows: readonly OutboxedRow[];
  triggeredRows: readonly OutboxedRow[];
}

/**
 * Removes the events `done`, moves the events `triggered` to the second
 * queue, and commits the page of each sync source of theirs whose last
 * events not yet taken they were (declared-syncs.ts), but for one whose
 * page this ack drops (`dropping`). Every event of a page is written in
 * one batch and is taken, or leaves the outbox, in one of four ways:
 * removed as done; its triggers started and its routing put off
 * (`triggered_at`, its page taken then, whatever its routing does later);
 * with the rest of its page and nothing else, dropped, once its index
 * discarded the page (`discardPage`); or with its connection,
 * disconnected for good (`dropDisconnected`). So a page of a connection
 * still there none of whose events is left untriggered was taken whole,
 * unless it was dropped, and then its commit is refused. Whether any is
 * left is read in the transaction that removes and moves the events: of
 * two acks that settle the parts of one page at once, the later commits
 * it. A commit refused (the page discarded, or the index moved since) is
 * logged: the source reads again from where its index stands, and core
 * gets that page again, as a duplicate. Connect stopping between the
 * removal and the commit, or a commit that fails, leaves the page
 * uncommitted: read and sent again, nothing lost. A commit that finished
 * a listing gives its source back its place (`foundAgain`).
 */
const commitTakenPages = async (
  env: Env,
  { doneRows, triggeredRows }: Taken,
  syncs: Map<string, OutboxedSync>,
  dropping: ReadonlyMap<string, unknown>
): Promise<void> => {
  const db = drizzle(env.DB);
  const writes: BatchItem<"sqlite">[] = [];
  const done = doneRows.map(({ id }) => id);
  const triggered = triggeredRows.map(({ id }) => id);
  if (done.length > 0) {
    writes.push(
      db.delete(connectorEvents).where(among(connectorEvents.id, done))
    );
  }
  if (triggered.length > 0) {
    writes.push(
      db
        .update(connectorEvents)
        .set({ triggeredAt: new Date(Date.now()) })
        .where(
          and(
            among(connectorEvents.id, triggered),
            isNull(connectorEvents.triggeredAt)
          )
        )
    );
  }
  const [write, ...alsoWritten] = writes;
  if (write === undefined) {
    return;
  }
  const takenRows = [...doneRows, ...triggeredRows].filter(unsettled);
  const settling = [...syncs.keys()].filter(
    (id) =>
      !dropping.has(id) &&
      takenRows.some((row) => outboxKeyOf(row).source === id)
  );
  if (settling.length === 0) {
    await db.batch([write, ...alsoWritten]);
    return;
  }
  const results = await db.batch([
    write,
    ...alsoWritten,
    db
      .select({ source: sourceOfEventSql })
      .from(connectorEvents)
      .where(
        sql`${sourceOfEventSql} IN (SELECT value FROM json_each(${JSON.stringify(settling)})) AND ${connectorEvents.triggeredAt} IS NULL`
      ),
  ]);
  const left = z.array(z.object({ source: z.string() })).parse(results.at(-1));
  const holding = new Set(left.map(({ source }) => source));
  await Promise.all(
    settling
      .filter((id) => !holding.has(id))
      .map(async (id) => {
        const sync = syncs.get(id);
        if (sync === undefined) {
          return;
        }
        const { source } = sync;
        const rows = takenRows.filter((row) => outboxKeyOf(row).source === id);
        const pages = [
          ...new Set(rows.map((row) => pageOfEvent(outboxKeyOf(row).event))),
        ];
        const keptAt = Math.min(
          ...rows.map(({ createdAt }) => createdAt.getTime())
        );
        for (const page of pages) {
          let outcome: CommitOutcome;
          try {
            // oxlint-disable-next-line no-await-in-loop -- one page a source, as a rule
            outcome = await commitTakenPage(env, source, page);
          } catch (error) {
            log.error("events.sync_commit_failed", {
              type: source.type,
              ...errorFields(error),
            });
            return;
          }
          if (outcome === "finished") {
            // oxlint-disable-next-line no-await-in-loop -- one page a source, as a rule
            await db
              .update(eventSources)
              .set(foundAgain(keptAt))
              .where(eq(eventSources.id, id));
          } else if (outcome !== "committed" && outcome !== "replayed") {
            log.warn("events.sync_commit_refused", {
              type: source.type,
              outcome,
              by: "ack",
            });
          }
        }
      })
  );
};

/**
 * Settles the events of `consumer`'s lane (`laneOf`) that core took, as
 * `ackConnectorEvents` and `ackBrainPages` say; an ID of the other lane's
 * is ignored, as one settled already is. Removes the events done, and has
 * each that failed wait before it is taken again, longer after each attempt,
 * up to an hour: a workflow at its hourly limit, say, gets it later. One
 * that failed `maxDeliveryAttempts` times, or that core will never take
 * (`rejected`), is dropped, and the audit log says so, so it doesn't hold
 * its place in the outbox for ever. A sync's page is committed once core
 * took every event of it (`commitTakenPages`): done, or its triggers
 * started and its routing put off (`triggered`, moving it to the second
 * queue in the statement that reads it still there and not moved,
 * counting no attempt). One of its events dropped before then drops the
 * rest of the page with it, in one audit event with how many, once its
 * index discarded the page (`discardPage`), and the page is read again.
 * A source whose index can't discard drops nothing this time: its events
 * wait as failed ones do, and the rest of the ack goes through. A put-off
 * event's page was committed already: one dropped goes alone, and one
 * core put off past the day it routes in (`expired`) is dropped, one
 * audit event a connection saying how many.
 */
const settleEvents = async (
  env: Env,
  consumer: SourceConsumer,
  request: unknown
): Promise<void> => {
  const { done, failed, triggered, expired, rejected } = connectErrors.parse(
    "connect.invalid",
    connectorEventsAckSchema,
    request
  );
  // The Brain starts no trigger, so puts no event off, nor lets one expire.
  if (consumer === "brain" && triggered.length + expired.length > 0) {
    throw connectErrors.create("connect.invalid");
  }
  const db = drizzle(env.DB);
  const now = Date.now();
  // Each with its statements as a list, which the retry joins below.
  const changes: (GuardedChange & {
    writes: Extract<GuardedChange["writes"], readonly unknown[]>;
  })[] = [];
  const doneRows = await outboxedRows(env.DB, consumer, done);
  const refusedRows = await outboxedRows(env.DB, consumer, rejected);
  const triggeredRows = await outboxedRows(env.DB, consumer, triggered);
  // One audit event a connection for those put off past their day, with
  // how many were still there to drop.
  const expiredOf = new Map<string, string[]>();
  for (const row of await outboxedRows(env.DB, consumer, expired)) {
    if (row.triggeredAt !== null) {
      expiredOf.set(row.connectionId, [
        ...(expiredOf.get(row.connectionId) ?? []),
        row.id,
      ]);
    }
  }
  for (const [connectionId, ids] of expiredOf) {
    const owed = and(
      among(connectorEvents.id, ids),
      isNotNull(connectorEvents.triggeredAt)
    );
    if (owed !== undefined) {
      changes.push({
        entry: {
          actor: { type: "system" },
          action: "connection.events.dropped",
          target: { type: "connection", id: connectionId },
          detail: { reason: "expired" },
        },
        from: connectorEvents,
        where: owed,
        counted: {
          count: sql`SELECT count(*) FROM ${connectorEvents} WHERE ${owed}`,
        },
        writes: [db.delete(connectorEvents).where(owed)],
      });
    }
  }
  const failedRows = await outboxedRows(env.DB, consumer, failed);
  const last = failedRows.filter(
    ({ attempts }) => attempts + 1 >= maxDeliveryAttempts
  );
  const syncs = await syncSourcesOf(
    env.DB,
    [...doneRows, ...triggeredRows, ...refusedRows, ...last].filter(unsettled)
  );
  // Each event dropped, and why; a sync's by source, its pages going whole.
  const dropping = new Map<
    string,
    {
      source: EventSource;
      pages: Set<string>;
      rows: string[];
      first: { event: string; detail: Record<string, string | number> };
    }
  >();
  const drop = (row: OutboxedRow, detail: Record<string, string | number>) => {
    const { source, event } = outboxKeyOf(row);
    const sync = unsettled(row) ? syncs.get(source) : undefined;
    if (sync === undefined) {
      changes.push({
        entry: droppedEntry(row.event, detail),
        from: oneRow,
        where: sql`1`,
        writes: [
          db.delete(connectorEvents).where(eq(connectorEvents.id, row.id)),
        ],
      });
      return;
    }
    const page = pageOfEvent(event);
    const of = dropping.get(source);
    if (of === undefined) {
      dropping.set(source, {
        source: sync.source,
        pages: new Set([page]),
        rows: [row.id],
        first: { event: row.event, detail },
      });
      return;
    }
    of.pages.add(page);
    of.rows.push(row.id);
  };
  for (const row of refusedRows) {
    drop(row, { reason: "invalid" });
  }
  for (const row of last) {
    log.error("events.dropped", { attempts: row.attempts + 1 });
    drop(row, { attempts: row.attempts + 1 });
  }
  const retried = failedRows
    .filter(({ attempts }) => attempts + 1 < maxDeliveryAttempts)
    .map(({ id }) => id);
  // Discarded before any of its events go, a dropped page is never
  // committed, by this ack or one that overlaps it. A source whose index
  // can't discard keeps its events, to wait as failed ones do.
  await Promise.all(
    [...dropping].map(async ([id, { source, pages, rows }]) => {
      try {
        for (const page of pages) {
          // oxlint-disable-next-line no-await-in-loop -- one page a source, as a rule
          await discardPage(env, source, page, { limit: failedLimit, now });
        }
      } catch (error) {
        log.error("events.sync_discard_failed", {
          type: source.type,
          ...errorFields(error),
        });
        dropping.delete(id);
        retried.push(...rows);
      }
    })
  );
  // A dropped page's events go, and no other of its source: one of a
  // later page, kept since this ack read the outbox, waits for its own
  // ack. The audit event counts those core didn't take as they go.
  const taken = new Set([...doneRows, ...triggeredRows].map(({ id }) => id));
  for (const [id, { pages, first }] of dropping) {
    const ofPages = (syncs.get(id)?.outboxed ?? [])
      .filter(({ page }) => pages.has(page))
      .map((row) => row.id);
    const untaken = among(
      connectorEvents.id,
      ofPages.filter((row) => !taken.has(row))
    );
    changes.push({
      entry: droppedEntry(first.event, first.detail),
      from: connectorEvents,
      where: untaken,
      counted: {
        count: sql`SELECT count(*) FROM ${connectorEvents} WHERE ${untaken}`,
      },
      writes: [
        db.delete(connectorEvents).where(among(connectorEvents.id, ofPages)),
      ],
    });
  }
  const retry = db
    .update(connectorEvents)
    .set({
      attempts: sql`${connectorEvents.attempts} + 1`,
      retryAt: sql`${now} + min(60000 * (1 << min(${connectorEvents.attempts}, 6)), ${maxWaitMs})`,
    })
    .where(among(connectorEvents.id, retried));
  const [first, ...rest] = changes;
  if (first !== undefined) {
    await recordEventsIf(env, [
      {
        ...first,
        writes: retried.length === 0 ? first.writes : [...first.writes, retry],
      },
      ...rest,
    ]);
  } else if (retried.length > 0) {
    await retry;
  }
  await commitTakenPages(env, { doneRows, triggeredRows }, syncs, dropping);
};

/** `ConnectApi.ackConnectorEvents`: settles the workflows' events (`settleEvents`). */
export const ackConnectorEvents = async (
  env: Env,
  request: unknown
): Promise<void> => {
  await settleEvents(env, "workflows", request);
};

/** `ConnectApi.ackBrainPages`: settles the events of the Brain's pages (`settleEvents`). */
export const ackBrainPages = async (
  env: Env,
  request: unknown
): Promise<void> => {
  await settleEvents(env, "brain", request);
};

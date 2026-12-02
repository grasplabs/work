import { auditProvenanceMaxItems } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import {
  connectErrors,
  connectorEventActions,
  connectorEventsAckSchema,
  connectorEventsTakeMax,
  eventListenersSchema,
} from "@grasp-os/shared/connect";
import type {
  EventListener,
  OutboxedConnectorEvent,
} from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  and,
  eq,
  inArray,
  isNull,
  lte,
  not,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { recordEventIf, recordEvents, recordEventsIf } from "./audit.ts";
import type { Connection } from "./connections.ts";
import { connections, connectorEvents, eventSources } from "./db/schema.ts";
import {
  declaredEventOf,
  declaredTypeSeparator,
  mayListenDeclared,
  pollDeclared,
} from "./declared-events.ts";
import { ownerErased } from "./erased-people.ts";
import {
  SourceError,
  maxWaitMs,
  readMaxItems,
  requestBudget,
} from "./event-kinds.ts";
import type {
  EventKind,
  GapAnswer,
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
import { accessTokenFor, pausedWait } from "./tokens.ts";

// Events connections report, which start workflows (core's
// workflows/connector-events.ts). Connect can't reach core, so core drives
// it, as it drains connect's audit outbox: every minute its clock
// sends the listeners, every App whose current version has an event
// trigger and a permission that lets it hear it (`syncEventSources`);
// connect listens exactly there, reads what changed at the sources that
// are due, and keeps the events it read in its outbox; core then takes
// them, delivers them, and settles them.
//
// Where connect listens is only ever what a listener's permission
// covers: the mailbox or drive the permission names, or the account's own
// for a permission on the whole connection; and on a personal connection
// only for its owner's Apps. Core sends only permissions that allow the
// event type's read action (`connectorEventActions`), and checks every
// event again as it delivers it, by the rule calls are authorized by.
//
// Every type's sources are read through one poll (`EventKind.poll`,
// shaped like MCP's `events/poll`: event-kinds.ts), from the cursor the
// last one left, or without one (`PollRequest.cursor`). Connect keeps each
// source's cursor, when it's due, its failures and the outbox; the poll
// only reads. A poll that answers `truncated` loses its cursor, as one
// whose cursor the provider no longer has does: it starts again without
// one (`PollAnswer`).
//
// Besides connect's own types, a release's connector's declared events
// (declared-events.ts), each polled in a fresh isolate of the connector,
// held to the event's read action as a call of it is, and its answer
// checked as outside input. A truncated answer of one that carries a
// fresh cursor keeps it, as a poll that succeeded, and the audit log
// records the possible gap. One that keeps saying more is waiting is
// polled again at once only `maxRepolls` times in a row.
//
// A sync starts polls only for `syncTimeMs`: connect's own types first,
// then declared events, at most `declaredPollsPerConnection` of one
// connection's. While a declared event's source is due, connect's own
// types take at most `ownShare` of the sync's reads and primes and
// `ownTimeMs` of its time, and declared events the rest: a slow connector
// never holds up connect's own types, nor do they keep declared events
// from being read; a side with nothing due leaves its share to the other.
// A source a sync doesn't reach stays due, and, due the longest, is read
// first by the next.
//
// Reads use the connection's token, which never leaves connect. A read
// stops once it has `readMaxItems` items (at most a page more); more waits
// for the next read (`hasMore`), which is due at once, so the next sync
// reads it: a sync reads each source that is due once. A source primed in
// a sync can be read in it too, so polled twice: from now, then on from
// the cursor that took. A read that fails, or whose result can't be kept,
// waits longer after each failure, up to an hour, or as long as the
// provider asks; a source that failed `failedLimit` times in a row is
// recorded in the audit log, and, when it was refused access (401, 403,
// 404), read only daily from then on. A source is read only while the
// outbox has room for all a read can find, so it never holds more than
// `outboxMax` events: the sources' cursors keep their place meanwhile,
// and nothing is lost. Events of a connection disconnected before core
// took them are never delivered, and are dropped. One sync sends at most
// `requestsPerSync` requests to providers, of every source together: once
// too few are left for another read, it stops, and the sources still due
// are read by the next.

/** Every event type connect reports, by type. */
const kinds: Readonly<Record<string, EventKind>> = {
  ...microsoftEventKinds,
  ...googleEventKinds,
};

/** Connect's own types whose sources are primed before they're read. */
const primedTypes = Object.entries(kinds).flatMap(([type, kind]) =>
  kind.primed ? [type] : []
);

/** A declared event's source, as SQL: its type has the separator. */
const declaredSql = sql`instr(${eventSources.type}, ${declaredTypeSeparator}) > 0`;

/**
 * An unprimed source of a type that is primed first, as SQL: one of
 * `primedTypes`, or any declared event's, which a poll from no cursor
 * answers from now.
 */
const unprimedSql =
  and(
    isNull(eventSources.cursor),
    or(inArray(eventSources.type, primedTypes), declaredSql)
  ) ?? sql`0`;

/** The type `type` names, if it is one of connect's own. */
const kindOf = (type: string): EventKind | undefined =>
  Object.hasOwn(kinds, type) ? kinds[type] : undefined;

/** The read action whose data an event of `type` carries. */
const actionOf = (type: string): string | undefined =>
  Object.entries(connectorEventActions).find(([name]) => name === type)?.[1];

/** Most pages one read goes through. */
const readMaxPages = 5;
/** How often a source is read, at most. */
export const pollIntervalMs = 60_000;
/**
 * Polls of a declared event in a row that said more was waiting
 * (`hasMore`) after which it is polled at the usual interval, not at
 * once, until one says nothing more is: a connector that always says so
 * would otherwise keep its source due at every sync, ahead of the rest.
 */
export const maxRepolls = 10;
/**
 * How long a sync goes on starting polls: it starts none after, and a
 * source it doesn't reach is read by the next sync, first, as it is due
 * the longest. A poll begun just before overruns it by its own bound
 * (declared-events.ts `pollTimeoutMs`, a provider request's own), well
 * inside the minute between core's syncs.
 */
export const syncTimeMs = 45_000;
/**
 * Polls of declared events of one connection one sync starts, at most,
 * priming and reading together: one connector's many sources never take
 * a whole sync from the others'.
 */
export const declaredPollsPerConnection = 5;
/**
 * The reads, and the primes, of a sync connect's own types take at most
 * while a declared event's source is due: the rest of `readsPerSync` and
 * `primesPerSync` is the declared events'.
 */
export const ownShare = 20;
/**
 * The time of a sync connect's own types take at most while a declared
 * event's source is due: the rest of `syncTimeMs` is the declared events'.
 */
export const ownTimeMs = 30_000;
/** How long a read holds its source, so no other reads it at once. */
const readLeaseMs = 2 * 60_000;
/** How long a source of a connection that isn't active waits. */
const inactiveWaitMs = 15 * 60_000;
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
/** Events the outbox holds before sources stop being read. */
export const outboxMax = 10_000;
/**
 * Failures in a row after which the audit log says a source is failing:
 * one refused access is read only daily from then on, any other goes on
 * being tried hourly.
 */
export const failedLimit = 10;
/** How long a source refused that often waits. */
const refusedWaitMs = 24 * 60 * 60_000;
/** The statuses that say the connection can't read the source. */
const refusedStatuses = new Set([401, 403, 404]);

/** The wait after `failures` failures in a row: a minute, doubling, to an hour. */
const backoffMs = (failures: number): number =>
  Math.min(60_000 * 2 ** Math.max(failures - 1, 0), maxWaitMs);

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

/** A source's key: its connection, type and resource. */
const keyOf = (connectionId: string, type: string, resource: string): string =>
  JSON.stringify([connectionId, type, resource]);

/** Whether `listener` may have connect listen on `connection` for one of its own `kind`. */
const mayListenFor = (
  listener: EventListener,
  kind: EventKind,
  connection: Connection
): boolean =>
  connection.serverKind === "native" &&
  connection.provider === kind.provider &&
  connection.server === kind.server &&
  (listener.resource === null
    ? kind.wholeConnection
    : kind.isResource(listener.resource));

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
type Polled = Extract<PollAnswer, { cursor: string }> | GapAnswer;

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
interface Listened {
  /** The read action whose data its events carry. */
  action: string;
  /** Whether its sources are primed before they're read (`EventKind.primed`). */
  primed: boolean;
  /**
   * Whether it is a connector's declared event, polled in its isolate: one
   * that keeps saying more is waiting is polled again at once only
   * `maxRepolls` times in a row.
   */
  declared: boolean;
  /** Whether `listener` may have connect listen for it on `connection`, as the type says. */
  mayListen: (listener: EventListener, connection: Connection) => boolean;
  /** Polls `source`, counted against the sync's `budget`. */
  poll: (
    env: Env,
    source: EventSource,
    connection: Connection,
    budget: RequestBudget
  ) => Promise<PollAnswer | GapAnswer>;
}

/** How connect listens for `type`, if it does: one of its own, or a declared event. */
const listenedOf = (type: string): Listened | undefined => {
  const kind = kindOf(type);
  if (kind !== undefined) {
    return {
      action: actionOf(type) ?? "",
      primed: kind.primed,
      declared: false,
      mayListen: (listener, connection) =>
        mayListenFor(listener, kind, connection),
      poll: async (env, source, connection, budget) => {
        // The token may be refreshed: a request of its own.
        budget.spend();
        const access = {
          token: await accessTokenFor(env, connection.id),
          budget,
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
  return event === undefined
    ? undefined
    : {
        action: event.declared.action,
        primed: true,
        declared: true,
        mayListen: (listener, connection) =>
          mayListenDeclared(listener, event, connection),
        poll: async (env, source, connection, budget) =>
          await pollDeclared(
            env,
            event,
            pollRequestOf(source),
            connection,
            budget
          ),
      };
};

/**
 * Whether `listener` may have connect listen on `connection` for its
 * type: one not disconnected, shared or its own, as the type says.
 */
const mayListen = (
  listener: EventListener,
  listened: Listened,
  connection: Connection | undefined
): connection is Connection =>
  connection !== undefined &&
  connection.status !== "disconnected" &&
  (connection.scope === "shared" ||
    connection.ownerUserId === listener.owner) &&
  listened.mayListen(listener, connection);

/**
 * `column IN (...ids)`, the IDs bound as one JSON parameter however many
 * there are: D1 binds at most 100 to a statement.
 */
const among = (column: SQLiteColumn, ids: readonly string[]): SQL =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/** The connections `ids` name. */
const connectionsOf = async (
  db: D1Database,
  ids: readonly string[]
): Promise<Map<string, Connection>> => {
  const rows = await drizzle(db)
    .select()
    .from(connections)
    .where(among(connections.id, ids));
  return new Map(rows.map((row) => [row.id, row]));
};

type SourceKey = Pick<EventSource, "connectionId" | "type" | "resource">;

/** What the audit log says of a source: its connection, type and resource. */
const sourceEntry = (
  action:
    | "connection.events.started"
    | "connection.events.stopped"
    | "connection.events.refused"
    | "connection.events.failed"
    | "connection.events.primed_late"
    | "connection.events.truncated",
  { connectionId, type, resource }: SourceKey,
  detail: Record<string, number> = {}
): AuditEntry => ({
  actor: { type: "system" },
  action,
  target: { type: "connection", id: connectionId },
  detail: { type, ...(resource === "" ? {} : { resource }), ...detail },
});

/**
 * Starts listening where the listeners want it and connect doesn't yet,
 * and stops where no listener is left, each recorded in the audit log
 * exactly when it happens.
 */
const reconcile = async (
  env: Env,
  listeners: readonly EventListener[]
): Promise<void> => {
  const db = drizzle(env.DB);
  const found = await connectionsOf(env.DB, [
    ...new Set(listeners.map(({ connection }) => connection)),
  ]);
  const wanted = new Map<string, SourceKey>();
  for (const listener of listeners) {
    const listened = listenedOf(listener.type);
    const connection = found.get(listener.connection);
    if (listened !== undefined && mayListen(listener, listened, connection)) {
      const resource = listener.resource ?? "";
      wanted.set(keyOf(connection.id, listener.type, resource), {
        connectionId: connection.id,
        type: listener.type,
        resource,
      });
    }
  }
  const existing = await db.select().from(eventSources);
  const kept = new Set<string>();
  for (const source of existing) {
    const key = keyOf(source.connectionId, source.type, source.resource);
    if (wanted.has(key)) {
      kept.add(key);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one change at a time, each audited
    await recordEventIf(
      env,
      sourceEntry("connection.events.stopped", source),
      { from: eventSources, where: eq(eventSources.id, source.id) },
      [db.delete(eventSources).where(eq(eventSources.id, source.id))]
    );
  }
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
      sourceEntry("connection.events.started", source),
      {
        from: connections,
        // Nowhere for a connection whose owner's erasure began.
        where:
          and(
            eq(connections.id, source.connectionId),
            notExists(db.select().from(eventSources).where(same)),
            sql`NOT ${ownerErased(source.connectionId)}`
          ) ?? sql`0`,
      },
      // Under the same condition in its own statement: the event's
      // condition gates only the event, and a connection whose owner's
      // erasure began starts listening nowhere (person-erasure.ts).
      [
        db
          .insert(eventSources)
          .select(
            sql`SELECT ${crypto.randomUUID()}, ${source.connectionId},
              ${source.type}, ${source.resource}, NULL, ${now.getTime()}, 0,
              NULL, NULL, ${now.getTime()}, ${now.getTime()}, 0, 0
              WHERE NOT ${ownerErased(source.connectionId)}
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
};

/**
 * Takes the source for one read: moves its next read past the lease, only
 * if no one else did first. Whether it was taken.
 */
const takeSource = async (
  db: D1Database,
  source: EventSource,
  now: number
): Promise<boolean> => {
  const taken = await drizzle(db)
    .update(eventSources)
    .set({ pollAt: new Date(now + readLeaseMs) })
    .where(
      and(
        eq(eventSources.id, source.id),
        eq(eventSources.pollAt, source.pollAt)
      )
    )
    .returning({ id: eventSources.id });
  return taken.length > 0;
};

/**
 * Polls `source` as its type does, counted against the sync's budget. A
 * `truncated` answer with no fresh cursor is thrown as a cursor the
 * provider no longer has is (`SourceError.resync`), so the two are taken
 * alike: the source loses its cursor, and its next poll has none. One
 * with a fresh cursor is a poll that succeeded (`PollAnswer`).
 */
const pollSource = async (
  env: Env,
  listened: Listened,
  source: EventSource,
  connection: Connection,
  budget: RequestBudget
): Promise<Polled> => {
  const answer = await listened.poll(env, source, connection, budget);
  if (answer.cursor === null) {
    throw new SourceError(
      answer.reason ?? "The poll can't read on from the source's cursor",
      { resync: true }
    );
  }
  return answer;
};

/** Longest ID an event takes (core's `connectorEventSchema`). */
const eventIdMaxLength = 200;

/**
 * The ID `event` is delivered under: the provider's ID of the item, or,
 * when that is longer than an event's ID may be, its hash. Either is the
 * same for the same item read again, which is all the ID is for (the
 * outbox's key, core's trigger key, the audit log's provenance); the
 * payload of connect's own types carries the provider's ID in full
 * whichever it is. A declared event's ID is never hashed: its poll is
 * refused for one that is too long or looks hashed (declared-events.ts).
 */
const eventIdOf = async ({ id }: ReadEvent): Promise<string> =>
  id.length <= eventIdMaxLength ? id : `sha256:${await sha256Hex(id)}`;

/**
 * What a read found, kept: the events in the outbox, where to read on
 * from and when, in one batch with its audit events, one per hundred
 * events, so each names every item it read.
 *
 * `read_at` moves only with a read that reached the end of what the
 * provider had: a read that stopped with more to come leaves it, so the
 * reads that take the rest still count as new what arrived since the last
 * one that caught up (`newSince`), however long ago that was. An item
 * read twice meanwhile is the same event (the outbox's key, and core's).
 *
 * A declared event's read whose cursor was truncated records its gap in
 * the same batch, once for a run of such reads: as the first of them is
 * kept. One that says more is waiting is due at once only `maxRepolls`
 * times in a row.
 *
 * Nothing is kept, nor recorded, for a source no longer listened to: one
 * that a sync stopped while this read was out.
 */
const keepRead = async (
  env: Env,
  source: EventSource,
  connection: Connection,
  listened: Listened,
  found: Polled,
  readAt: Date
): Promise<number> => {
  const db = drizzle(env.DB);
  const { action } = listened;
  const events = await Promise.all(
    found.events.map(async (event) => ({
      id: await eventIdOf(event),
      payload: event.payload,
      stamp: event.stamp,
    }))
  );
  const done = new Date();
  const atOnce =
    found.hasMore && !(listened.declared && source.repolls >= maxRepolls);
  const update = db
    .update(eventSources)
    .set({
      cursor: found.cursor,
      failures: 0,
      ...(found.hasMore ? {} : { readAt }),
      pollAt: new Date(done.getTime() + (atOnce ? 0 : pollIntervalMs)),
      ...(listened.declared
        ? {
            repolls: found.hasMore
              ? Math.min(source.repolls + 1, maxRepolls)
              : 0,
            truncated: found.truncated === true,
          }
        : {}),
      updatedAt: done,
    })
    .where(sameCursor(source));
  // Never for a connection whose owner's erasure began: a read that was
  // out as it began keeps nothing of theirs after it (person-erasure.ts).
  const inserts: BatchItem<"sqlite">[] = events.map((event) =>
    db
      .insert(connectorEvents)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${JSON.stringify([source.id, event.id])},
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
          0, ${done.getTime()}, ${done.getTime()}
          WHERE NOT ${ownerErased(connection.id)}
            AND EXISTS (SELECT 1 FROM ${eventSources} WHERE ${eventSources.id} = ${source.id})`
      )
      .onConflictDoNothing()
  );
  const entries: AuditEntry[] =
    found.truncated === true && !source.truncated
      ? [sourceEntry("connection.events.truncated", source)]
      : [];
  for (let at = 0; at < events.length; at += auditProvenanceMaxItems) {
    const group = events.slice(at, at + auditProvenanceMaxItems);
    entries.push({
      actor: { type: "system" },
      action: "connection.events.read",
      target: { type: "connection", id: connection.id },
      provenance: group.map(({ id }) => id),
      detail: {
        type: source.type,
        ...(source.resource === "" ? {} : { resource: source.resource }),
        count: group.length,
      },
    });
  }
  const [first, ...rest] = entries.map((entry, at) => ({
    entry,
    from: eventSources,
    where: eq(eventSources.id, source.id),
    // After every event's condition, which the update could change.
    writes: at === entries.length - 1 ? [...inserts, update] : [],
  }));
  if (first === undefined) {
    await update;
    return 0;
  }
  const [kept = false] = await recordEventsIf(env, [first, ...rest]);
  return kept ? events.length : 0;
};

/**
 * Puts off a source whose connection is paused (`connect.rate_limited`)
 * until the pause ends, with no failure counted: its vendor asked every
 * caller to wait, not this source alone. Whether it was paused.
 */
const waitedOutPause = async (
  env: Env,
  source: EventSource,
  error: unknown
): Promise<boolean> => {
  const paused = pausedWait(error);
  if (paused === undefined) {
    return false;
  }
  await drizzle(env.DB)
    .update(eventSources)
    .set({ pollAt: new Date(Date.now() + paused.retryAfterMs) })
    .where(sameCursor(source));
  return true;
};

/**
 * A read that failed, or whose result couldn't be kept: the source waits
 * longer, or as long as the provider asked, and starts over when its
 * cursor is gone (from its last read, where the provider can). Its
 * `failedLimit`th failure in a row is recorded in the audit log, once: as
 * refused when the provider refused access, and the source is read only
 * daily for as long as it is; as failed for any other reason, and it goes
 * on being tried. Recorded only if the failure is counted: a read that
 * outlived its lease, its source read on by another sync since, counts
 * nothing (`sameCursor`) and so records nothing.
 */
const failRead = async (
  env: Env,
  source: EventSource,
  error: unknown,
  maxWait = maxWaitMs
): Promise<void> => {
  const db = drizzle(env.DB);
  const failures = source.failures + 1;
  const sourceError = error instanceof SourceError ? error : undefined;
  const refused =
    sourceError?.status !== undefined &&
    refusedStatuses.has(sourceError.status) &&
    failures >= failedLimit;
  // The provider's own wait as it gave it; only a computed one is capped.
  let wait =
    sourceError?.retryAfterMs ?? Math.min(backoffMs(failures), maxWait);
  if (refused) {
    wait = refusedWaitMs;
  }
  log.warn("events.read_failed", {
    type: source.type,
    failures,
    ...(sourceError?.status === undefined
      ? {}
      : { status: sourceError.status }),
    ...errorFields(error),
  });
  const update = db
    .update(eventSources)
    .set({
      failures,
      pollAt: new Date(Date.now() + wait),
      ...(sourceError?.resync === true
        ? { cursor: null, lostAt: new Date() }
        : {}),
      // A failure ends a run of truncated polls: the next gap is recorded.
      truncated: false,
      updatedAt: new Date(),
    })
    .where(sameCursor(source));
  if (failures === failedLimit) {
    await recordEventIf(
      env,
      sourceEntry(
        refused ? "connection.events.refused" : "connection.events.failed",
        source,
        {
          ...(sourceError?.status === undefined
            ? {}
            : { status: sourceError.status }),
          failures,
        }
      ),
      { from: eventSources, where: sameCursor(source) ?? sql`0` },
      [update]
    );
    return;
  }
  await update;
};

/**
 * Reads one source that is due, and keeps what it found, if the outbox
 * has `room` for it: how many events it kept, or `null` when it had no
 * room (the source is left as it was, due, for a later sync). `polling`
 * is called once it is taken, as its poll starts.
 */
const readSource = async (
  env: Env,
  source: EventSource,
  connection: Connection,
  room: number,
  budget: RequestBudget,
  polling: () => void
): Promise<number | null> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const listened = listenedOf(source.type);
  // An unprimed source is primed first (`primeSources`), and read once
  // it has a position; `readDue` never picks one.
  if (listened?.primed === true && source.cursor === null) {
    return 0;
  }
  if (listened === undefined || connection.status !== "active") {
    await db
      .update(eventSources)
      .set({ pollAt: new Date(now + inactiveWaitMs) })
      .where(eq(eventSources.id, source.id));
    return 0;
  }
  if (!(await takeSource(env.DB, source, now))) {
    return 0;
  }
  polling();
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
    return await keepRead(
      env,
      source,
      connection,
      listened,
      found,
      new Date(now)
    );
  } catch (error) {
    if (error instanceof SourceError && error.spent) {
      // Not the source's failure: read again by the next sync.
      await db
        .update(eventSources)
        .set({ pollAt: source.pollAt })
        .where(eq(eventSources.id, source.id));
      return null;
    }
    if (await waitedOutPause(env, source, error)) {
      return 0;
    }
    await failRead(env, source, error);
    return 0;
  }
};

/** Most sources one sync primes. */
const primesPerSync = 25;

/** What one sync has done: its requests left, and the polls it started. */
interface SyncRun {
  budget: RequestBudget;
  /** Polls of declared events it started, by connection. */
  declaredPolls: Map<string, number>;
  /** Sources it primed. */
  primed: number;
  /** Sources it read. */
  reads: number;
}

/**
 * One part of a sync: connect's own types' sources, or declared events',
 * and how far the sync may have gone when it stops starting polls: until
 * when, and how many reads and primes in all.
 */
interface SyncPart {
  declared: boolean;
  until: number;
  reads: number;
  primes: number;
}

/**
 * Whether `run` may still poll `source` of `listened`, as far as its
 * connection goes: always one of connect's own types; a declared event's
 * only while its connection has polls left in the sync.
 */
const hasPollsLeft = (
  run: SyncRun,
  source: EventSource,
  listened: Listened | undefined
): boolean =>
  listened?.declared !== true ||
  (run.declaredPolls.get(source.connectionId) ?? 0) <
    declaredPollsPerConnection;

/** Counts a poll of `source` that started, against its connection's. */
const countPoll = (
  run: SyncRun,
  source: EventSource,
  listened: Listened | undefined
): void => {
  if (listened?.declared === true) {
    run.declaredPolls.set(
      source.connectionId,
      (run.declaredPolls.get(source.connectionId) ?? 0) + 1
    );
  }
};

/**
 * Of the sources `where` names, only the longest due
 * `declaredPollsPerConnection` of each connection, as SQL: what one sync
 * may poll of a connection's declared events, so a connection with many
 * fills none of the rows a sync looks at with what it won't poll.
 */
const firstOfEach = (where: SQL | undefined): SQL =>
  sql`${eventSources.id} IN (SELECT id FROM (SELECT ${eventSources.id} AS id, row_number() OVER (PARTITION BY ${eventSources.connectionId} ORDER BY ${eventSources.pollAt}) AS place FROM ${eventSources} WHERE ${where ?? sql`1`}) WHERE place <= ${declaredPollsPerConnection})`;

/** Whether a declared event's source is due, as of `now`. */
const declaredDue = async (db: D1Database, now: number): Promise<boolean> => {
  const [due] = await drizzle(db)
    .select({ id: eventSources.id })
    .from(eventSources)
    .where(and(declaredSql, lte(eventSources.pollAt, new Date(now))))
    .limit(1);
  return due !== undefined;
};

/**
 * The longest a source waits to be primed again after a failure that
 * isn't a refusal: the provider can't replay what arrives before its
 * position is taken, so priming is tried again soon.
 */
export const primeMaxWaitMs = 5 * 60_000;

/**
 * Takes where each new source of a type that reads on from a position
 * (`EventKind.primed`) stands now, as its first cursor, by a poll from now
 * (`cursor: null`, which answers no events): a request each,
 * on top of the reads, and before them, so it marks when the source
 * started however late its first read comes. The longest due first,
 * each under the same lease as a read, so two syncs never prime one
 * source at once.
 *
 * Such a provider can't replay what arrived before its position was
 * taken. So a prime that fails is tried again after at most
 * `primeMaxWaitMs` (a refusal still waits daily, as a read does), and one
 * that succeeds after failing records the gap, how long the source went
 * without a position, as `connection.events.primed_late`. A failing
 * source never holds up the others, and reads nothing meanwhile.
 *
 * The sources of `part`, connect's own types' or declared events', while
 * the part has time and primes left.
 */
const primeSources = async (
  env: Env,
  run: SyncRun,
  part: SyncPart
): Promise<void> => {
  const { budget } = run;
  const db = drizzle(env.DB);
  const left = part.primes - run.primed;
  if (left <= 0 || Date.now() >= part.until) {
    return;
  }
  const unprimed = and(
    unprimedSql,
    part.declared ? declaredSql : not(declaredSql),
    lte(eventSources.pollAt, new Date())
  );
  const due = await db
    .select({ source: eventSources, connection: connections })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .where(
      and(
        unprimed,
        eq(connections.status, "active"),
        part.declared ? firstOfEach(unprimed) : undefined
      )
    )
    .orderBy(eventSources.pollAt)
    .limit(left);
  for (const { source, connection } of due) {
    if (run.primed >= part.primes || Date.now() >= part.until) {
      return;
    }
    const listened = listenedOf(source.type);
    const now = Date.now();
    if (
      listened?.primed !== true ||
      budget.left < 1 ||
      !hasPollsLeft(run, source, listened) ||
      // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
      !(await takeSource(env.DB, source, now))
    ) {
      continue;
    }
    countPoll(run, source, listened);
    run.primed += 1;
    try {
      // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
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
          failures: 0,
          lostAt: null,
          // A cursor from now begins anew: the next gap is recorded.
          truncated: false,
          pollAt: new Date(now),
          updatedAt: new Date(),
        })
        .where(sameCursor(source));
      if (source.failures === 0) {
        // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
        await primed;
        continue;
      }
      // Since it lost its cursor, or, never primed, since it started.
      const since = (source.lostAt ?? source.createdAt).getTime();
      // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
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
        // oxlint-disable-next-line no-await-in-loop -- once, then stop
        await db
          .update(eventSources)
          .set({ pollAt: source.pollAt })
          .where(eq(eventSources.id, source.id));
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
      if (await waitedOutPause(env, source, error)) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
      await failRead(env, source, error, primeMaxWaitMs);
    }
  }
};

/**
 * A read's events at most: `readMaxItems` items and a page past them, of
 * no more than 50 (the page size connect asks providers for); a Gmail
 * read takes exactly `readMaxItems` at most. A read that still found
 * more than the room left would keep nothing (`readSource`).
 */
const eventsPerRead = readMaxItems + 50;

/** The events the outbox holds, up to `outboxMax`. */
const outboxHeld = async (db: D1Database): Promise<number> => {
  const row = await db
    .prepare(
      "SELECT count(*) AS held FROM (SELECT 1 FROM connector_events LIMIT ?)"
    )
    .bind(outboxMax)
    .first<{ held: number }>();
  return row?.held ?? 0;
};

/**
 * Sources looked at for one sync's reads: more than it reads, so a source
 * another sync holds, or one of a connection past its polls, doesn't keep
 * the rest out of it.
 */
const dueLooked = 4 * readsPerSync;

/**
 * Reads the due sources of `part`, connect's own types' or declared
 * events', the longest due first, while the part has time and reads left;
 * each only while the outbox has room for all a read can find, so it
 * never holds more than `outboxMax`, and while the sync's request budget
 * lasts. Only a read that starts counts.
 */
const readDue = async (
  env: Env,
  run: SyncRun,
  part: SyncPart
): Promise<void> => {
  const { budget } = run;
  if (run.reads >= part.reads || Date.now() >= part.until) {
    return;
  }
  let room = outboxMax - (await outboxHeld(env.DB));
  const dueOf = and(
    lte(eventSources.pollAt, new Date()),
    not(unprimedSql),
    part.declared ? declaredSql : not(declaredSql)
  );
  const due = await drizzle(env.DB)
    .select({ source: eventSources, connection: connections })
    .from(eventSources)
    .innerJoin(connections, eq(connections.id, eventSources.connectionId))
    .where(and(dueOf, part.declared ? firstOfEach(dueOf) : undefined))
    .orderBy(eventSources.pollAt)
    .limit(dueLooked);
  for (const { source, connection } of due) {
    if (run.reads >= part.reads) {
      return;
    }
    if (Date.now() >= part.until) {
      log.info("events.time_spent", { reads: run.reads });
      return;
    }
    const listened = listenedOf(source.type);
    if (!hasPollsLeft(run, source, listened)) {
      continue;
    }
    if (room < eventsPerRead) {
      log.warn("events.outbox_full", { room });
      return;
    }
    if (budget.left < requestsPerRead) {
      log.info("events.budget_spent", { left: budget.left });
      return;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- sources in turn, bounded
      const kept = await readSource(
        env,
        source,
        connection,
        room,
        budget,
        () => {
          run.reads += 1;
          countPoll(run, source, listened);
        }
      );
      if (kept === null) {
        log.warn("events.read_stopped", { room, left: budget.left });
        return;
      }
      room -= kept;
    } catch (error) {
      log.error("events.source_failed", {
        type: source.type,
        ...errorFields(error),
      });
    }
  }
};

/**
 * Drops the events of connections that were disconnected (or no longer
 * exist) before core took them, recorded in the audit log, one event per
 * connection. Core never gets them meanwhile (`takeConnectorEvents`).
 */
const dropDisconnected = async (env: Env): Promise<void> => {
  const db = drizzle(env.DB);
  const gone = await db
    .select({
      connectionId: connectorEvents.connectionId,
      count: sql<number>`count(*)`,
    })
    .from(connectorEvents)
    .leftJoin(connections, eq(connections.id, connectorEvents.connectionId))
    .where(
      sql`${connections.id} IS NULL OR ${connections.status} = 'disconnected'`
    )
    .groupBy(connectorEvents.connectionId);
  for (const { connectionId, count } of gone) {
    // oxlint-disable-next-line no-await-in-loop -- one connection at a time, each audited
    await recordEvents(
      env,
      [
        {
          actor: { type: "system" },
          action: "connection.events.dropped",
          target: { type: "connection", id: connectionId },
          detail: { reason: "disconnected", count },
        },
      ],
      [
        db
          .delete(connectorEvents)
          .where(eq(connectorEvents.connectionId, connectionId)),
      ]
    );
  }
};

/** `ConnectApi.syncEventSources`. */
export const syncEventSources = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const listeners = connectErrors.parse(
    "connect.invalid",
    eventListenersSchema,
    request
  );
  await reconcile(env, listeners);
  await dropDisconnected(env);
  const run: SyncRun = {
    budget: requestBudget(requestsPerSync),
    declaredPolls: new Map(),
    primed: 0,
    reads: 0,
  };
  const startedAt = Date.now();
  // Connect's own types first, declared events after: a slow connector
  // only takes what time is left. While a declared event's source is
  // due, connect's own types leave it its share.
  const shared = await declaredDue(env.DB, startedAt);
  const own: SyncPart = {
    declared: false,
    until: startedAt + (shared ? ownTimeMs : syncTimeMs),
    reads: shared ? ownShare : readsPerSync,
    primes: shared ? ownShare : primesPerSync,
  };
  const declared: SyncPart = {
    declared: true,
    until: startedAt + syncTimeMs,
    reads: readsPerSync,
    primes: primesPerSync,
  };
  await primeSources(env, run, own);
  await readDue(env, run, own);
  await primeSources(env, run, declared);
  await readDue(env, run, declared);
};

/**
 * `ConnectApi.takeConnectorEvents`: the oldest due, in order, of active
 * connections only: a disconnected connection's events never start a run.
 */
export const takeConnectorEvents = async (
  env: Env
): Promise<OutboxedConnectorEvent[]> =>
  await drizzle(env.DB)
    .select({ id: connectorEvents.id, event: connectorEvents.event })
    .from(connectorEvents)
    .innerJoin(connections, eq(connections.id, connectorEvents.connectionId))
    .where(
      and(
        lte(connectorEvents.retryAt, new Date()),
        eq(connections.status, "active")
      )
    )
    .orderBy(connectorEvents.retryAt)
    .limit(connectorEventsTakeMax);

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

/** The outboxed events `ids` name, with their attempts so far. */
const outboxedRows = async (db: D1Database, ids: readonly string[]) =>
  ids.length === 0
    ? []
    : await drizzle(db)
        .select({
          id: connectorEvents.id,
          event: connectorEvents.event,
          attempts: connectorEvents.attempts,
        })
        .from(connectorEvents)
        .where(among(connectorEvents.id, ids));

/**
 * `ConnectApi.ackConnectorEvents`: removes the events done, and has each
 * that failed wait before it is taken again, longer after each attempt,
 * up to an hour: a workflow at its hourly limit, say, gets it later. One
 * that failed `maxDeliveryAttempts` times, or that core will never take
 * (`rejected`), is dropped, and the audit log says so, so it doesn't hold
 * its place in the outbox for ever.
 */
export const ackConnectorEvents = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { done, failed, rejected } = connectErrors.parse(
    "connect.invalid",
    connectorEventsAckSchema,
    request
  );
  const db = drizzle(env.DB);
  const now = Date.now();
  const statements: BatchItem<"sqlite">[] = [];
  const dropped: AuditEntry[] = [];
  const remove = (ids: readonly string[]): void => {
    if (ids.length > 0) {
      statements.push(
        db.delete(connectorEvents).where(among(connectorEvents.id, ids))
      );
    }
  };
  remove(done);
  const refusedRows = await outboxedRows(env.DB, rejected);
  for (const { event } of refusedRows) {
    dropped.push(droppedEntry(event, { reason: "invalid" }));
  }
  remove(refusedRows.map(({ id }) => id));
  const failedRows = await outboxedRows(env.DB, failed);
  const last = failedRows.filter(
    ({ attempts }) => attempts + 1 >= maxDeliveryAttempts
  );
  for (const { event, attempts } of last) {
    log.error("events.dropped", { attempts: attempts + 1 });
    dropped.push(droppedEntry(event, { attempts: attempts + 1 }));
  }
  remove(last.map(({ id }) => id));
  const retried = failedRows
    .filter(({ attempts }) => attempts + 1 < maxDeliveryAttempts)
    .map(({ id }) => id);
  if (retried.length > 0) {
    statements.push(
      db
        .update(connectorEvents)
        .set({
          attempts: sql`${connectorEvents.attempts} + 1`,
          retryAt: sql`${now} + min(60000 * (1 << min(${connectorEvents.attempts}, 6)), ${maxWaitMs})`,
        })
        .where(among(connectorEvents.id, retried))
    );
  }
  const [firstDropped, ...moreDropped] = dropped;
  if (firstDropped !== undefined) {
    await recordEvents(env, [firstDropped, ...moreDropped], statements);
    return;
  }
  const [first, ...rest] = statements;
  if (first !== undefined) {
    await db.batch([first, ...rest]);
  }
};

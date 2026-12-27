import type { AuditEntry } from "@grasp-os/shared/audit";
import type { OwnEventType } from "@grasp-os/shared/connect";
import type { SourceEventDetail } from "@grasp-os/shared/notifications";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { recordEventIf } from "../audit.ts";
import { connectorEvents, eventSources } from "../db/schema.ts";
import type { SourceConsumer } from "../db/schema.ts";
import { brainMayRead } from "../sync/brain-places.ts";
import type { BrainAt } from "../sync/brain-places.ts";
import { eraseIndexOf } from "../sync/declared-syncs.ts";
import { declaredSyncTypes } from "./declared-events.ts";
import { declaredTypeSeparator } from "./declared-types.ts";
import type { EventKind, EventSource } from "./event-kinds.ts";
import { googleEventKinds } from "./google-events.ts";
import { microsoftEventKinds } from "./graph-events.ts";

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
// Each step has its own file: which sources there are
// (event-listening.ts, and sync/brain-sources.ts for the Brain's), reading
// them (event-polling.ts), and what core takes and settles
// (event-outbox.ts). This one holds what they share: how a source is
// named and read, how its events are told apart in the outbox, and
// stopping one.

/**
 * Every event type connect reports itself, by type: exactly the release's
 * own types (`ownEventTypes`) but any a connector declares, each of which
 * the web words in the page's language.
 */
export const kinds: Readonly<Record<string, EventKind>> = {
  ...microsoftEventKinds,
  ...googleEventKinds,
} satisfies Readonly<
  Record<Exclude<OwnEventType, `${string}/${string}`>, EventKind>
>;

/** That a source's type is a declared sync's, as SQL. */
export const isSyncSql = (): SQL =>
  sql`${eventSources.type} IN (SELECT value FROM json_each(${JSON.stringify(declaredSyncTypes())}))`;

/** The source an outboxed event was read from, as SQL: its key's first item. */
export const sourceOfEventSql = sql<string>`json_extract(${connectorEvents.key}, '$[0]')`;

/**
 * That an outboxed event is `consumer`'s, as SQL: read by a source of the
 * Brain's, or, for the workflows, by any other, or by a source that ended
 * since (one of connect's own types leaves its events behind; a sync's,
 * the Brain's every one, go with it: `stopSource`). A source's consumer
 * is fixed when it starts, so an event is never in both lanes, nor moves.
 */
export const laneOf = (consumer: SourceConsumer): SQL => {
  const brain = sql`EXISTS (SELECT 1 FROM ${eventSources}
    WHERE ${eventSources.id} = ${sourceOfEventSql}
      AND ${eventSources.consumer} = 'brain')`;
  return consumer === "brain" ? brain : sql`NOT ${brain}`;
};

/** The type `type` names, if it is one of connect's own. */
export const kindOf = (type: string): EventKind | undefined =>
  Object.hasOwn(kinds, type) ? kinds[type] : undefined;

/**
 * Whether a source of `type` may have a sync index (sync/sync-index.ts): any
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

/** How long a read holds its source, so no other reads it at once. */
export const readLeaseMs = 2 * 60_000;

/**
 * Failures in a row after which the audit log says a source is failing:
 * one refused access is read only daily from then on, any other goes on
 * being tried hourly.
 */
export const failedLimit = 10;

/**
 * That `source`'s cursor is still the one it was read with, as SQL: every
 * write of a cursor is conditional on it, so a sync never clears or
 * replaces a position another one saved since.
 */
export const sameCursor = (source: EventSource) =>
  and(
    eq(eventSources.id, source.id),
    source.cursor === null
      ? isNull(eventSources.cursor)
      : eq(eventSources.cursor, source.cursor)
  );

/** A source's key: its connection, type and resource. */
export const keyOf = (
  connectionId: string,
  type: string,
  resource: string
): string => JSON.stringify([connectionId, type, resource]);

/**
 * `column IN (...ids)`, the IDs bound as one JSON parameter however many
 * there are: D1 binds at most 100 to a statement.
 */
export const among = (column: SQLiteColumn, ids: readonly string[]): SQL =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

export type SourceKey = Pick<EventSource, "connectionId" | "type" | "resource">;

/**
 * What the audit log says of a source: its connection, type and resource,
 * and whose it is (`SourceEventDetail.consumer`), always named: core
 * tells no trigger's owner of a source of the Brain's.
 */
export const sourceEntry = (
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
      consumer,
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
 * 2. Erases its index for it (sync/declared-syncs.ts `eraseIndexOf`), which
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
export const stopSource = async (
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

/**
 * That `consumer` may read a source at `at` now, as SQL: for the Brain,
 * its rule (`brainMayRead`); a workflow's listener says its own.
 */
export const consumerMayRead = (consumer: SourceConsumer, at: BrainAt): SQL =>
  consumer === "brain" ? brainMayRead(at) : sql`1`;

/** Where `source` is, as values, for `consumerMayRead`. */
export const atOf = ({ connectionId, type, resource }: SourceKey): BrainAt => ({
  connectionId,
  type,
  resource,
});

/** Where the source of a row of `event_sources` is, as SQL. */
export const sourceAtSql: BrainAt = {
  connectionId: eventSources.connectionId,
  type: eventSources.type,
  resource: eventSources.resource,
};

/** Whether a read holds the source now (`takeSource`), rather than it waiting for its turn. */
export const heldSql = (now: number): SQL =>
  sql`(${eventSources.leasedUntil} IS NOT NULL
    AND ${eventSources.leasedUntil} = ${eventSources.pollAt}
    AND ${eventSources.leasedUntil} > ${now})`;

/**
 * Gives a source back its place once a listing finished (`lost_at`),
 * unless it lost it again after `at`, when the listing's last page was
 * kept: a later loss lists again.
 */
export const foundAgain = (at: number): { lostAt: SQL } => ({
  lostAt: sql`CASE WHEN ${eventSources.lostAt} <= ${at} THEN NULL ELSE ${eventSources.lostAt} END`,
});

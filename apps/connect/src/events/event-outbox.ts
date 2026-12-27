import type { AuditEntry } from "@grasp-os/shared/audit";
import { connectErrors } from "@grasp-os/shared/connect";
import {
  connectorEventDayMs,
  connectorEventsAckSchema,
  connectorEventsTakeMax,
} from "@grasp-os/shared/connector-events";
import type { OutboxedConnectorEvent } from "@grasp-os/shared/connector-events";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, isNotNull, isNull, lte, not, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { oneRow, recordEventIf, recordEventsIf } from "../audit.ts";
import type { GuardedChange } from "../audit.ts";
import { connections, connectorEvents, eventSources } from "../db/schema.ts";
import type { SourceConsumer } from "../db/schema.ts";
import { connectionOwnerErased } from "../erasure/erased-people.ts";
import { brainMayRead } from "../sync/brain-places.ts";
import {
  commitTakenPage,
  discardPage,
  pageOfEvent,
  pagePartsMax,
} from "../sync/declared-syncs.ts";
import type { CommitOutcome } from "../sync/sync-index.ts";
import { maxWaitMs, readMaxItems } from "./event-kinds.ts";
import type { EventSource } from "./event-kinds.ts";
import {
  among,
  failedLimit,
  foundAgain,
  isSyncSql,
  laneOf,
  sourceAtSql,
} from "./event-sources.ts";

// The outbox of events connect read, which core takes, delivers and
// settles (event-sources.ts says where that stands in the whole).
//
// A source is read only while the outbox has room for all a read can
// find, so it never holds more than `outboxMax` events whose triggers
// haven't started: the sources' cursors keep their place meanwhile, and
// nothing is lost. Events core put off after starting their triggers
// (`triggered_at`, their routing to waiting runs waiting for its share)
// don't count: core drops each a day after it was read at most, so they
// are bounded by what core takes a minute, `connectorEventsTakeMax`, over
// that day (144,000), and one connection whose events many runs wait for
// never stops reading for every source. Events of a connection
// disconnected before core took them are never delivered, and are
// dropped.

/** Events the outbox holds, whose triggers haven't started, before sources stop being read. */
export const outboxMax = 10_000;

/**
 * A read's events at most: `readMaxItems` items and a page past them, of
 * no more than 50 (the page size connect asks providers for); a Gmail
 * read takes exactly `readMaxItems` at most. A read that still found
 * more than the room left would keep nothing (`readSource`). A sync's
 * page takes at most `pagePartsMax`, fewer, so one is never read and
 * staged for nothing.
 */
export const eventsPerRead = Math.max(readMaxItems + 50, pagePartsMax);

/**
 * What the outbox holds of `consumer`'s lane (`laneOf`) whose triggers
 * haven't started, up to `outboxMax`: the room a read needs. Those core
 * put off (`triggered_at`) don't count: they leave within a day, dropped
 * by core, and one busy connection's waits never stop reading for every
 * source.
 */
export const outboxHeld = async (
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
 * Drops the events of `consumer`'s lane (`laneOf`) of connections that
 * were disconnected (or no longer exist) before its consumer took them,
 * recorded in the audit log, one event per connection. Its consumer never
 * gets them meanwhile (`takeConnectorEvents`, `takeBrainPages`). Each connection's events go in one
 * batch with their event, which is recorded only if any are still there
 * and counts them in the same transaction: of two drops at once, one
 * records it, with the count it removed.
 */
export const dropDisconnected = async (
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
export const dropExpiredPutOff = async (
  env: Env,
  now: number
): Promise<void> => {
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

/** An outboxed event as connect hands it to core. */
const outboxedSchema = z.object({
  id: z.string(),
  event: z.string(),
  createdAt: z.number(),
  triggered: z.number(),
});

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
            WHERE s.id = e.source_id AND s.consumer = 'brain')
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
                WHERE s.id = y.source_id AND s.consumer = 'brain')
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
          WHERE ${eventSources.id} = ${connectorEvents.sourceId}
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
 * The sync sources (sync/declared-syncs.ts) of `rows`, by ID, each with every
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
            sql`${connectorEvents.triggeredAt} IS NULL AND ${connectorEvents.sourceId} IN (SELECT value FROM json_each(${JSON.stringify(sources.map(({ id }) => id))}))`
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
 * events not yet taken they were (sync/declared-syncs.ts), but for one whose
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
      .select({ source: connectorEvents.sourceId })
      .from(connectorEvents)
      .where(
        sql`${connectorEvents.sourceId} IN (SELECT value FROM json_each(${JSON.stringify(settling)})) AND ${connectorEvents.triggeredAt} IS NULL`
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

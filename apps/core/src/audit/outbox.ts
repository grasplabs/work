import { appErrors } from "@grasp-os/shared/apps";
import {
  auditEventSchema,
  auditOutboxTakeMax,
  auditRejectReasons,
  createAuditEvent,
  isAuditEventTooLarge,
} from "@grasp-os/shared/audit";
import type {
  AuditEntry,
  AuditEvent,
  OutboxedAuditEvent,
  OutboxRejected,
} from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { identifierSchema } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, errorName, log } from "@grasp-os/shared/log";
import { waitUntil } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem, BatchResponse } from "drizzle-orm/batch";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { handOverNotes } from "../brain/handover-notes.ts";
import { auditOutbox, auditOutboxRejected } from "../db/core/schema.ts";
import { isRemovedAppRefusal } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { auditLog } from "./log.ts";
import type { AuditLogEnv } from "./log.ts";

// A change to core's database that must be audited stores its event in
// that database's outbox (its `audit_outbox` table) in the same batch as
// the change: both are kept, or neither. Connect keeps an
// outbox of its own the same way. Draining an outbox appends its oldest
// events to the AuditLog object, in the order they were stored, and only
// then removes them: a drain cut short leaves them to append again, and the
// log keeps an event ID once. A row the log can't take is recorded in the
// chain with an `audit.gap` and moved out to `audit_outbox_rejected` in the
// same step as the removals, so every row leaves the outbox and every drain
// reads its head. Right after a change, core drains the
// outbox it wrote in the background (`waitUntil`), so the change doesn't
// wait on the log; the clock drains core's and connect's every minute,
// connect's over RPC, which is how connect's events reach the log at all
// (connect can't reach core).
//
// Core's own events, and a Durable Object's, also note what core hands
// over to the new Brain (brain/handover-notes.ts) before they leave the
// outbox: an event a drain can't note is held, alone, for the next drain.

/** Most batches one clock drain of an outbox appends: 5,000 events. */
export const drainMaxBatches = 50;

/** One outbox, as a drain reads it: its oldest events, and settling them. */
export interface Outbox {
  /** Named in logs. */
  name: "core" | "connect" | "workspace";
  /**
   * Its oldest events but those this drain holds (`held`, by their IDs),
   * at most {@link auditOutboxTakeMax}, in order.
   */
  take: (held: readonly string[]) => Promise<readonly OutboxedAuditEvent[]>;
  /**
   * Removes the rows whose events the log now has, and moves those it
   * can't take to `audit_outbox_rejected`, each whole or not at all: each
   * row as this drain took it, never another stored under its ID since.
   * The rows come in the order the drain took them, and it may settle only
   * the first of them (one batch of its store's), so a row is never kept
   * behind rows taken after it. It answers which of the rows moved aside
   * it settled and whether any of them are left, for the drain's next
   * batch to take again.
   */
  settle: (rows: readonly Settling[]) => Promise<Settled>;
  /**
   * What else is done with the events the log now has, before they leave
   * the outbox: a drain cut short after it hands them over hands them
   * over again, so it must do the same thing twice over. One that fails is
   * logged, and never keeps the events from the log.
   */
  appended?: (events: readonly AuditEvent[]) => Promise<void>;
  /**
   * What must be done with the events the log now has before they leave
   * the outbox, done again by the next drain for those still in it, so it
   * must do the same thing twice over. One that throws keeps all of them
   * in the outbox. It answers the IDs of the events it could not finish
   * yet (held), with the names of the errors that stopped them: only those
   * stay, and the drain goes on with the rows after them, so a held event
   * keeps no other from the log (up to the drain's own limit, `drain`).
   */
  required?: (events: readonly AuditEvent[]) => Promise<Held>;
  /**
   * Run once the drain is done with the outbox, after its last batch, and
   * also when it failed: for what `required` says of a whole drain.
   */
  drained?: () => void;
}

/** What a drain's `required` step could not finish yet, and why, by name. */
export interface Held {
  /** The IDs of the events it holds. */
  ids: readonly string[];
  /** The names of the errors that stopped them (`Error.name`), no more. */
  errors: readonly string[];
}

/** What one settle did of the rows it was given. */
export interface Settled {
  /** Those of the rows to move aside it moved aside. */
  rejected: readonly Rejected[];
  /** Whether it left any of the rows it was given in the outbox. */
  more: boolean;
}

/** A row a drain moves aside, as it took it, and why. */
export interface Rejected {
  row: OutboxedAuditEvent;
  reason: OutboxRejected["reason"];
}

/**
 * A row a drain settles, as it took it: one the log has, or one it moves
 * aside.
 */
export type Settling =
  | { kind: "appended"; row: OutboxedAuditEvent }
  | ({ kind: "rejected" } & Rejected);

/** The rows of `rows` to move aside, without how they settle. */
const rejectedOf = (rows: readonly Settling[]): Rejected[] =>
  rows.flatMap((one) =>
    one.kind === "rejected" ? [{ row: one.row, reason: one.reason }] : []
  );

/** Nothing held. */
const noneHeld: Held = { ids: [], errors: [] };

/**
 * The condition that names one outbox row exactly as a drain took it: its
 * ID, its text and its time. A row ID can be stored again once its row
 * left (a store's hand-over, data-stores/file-host.ts, or an event whose ID its
 * source gives it), with other bytes, while a drain that took the first one is
 * still appending it: that drain settles nothing of the new row, which
 * the drain that reads it settles. Three bound values a statement.
 */
const takenRow = "id = ? AND event = ? AND created_at = ?";

/** The values {@link takenRow} binds, for `row`. */
const takenValues = ({ id, event, createdAt }: OutboxedAuditEvent) => [
  id,
  event,
  createdAt,
];

/** The statement that removes `row` from `database`'s outbox, as taken. */
const removal = (database: D1Database, row: OutboxedAuditEvent) =>
  database
    .prepare(`DELETE FROM audit_outbox WHERE ${takenRow}`)
    .bind(...takenValues(row));

/**
 * Most bytes of event text one settle batch of D1's binds: a drain's
 * usual batch, of events a few hundred bytes each, fits in one. A row
 * moved aside binds its text twice, so one past half of it (256 KB: as
 * `refused`, a row can be up to D1's 2 MB) goes alone.
 */
const settleBatchMaxBytes = 512 * 1024;

const utf8 = new TextEncoder();

/**
 * A database's own outbox. Its rows go in the order they were stored:
 * SQLite's rowid, which an insert sets past every row in the table, also
 * for events stored in one batch, which share their `created_at`. Its
 * settle carries each row's text back, as the take read it (`takenRow`):
 * a removal binds it once, a row moved aside twice, in two statements
 * (its copy to `audit_outbox_rejected` and its removal), within D1's 100
 * bound values a statement. A settle runs one batch of D1's (one query),
 * of the rows that fit in {@link settleBatchMaxBytes} of text in the order
 * they were taken, the first row always, so a large row moved aside is
 * never kept behind events stored after it; each row's statements go in
 * it together, so a row is moved
 * aside whole or not at all. A drain's usual batch fits in it; the rows
 * past it stay for the drain's next batch, or the next drain, which the
 * log takes again as it would any event it has.
 */
export const databaseOutbox = (
  name: Outbox["name"],
  database: D1Database
): Outbox => ({
  name,
  take: async (held) => {
    const { results } = await database
      .prepare(
        "SELECT id, event, created_at AS createdAt FROM audit_outbox WHERE id NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT ?"
      )
      .bind(JSON.stringify(held), auditOutboxTakeMax)
      .all<OutboxedAuditEvent>();
    return results;
  },
  settle: async (rows) => {
    if (rows.length === 0) {
      return { rejected: [], more: false };
    }
    const now = Date.now();
    const statements: D1PreparedStatement[] = [];
    let bytes = 0;
    let settled = 0;
    for (const one of rows) {
      const group =
        one.kind === "appended"
          ? [removal(database, one.row)]
          : [
              database
                .prepare(
                  `INSERT INTO audit_outbox_rejected (id, event, reason, created_at, rejected_at) SELECT id, event, ?, created_at, ? FROM audit_outbox WHERE ${takenRow}`
                )
                .bind(one.reason, now, ...takenValues(one.row)),
              removal(database, one.row),
            ];
      const size = utf8.encode(one.row.event).byteLength * group.length;
      if (settled > 0 && bytes + size > settleBatchMaxBytes) {
        break;
      }
      statements.push(...group);
      bytes += size;
      settled += 1;
    }
    await database.batch(statements);
    return {
      rejected: rejectedOf(rows.slice(0, settled)),
      more: settled < rows.length,
    };
  },
});

/**
 * Core's own outbox, whose events note what core hands over to the new
 * Brain (`handOverNotes`) before they leave it: one whose note fails is
 * held, alone. One drain's, which tries at most `loneNotes` notes alone:
 * its notes count what the drain tried.
 */
export const coreOutbox = (env: OutboxEnv, loneNotes: number): Outbox => ({
  ...databaseOutbox("core", env.DB),
  ...handOverNotes(env, loneNotes),
});

/**
 * A Durable Object's own outbox, an `audit_outbox` table in its SQLite
 * (the Workspace object's: chats made, renamed and deleted), written in
 * the same transaction as the change. Its rows go in rowid order. A row
 * the log can't take is recorded with an `audit.gap`, as any outbox's, and
 * removed: the object keeps no rejected table. Its events note what core
 * hands over to the new Brain (`handOverNotes`: a chat's turns) before
 * they leave it, as core's own outbox's do, in core's database: while that
 * is out of reach, the events that note something are held, and every
 * other reaches the log. One drain's, as core's own outbox is.
 *
 * Its take binds two values and its settle three a row (`takenRow`),
 * within Durable Object SQLite's 100 bound parameters a statement; the
 * held IDs are one bound JSON value (at a drain's most, 5,000 UUIDs: about
 * 195 KB, within its 8 MB a value).
 */
const objectOutbox = (
  env: Pick<Env, "DB">,
  storage: SqlStorage,
  loneNotes: number
): Outbox => ({
  name: "workspace",
  ...handOverNotes(env, loneNotes),
  take: async (held) =>
    await Promise.resolve(
      storage
        .exec<{ id: string; event: string; createdAt: number }>(
          "SELECT id, event, created_at AS createdAt FROM audit_outbox WHERE id NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT ?",
          JSON.stringify(held),
          auditOutboxTakeMax
        )
        .toArray()
    ),
  settle: async (rows) => {
    for (const { row } of rows) {
      storage.exec(
        `DELETE FROM audit_outbox WHERE ${takenRow}`,
        ...takenValues(row)
      );
    }
    return await Promise.resolve({ rejected: rejectedOf(rows), more: false });
  },
});

/**
 * Connect's outbox, over RPC: `required` is what must be done with its
 * events before they leave it (clock/audit-drains.ts gives it), and `besides`
 * what is done with them besides. It settles by row ID: connect stores
 * each event under the random ID it was made with (`recordEvents`), so no
 * row is ever stored again under the ID of one that left.
 */
export const connectOutbox = (
  env: Pick<Env, "CONNECT">,
  required: NonNullable<Outbox["required"]>,
  besides?: Outbox["appended"]
): Outbox => ({
  name: "connect",
  ...(besides === undefined ? {} : { appended: besides }),
  required,
  take: async (held) => await env.CONNECT.takeAuditEvents(held),
  settle: async (rows) => {
    const rejected = rejectedOf(rows);
    await env.CONNECT.ackAuditEvents(
      rows.flatMap((one) => (one.kind === "appended" ? [one.row.id] : [])),
      rejected.map(({ row, reason }) => ({ id: row.id, reason }))
    );
    return { rejected, more: false };
  },
});

/**
 * An id as the audit log may name it: a well-formed UUID, never what a
 * caller sent instead (null), so no event holds text someone typed.
 */
export const auditedIdOf = (value: unknown): string | null => {
  const id = z.uuid().safeParse(value);
  return id.success ? id.data : null;
};

/**
 * A UUID (version 5's layout: name-based) made from a SHA-256 hex digest,
 * for an event whose ID must come out the same each time it is made.
 */
export const uuidFromHash = (hash: string): string => {
  const variant = ((Number.parseInt(hash.charAt(16), 16) % 4) + 8).toString(16);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `5${hash.slice(13, 16)}`,
    `${variant}${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join("-");
};

/** A stored event the log can take, or `undefined`. */
const parseStored = (stored: string): AuditEvent | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(stored);
  } catch {
    return undefined;
  }
  const parsed = auditEventSchema.safeParse(json);
  if (!parsed.success || isAuditEventTooLarge(canonicalJson(parsed.data))) {
    return undefined;
  }
  return parsed.data;
};

/**
 * One gap per rejected row. If the drain stops after logging the gap,
 * the next batch can include other rows. Only the row itself determines
 * the gap's ID and time, so the log still records it once.
 */
const gapFor = async (
  outbox: Outbox["name"],
  reason: OutboxRejected["reason"],
  { id, event, createdAt }: OutboxedAuditEvent
): Promise<AuditEvent> => {
  const hash = await sha256Hex(
    JSON.stringify(["audit.gap", outbox, reason, [[id, createdAt, event]]])
  );
  const gap = createAuditEvent(
    {
      actor: { type: "system" },
      action: "audit.gap",
      // A row ID too long to name is still counted.
      provenance: identifierSchema.safeParse(id).success ? [id] : [],
      detail: { outbox, reason, count: 1 },
    },
    "core"
  );
  return {
    ...gap,
    id: uuidFromHash(hash),
    at: new Date(createdAt).toISOString(),
  };
};

/** Hands `events`, which the log has, to what `outbox` does besides. */
const handOver = async (
  outbox: Outbox,
  events: readonly AuditEvent[]
): Promise<void> => {
  if (outbox.appended === undefined || events.length === 0) {
    return;
  }
  try {
    await outbox.appended(events);
  } catch (error) {
    log.error("audit.outbox.hand_over_failed", {
      outbox: outbox.name,
      ...errorFields(error),
    });
  }
};

/**
 * Appends an outbox's oldest events to the log, in order, records any it
 * moves aside with an `audit.gap` (`gapFor`), then settles them: those the log has are removed, and two kinds are moved out to
 * `audit_outbox_rejected`, logged at error level as they are:
 * - `refused`: one the log could never take (not an event to this
 *   release, or over the size cap);
 * - `conflict`: one whose ID the log already holds with other content, a
 *   bug or a forgery.
 * Its `required` step may hold events it could not finish: they stay in
 * the outbox, and the rest settle. Takes none of the rows `held` names.
 * Of rows that hold the same event ID it hands the log only the first,
 * and leaves the rest (`later`) for a batch after it, which the first no
 * longer comes before: the log answers by event ID, so in one batch it
 * couldn't say which of them conflicts. Returns how many it took and left
 * for later, whether its settle left any (`more`), how many the log
 * appended, and the rows it held, by their IDs, with why.
 */
const drainBatch = async (
  env: AuditLogEnv,
  outbox: Outbox,
  held: readonly string[]
): Promise<{
  taken: number;
  later: number;
  more: boolean;
  appended: number;
  holds: readonly string[];
  errors: readonly string[];
}> => {
  const rows = await outbox.take(held);
  const events: AuditEvent[] = [];
  const rejected: Rejected[] = [];
  // Each event's row, by the event's ID as the log knows it.
  const rowOf = new Map<string, OutboxedAuditEvent>();
  let later = 0;
  for (const row of rows) {
    const parsed = parseStored(row.event);
    if (parsed === undefined) {
      rejected.push({ reason: "refused", row });
    } else if (rowOf.has(parsed.id)) {
      later += 1;
    } else {
      events.push(parsed);
      rowOf.set(parsed.id, row);
    }
  }
  let appended = 0;
  const holds: string[] = [];
  let errors: readonly string[] = [];
  if (events.length > 0) {
    const result = await auditLog(env).append(events);
    log.info("audit.appended", {
      outbox: outbox.name,
      events: result.appended,
      duplicates: result.duplicates,
      conflicts: result.conflicts,
    });
    for (const id of result.conflictIds) {
      const row = rowOf.get(id);
      if (row !== undefined) {
        rejected.push({ reason: "conflict", row });
        rowOf.delete(id);
      }
    }
    ({ appended } = result);
    const kept = events.filter(({ id }) => rowOf.has(id));
    // Not caught: the events stay in the outbox until it is done.
    const unfinished =
      kept.length > 0 && outbox.required !== undefined
        ? await outbox.required(kept)
        : noneHeld;
    // What it could not finish stays, to be done again by the next drain;
    // the rest settle, and are handed over once.
    for (const id of unfinished.ids) {
      const row = rowOf.get(id);
      if (row !== undefined) {
        holds.push(row.id);
        rowOf.delete(id);
      }
    }
    ({ errors } = unfinished);
    await handOver(
      outbox,
      kept.filter(({ id }) => rowOf.has(id))
    );
  }
  // The chain records what leaves it out before it is moved aside.
  if (rejected.length > 0) {
    const gaps = await Promise.all(
      rejected.map(
        async ({ reason, row }) => await gapFor(outbox.name, reason, row)
      )
    );
    await auditLog(env).append(gaps);
  }
  // In the order they were taken, so a batch that leaves rows for later
  // leaves the newest: an old row moved aside is never kept behind events
  // stored after it. Held rows, and those left for later, settle nothing.
  const keptRows = new Set(rowOf.values());
  const rejectedRows = new Map(rejected.map((one) => [one.row, one]));
  const settling = rows.flatMap((row): Settling[] => {
    const one = rejectedRows.get(row);
    if (one !== undefined) {
      return [{ kind: "rejected", ...one }];
    }
    return keptRows.has(row) ? [{ kind: "appended", row }] : [];
  });
  const settled =
    settling.length > 0
      ? await outbox.settle(settling)
      : { rejected: [], more: false };
  // Those it moved aside; the next batch takes the rest again.
  for (const reason of auditRejectReasons) {
    const ids = settled.rejected.filter((one) => one.reason === reason);
    if (ids.length > 0) {
      log.error("audit.outbox.rejected", {
        outbox: outbox.name,
        reason,
        count: ids.length,
        ids: ids.map(({ row }) => row.id).join(","),
      });
    }
  }
  return {
    taken: rows.length,
    later,
    more: settled.more,
    appended,
    holds,
    errors,
  };
};

/**
 * Drains an outbox a batch at a time, each from its head but for the rows
 * this drain holds (by their IDs: a row stored again under a held row's
 * ID, once that one left, waits for the next drain), until it is
 * empty or `maxBatches` went: what a batch held is passed over exactly,
 * also while another drain settles rows. Not by position: the outboxes'
 * rowids are reused once the newest rows are deleted, so an event stored
 * as a batch empties the outbox can come before a position already taken.
 * Returns how many events the log appended.
 *
 * Held rows are the oldest, so each drain walks them first, a batch at a
 * time, before the rows after them: past `maxBatches` full batches of held
 * rows (5,000 at the clock's 50 of 100) a drain reaches nothing newer.
 * That takes thousands of events whose `required` step fails at once:
 * connect's disconnects whose erasure fails (connections/captures/erasures.ts),
 * or core's or a Durable Object's events whose hand-over can't be noted
 * (a release whose step throws for everyone). An operator then sees
 * `audit.outbox.held` with that count and the errors' names every minute,
 * and that outbox's newer events missing from the log until it is fixed.
 */
const drain = async (
  env: AuditLogEnv,
  outbox: Outbox,
  maxBatches: number
): Promise<number> => {
  let appended = 0;
  const held: string[] = [];
  const errors = new Set<string>();
  try {
    for (let batch = 0; batch < maxBatches; batch += 1) {
      // Each batch after the one before it, so events keep their order.
      // oxlint-disable-next-line no-await-in-loop
      const result = await drainBatch(env, outbox, held);
      appended += result.appended;
      held.push(...result.holds);
      for (const name of result.errors) {
        errors.add(name);
      }
      // A batch that left rows for later settled or held the first of
      // each, so the next one goes on with them, as with the rows its
      // settle left.
      if (
        result.taken < auditOutboxTakeMax &&
        result.later === 0 &&
        !result.more
      ) {
        break;
      }
    }
  } finally {
    outbox.drained?.();
  }
  if (held.length > 0) {
    // Once a drain, however many: the next drain tries them again.
    log.warn("audit.outbox.held", {
      outbox: outbox.name,
      held: held.length,
      errors: [...errors].toSorted().join(","),
    });
  }
  return appended;
};

/**
 * Drains an outbox, and logs a drain that fails (`audit.outbox.drain_failed`)
 * instead of throwing: it is drained again later. Returns how many events
 * it appended.
 */
export const drainLogged = async (
  env: AuditLogEnv,
  outbox: Outbox,
  maxBatches: number
): Promise<number> => {
  try {
    return await drain(env, outbox, maxBatches);
  } catch (error) {
    log.error("audit.outbox.drain_failed", {
      outbox: outbox.name,
      ...errorFields(error),
    });
    return 0;
  }
};

/**
 * Drains a Durable Object's outbox (`objectOutbox`) as far as it goes,
 * trying at most `loneNotes` notes alone (brain/handover-notes.ts
 * `handOverNotes`), logging a drain that fails: how many events are left
 * in it, so the object can try again later (its alarm) while any are.
 * Its D1 queries are its notes alone (the outbox is the object's own):
 * one a batch that notes something, and `loneNotes`, so at most 150 for
 * an alarm's drain.
 */
export const drainObjectOutbox = async (
  env: AuditLogEnv & Pick<Env, "DB">,
  storage: SqlStorage,
  loneNotes: number
): Promise<number> => {
  await drainLogged(
    env,
    objectOutbox(env, storage, loneNotes),
    drainMaxBatches
  );
  const [left] = storage
    .exec<{ count: number }>("SELECT count(*) AS count FROM audit_outbox")
    .toArray();
  return left?.count ?? 0;
};

/** What draining core's own outbox needs. */
export type OutboxEnv = AuditLogEnv & Pick<Env, "DB">;

/** Core's database, as `drizzle` gives it: with its binding. */
type AuditedDatabase = DrizzleD1Database & { $client: D1Database };

/**
 * Maximum D1 queries to take, note and settle one batch in the background
 * (`drainSoon`). If a note fails, the clock retries the notes individually
 * on its own budget.
 */
export const drainQueries = 3;

/**
 * Whether `query` is a statement of the drain a write starts in the
 * background (`drainSoon`): its take and settle of core's outbox and its
 * notes of what is handed over. A write's own event goes into the outbox
 * by an insert, in the write's batch, which is not one. For work that
 * charges the drains it starts at their most (`drainQueries`) rather than
 * as they happen to land.
 */
export const isDrainQuery = (query: string): boolean =>
  /^\s*(?:select|delete)\b[\s\S]*\baudit_outbox\b/iu.test(query) ||
  /\b(?:audit_outbox_rejected|brain_hand_overs)\b/iu.test(query);

/**
 * Whether `query` stores an event in core's outbox: each write that runs
 * one, alone or in its batch (`auditedBatch`, `keepEvent`), starts one
 * drain in the background (`drainSoon`). For work that charges the drains
 * it starts by those it really started.
 */
export const isOutboxWrite = (query: string): boolean =>
  /^\s*insert\s+into\s+"?audit_outbox"?[\s(]/iu.test(query);

export const drainSoon = (env: OutboxEnv): void => {
  waitUntil(drainLogged(env, coreOutbox(env, 0), 1));
};

/** Stores the event for `entry`; run it in one batch with the change. */
export const outboxed = (db: DrizzleD1Database, entry: AuditEntry) => {
  const event = createAuditEvent(entry, "core");
  return db.insert(auditOutbox).values({
    id: event.id,
    event: JSON.stringify(event),
    createdAt: new Date(),
  });
};

/**
 * `outboxedEventWhere` with `detail` fields whose values SQL computes in
 * the statement that stores the event (`json_set`), so a count reads what
 * the batch's earlier statements and every writer before them left, never
 * an earlier read of it.
 */
export const outboxedEventWithDetailWhere = (
  db: DrizzleD1Database,
  event: AuditEvent,
  detail: Readonly<Record<string, SQL>>,
  condition: SQL
) => {
  const fields = Object.entries(detail).map(
    ([field, value]) => sql`, ${`$.detail.${field}`}, ${value}`
  );
  return insertWhere(
    db,
    auditOutbox,
    {
      id: event.id,
      event: sql`json_set(${JSON.stringify(event)}${sql.join(fields)})`,
      createdAt: new Date(),
    },
    condition
  );
};

/**
 * `outboxedEventWhere` for an event another store kept (a Durable Object's
 * own, handed over: data-stores/file-host.ts), as its text, its row's ID and
 * the time it was kept are, never read here: core's drain reads it, and moves
 * one it can't take aside with an `audit.gap` (`drainBatch`), as any row of
 * the outbox.
 */
export const outboxedTextWhere = (
  db: DrizzleD1Database,
  { id, event, createdAt }: { id: string; event: string; createdAt: Date },
  condition: SQL
) => insertWhere(db, auditOutbox, { id, event, createdAt }, condition);

/**
 * `outboxedWhere` for an event made already (`createAuditEvent`), so the
 * batch's later statements can tell by its ID whether it was stored
 * (`storedEvent`).
 */
export const outboxedEventWhere = (
  db: DrizzleD1Database,
  event: AuditEvent,
  condition: SQL
) =>
  outboxedTextWhere(
    db,
    { id: event.id, event: JSON.stringify(event), createdAt: new Date() },
    condition
  );

/**
 * Stores the event for `entry` only if `condition` holds when the
 * statement runs, in the batch it runs in: so what the batch's earlier
 * statements wrote decides it, and no concurrent change can come between.
 */
export const outboxedWhere = (
  db: DrizzleD1Database,
  entry: AuditEntry,
  condition: SQL
) => outboxedEventWhere(db, createAuditEvent(entry, "core"), condition);

/**
 * That the batch stored the event `id` (`outboxedEventWhere`), as SQL: a
 * condition on an earlier statement having changed what its event records.
 */
export const storedEvent = (id: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${auditOutbox} WHERE ${auditOutbox.id} = ${id})`;

/**
 * That core holds the row `id` another store hands over with these very
 * bytes (`outboxedTextWhere`), in its outbox or moved aside from it: a
 * hand-over cut short after its batch landed, tried again. Only that
 * very row: one with other bytes under the ID is evidence of its own and
 * goes in (or, while the outbox still holds the ID, fails the batch until
 * the drain settles it), so its drain keeps it too.
 */
export const handedOver = ({ id, event }: { id: string; event: string }) =>
  sql`(EXISTS (SELECT 1 FROM ${auditOutbox} WHERE ${auditOutbox.id} = ${id} AND ${auditOutbox.event} = ${event}) OR EXISTS (SELECT 1 FROM ${auditOutboxRejected} WHERE ${auditOutboxRejected.id} = ${id} AND ${auditOutboxRejected.event} = ${event}))`;

/**
 * Stores the event for `entry` only if the batch's previous statement
 * changed a row, so a conditional update that changed nothing records
 * nothing.
 */
export const outboxedIfChanged = (db: DrizzleD1Database, entry: AuditEntry) =>
  outboxedWhere(db, entry, sql`changes() > 0`);

/**
 * Appends the event for `entry` straight to the log, with no outbox: for
 * what changes no database of ours, such as reading the log, which must be
 * recorded before the reader gets what they read. Throws when the log
 * can't take it.
 */
export const appendAuditEvent = async (
  env: AuditLogEnv,
  entry: AuditEntry
): Promise<void> => {
  await auditLog(env).append([createAuditEvent(entry, "core")]);
};

/**
 * The statement that stores `event` in core's outbox, once by its ID: an
 * event stored again (a write tried again, though its answer was lost) is
 * left as it is.
 */
export const outboxedEvent = (db: DrizzleD1Database, event: AuditEvent) =>
  db
    .insert(auditOutbox)
    .values({
      id: event.id,
      event: JSON.stringify(event),
      createdAt: new Date(),
    })
    .onConflictDoNothing();

/**
 * `keepAuditEvent` for an event made already: stored once by its ID, so
 * the outbox and the log (which keeps an event ID once) hold it once
 * however often it is kept. Never throws.
 */
export const keepEvent = async (
  env: OutboxEnv,
  db: AuditedDatabase,
  event: AuditEvent
): Promise<void> => {
  try {
    await outboxedEvent(db, event);
  } catch (outboxError) {
    log.error("audit.outbox.store_failed", errorFields(outboxError));
    try {
      await auditLog(env).append([event]);
    } catch (appendError) {
      log.error("audit.lost", {
        ...errorFields(appendError),
        entry: JSON.stringify(event),
      });
    }
    return;
  }
  drainSoon(env);
};

/**
 * The event for `entry`, or `undefined` once it is logged as lost
 * (`audit.lost`): by the error's name alone, for an entry the event
 * refuses is unvalidated, and the error's message can quote it (Zod names
 * an unknown key, and the path to a bad value).
 */
export const eventOf = (entry: AuditEntry): AuditEvent | undefined => {
  try {
    return createAuditEvent(entry, "core");
  } catch (error) {
    log.error("audit.lost", { errorName: errorName(error) });
    return undefined;
  }
};

/**
 * Stores the event for a change that has already happened outside a batch
 * of ours, so the event can't join it, and drains it: in `db`'s outbox
 * (drained in the background, as `auditedBatch` does); if
 * the database refuses it, straight to the log; and if that fails too, in
 * the logs (an event is identifiers only, so the logs may keep it). Never
 * throws: the change is done, and failing its caller wouldn't undo it.
 */
export const keepAuditEvent = async (
  env: OutboxEnv,
  db: AuditedDatabase,
  entry: AuditEntry
): Promise<void> => {
  const event = eventOf(entry);
  if (event !== undefined) {
    await keepEvent(env, db, event);
  }
};

/**
 * Runs an audited change: `statements` (the change and its `outboxed`
 * events) in one batch on `db`, core's database, then drains
 * its outbox in the background. A batch that fails stores and drains
 * nothing.
 */
export const auditedBatch = async <
  U extends BatchItem<"sqlite">,
  T extends Readonly<[U, ...U[]]>,
>(
  env: OutboxEnv,
  db: AuditedDatabase,
  statements: T
): Promise<BatchResponse<T>> => {
  let results: BatchResponse<T>;
  try {
    results = await db.batch(statements);
  } catch (error) {
    // A write that read the App before it was removed and landed after:
    // refused by the database, answered as for an App that isn't there.
    if (isRemovedAppRefusal(error)) {
      throw appErrors.create("app.not_found");
    }
    throw error;
  }
  drainSoon(env);
  return results;
};

/**
 * How the admin changes what it keeps itself (its links to billing and
 * CRM) and records what it did (its audited reads): the change and its
 * audit event in one D1 batch, so neither lands without the other (threat
 * model R19, CO6). An action outside the database (a model asked) is
 * recorded first, on its own (`audit`), which no page shows. Once a change
 * is written, staff's open pages are told (`notifyChange`, src/live.ts),
 * never from inside the batch. The deploy pipeline keeps its own records and audit log, in the
 * deployer's database.
 */
import type { Staff } from "@grasp-os/shared/access-token";
import type { HistoryEntry } from "@grasp-os/shared/deployer/organizations";
import { historyLimit } from "@grasp-os/shared/deployer/organizations";
import { desc, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { notifyChange } from "../live.ts";
import { auditEvents } from "./schema.ts";

export type AdminDatabase = DrizzleD1Database;

/** The admin's database, through Drizzle. */
export const adminDatabase = (d1: D1Database): AdminDatabase => drizzle(d1);

/** Who acted: a staff member, by email. */
export type Actor = Pick<Staff, "email">;

/** What happened, as the audit log records it: identifiers, never content. */
export interface AdminEvent {
  /** A dotted verb, such as `admin.ask`. */
  action: string;
  /** The client it concerns, if any. */
  clientId?: string;
  /** What it acted on within that client. */
  target?: string;
  /** Identifiers and counts only; never secrets, tokens or response bodies. */
  detail?: Record<string, string | number | boolean>;
}

/** A dotted verb: at least two lowercase segments, as in core's audit log. */
const actionPattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u;

/** Checks `event` and builds its row. */
const rowOf = (actor: Actor, event: AdminEvent) => {
  if (!actionPattern.test(event.action)) {
    throw new Error(`Not an audit action: ${event.action}`);
  }
  return {
    id: crypto.randomUUID(),
    at: new Date(),
    actor: actor.email,
    action: event.action,
    clientId: event.clientId ?? null,
    target: event.target ?? null,
    detail: event.detail === undefined ? null : JSON.stringify(event.detail),
  };
};

/**
 * Records `event` by `actor` on its own: for an action whose change isn't
 * in the admin's database, such as asking a model. Recorded before
 * the action, so an action that then fails is still an audited attempt.
 */
export const audit = async (
  db: AdminDatabase,
  actor: Actor,
  event: AdminEvent
): Promise<void> => {
  await db.insert(auditEvents).values(rowOf(actor, event));
};

/**
 * `event` by `actor` as a statement that records it only if the statement
 * right before it in a batch changed a row (`changes()`), answering the
 * event's id when it did.
 */
const auditIfChanged = (db: AdminDatabase, actor: Actor, event: AdminEvent) => {
  const row = rowOf(actor, event);
  return db
    .insert(auditEvents)
    .select(
      sql`SELECT ${row.id}, ${row.at.getTime()}, ${row.actor}, ${row.action}, ${row.clientId}, ${row.target}, ${row.detail} WHERE changes() > 0`
    )
    .returning({ id: auditEvents.id });
};

/**
 * Runs `statement`, a conditional change (an update or delete with a
 * `WHERE` that may match nothing, or an insert that ignores a conflict),
 * and records `event` by `actor` only if
 * it changed a row, in the same batch. Returns whether it did, read from
 * the batch's own results: nothing runs after the batch commits.
 *
 * The event's insert comes right after the statement and reads its
 * `changes()`. That's sound in the admin's database, which has no FTS
 * tables: an FTS5 index flush sets `changes()` too (see core's
 * `outboxedIfChanged`), so this must not be used where one could run.
 */
export const actIfChanged = async (
  db: AdminDatabase,
  actor: Actor,
  statement: BatchItem<"sqlite">,
  event: AdminEvent
): Promise<boolean> => {
  const record = auditIfChanged(db, actor, event);
  const [, recorded] = await db.batch([statement, record]);
  if (recorded.length > 0) {
    notifyChange(event.clientId);
  }
  return recorded.length > 0;
};

/** What staff changed of client `clientId` in the admin's own records, the newest first. */
export const ownHistory = async (
  db: AdminDatabase,
  clientId: string
): Promise<HistoryEntry[]> =>
  await db
    .select({
      id: auditEvents.id,
      at: auditEvents.at,
      actor: auditEvents.actor,
      action: auditEvents.action,
      target: auditEvents.target,
      detail: auditEvents.detail,
    })
    .from(auditEvents)
    .where(eq(auditEvents.clientId, clientId))
    // Events of one millisecond in the order they were written.
    .orderBy(desc(auditEvents.at), desc(sql`rowid`))
    .limit(historyLimit);

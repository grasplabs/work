import type { RecoveryMode } from "@grasp-os/runtime/connector";
import {
  auditOutboxTakeMax,
  auditProvenanceMaxItems,
  auditRejectReasons,
  createAuditEvent,
  delegateActorOf,
} from "@grasp-os/shared/audit";
import type {
  AuditActor,
  AuditDetailValue,
  AuditEntry,
  OutboxedAuditEvent,
} from "@grasp-os/shared/audit";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectCall } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { codeSubjectId } from "@grasp-os/shared/permissions";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { effectKeyHashOf, scopeOf } from "./calls/idempotency.ts";
import type { CallMailbox } from "./calls/mailboxes.ts";
import { auditOutbox } from "./db/schema.ts";

/**
 * Records events: stored in the outbox, in one batch with `alongside` (the
 * change they record), so a change is never kept without its events. Core
 * takes them from there (`takeAuditEvents`).
 */
export const recordEvents = async (
  env: Env,
  entries: readonly [AuditEntry, ...AuditEntry[]],
  alongside: readonly BatchItem<"sqlite">[] = []
): Promise<void> => {
  const events = entries.map((entry) => createAuditEvent(entry, "connect"));
  const db = drizzle(env.DB);
  const createdAt = new Date();
  const [stored, ...alsoStored] = events.map((event) =>
    db
      .insert(auditOutbox)
      .values({ id: event.id, event: JSON.stringify(event), createdAt })
  );
  if (stored === undefined) {
    throw new Error("Expected an event to record");
  }
  await db.batch([stored, ...alsoStored, ...alongside]);
};

/**
 * One change, recorded only if a row of `from` matches `where`: a table,
 * or `oneRow` for a condition about no table's row in particular.
 */
export interface GuardedChange {
  entry: AuditEntry;
  from: SQLiteTable | SQL;
  where: SQL;
  /**
   * The change: statements the same condition guards. Or, as a function,
   * statements given `recorded`, which holds exactly when this event was
   * recorded, for a write whose own check the change's earlier writes
   * would alter (the condition is read once, as the event is written).
   */
  writes:
    | readonly BatchItem<"sqlite">[]
    | ((recorded: SQL) => readonly BatchItem<"sqlite">[]);
  /**
   * Entries of the event's detail counted as it is written, before the
   * change: each a SQL expression (a COUNT subquery over the rows `writes`
   * touch), exact in the change's own transaction.
   */
  counted?: Record<string, SQL>;
}

/** A source of one row, for a `GuardedChange` whose `where` names no table's. */
export const oneRow: SQL = sql`(SELECT 1)`;

/** `event` as JSON text, with `counted` set into its detail in SQL. */
const eventText = (
  event: unknown,
  counted: Record<string, SQL> | undefined
): SQL => {
  const text = JSON.stringify(event);
  const entries = Object.entries(counted ?? {});
  return entries.length === 0
    ? sql`${text}`
    : sql`json_set(${text}, ${sql.join(
        entries.map(([key, value]) => sql`${`$.detail.${key}`}, (${value})`),
        sql`, `
      )})`;
};

/**
 * The statement that records `entry` only if a row of `from` matches
 * `where`, as it runs in its batch (`recordEventsIf`): for a batch that
 * records some events whatever happens and this one only with its change.
 */
const guardedEvent = (
  db: ReturnType<typeof drizzle>,
  event: ReturnType<typeof createAuditEvent>,
  { from, where, counted }: Pick<GuardedChange, "from" | "where" | "counted">
) =>
  db
    .insert(auditOutbox)
    .select(
      db
        .select({
          id: sql<string>`${event.id}`.as("id"),
          event: sql<string>`${eventText(event, counted)}`.as("event"),
          createdAt: sql<Date>`${Date.now()}`.as("created_at"),
        })
        .from(from)
        .where(where)
        .limit(1)
    )
    .returning({ id: auditOutbox.id });

/**
 * Records each change's event only if a row of its `from` matches its
 * `where`, all in one transaction with the changes' `writes`, which the
 * same conditions guard: an event is kept exactly when its change is made,
 * so a change that a concurrent one made first isn't recorded twice.
 * Whether each was.
 */
export const recordEventsIf = async (
  env: Env,
  changes: readonly [GuardedChange, ...GuardedChange[]]
): Promise<boolean[]> => {
  const db = drizzle(env.DB);
  const guarded = changes.map(({ entry, from, where, writes, counted }) => {
    const event = createAuditEvent(entry, "connect");
    const recorded = sql`EXISTS (SELECT 1 FROM ${auditOutbox} WHERE ${auditOutbox.id} = ${event.id})`;
    return [
      guardedEvent(db, event, { from, where, counted }),
      ...(typeof writes === "function" ? writes(recorded) : writes),
    ];
  });
  const [first, ...rest] = guarded.flat();
  if (first === undefined) {
    return [];
  }
  const results = await db.batch([first, ...rest]);
  // Each change's event insert comes first among its statements.
  let at = 0;
  return guarded.map((statements) => {
    const inserted: unknown = results[at];
    at += statements.length;
    return Array.isArray(inserted) && inserted.length > 0;
  });
};

/**
 * Makes `writes` and records one event only if a row of `from` matches
 * `where`, all in one transaction. Its condition and `counted` are read
 * after the writes, for a change whose event says what they did (how
 * many rows they took), which only after them is known; or before them
 * (`read: "before"`), for a change whose caller needs to know what its
 * writes did whether or not the event was recorded. Whether it was
 * recorded, and each write's result (the rows a `returning` write gave
 * back).
 */
export const recordEventWith = async (
  env: Env,
  writes: readonly [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
  entry: AuditEntry,
  {
    from,
    where,
    counted,
    read = "after",
  }: Pick<GuardedChange, "from" | "where" | "counted"> & {
    read?: "before" | "after";
  }
): Promise<{ recorded: boolean; written: unknown[] }> => {
  const db = drizzle(env.DB);
  const event = guardedEvent(db, createAuditEvent(entry, "connect"), {
    from,
    where,
    counted,
  });
  if (read === "before") {
    const [inserted, ...written]: unknown[] = await db.batch([
      event,
      ...writes,
    ]);
    return {
      recorded: Array.isArray(inserted) && inserted.length > 0,
      written,
    };
  }
  const [first, ...rest] = writes;
  const results: unknown[] = await db.batch([first, ...rest, event]);
  const inserted = results.at(-1);
  return {
    recorded: Array.isArray(inserted) && inserted.length > 0,
    written: results.slice(0, -1),
  };
};

/**
 * Records one event only if a row of `from` matches `where`, in the same
 * transaction as `writes` (`recordEventsIf`). Whether it was.
 */
export const recordEventIf = async (
  env: Env,
  entry: AuditEntry,
  { from, where, counted }: Pick<GuardedChange, "from" | "where" | "counted">,
  writes: GuardedChange["writes"]
): Promise<boolean> => {
  const [recorded = false] = await recordEventsIf(env, [
    { entry, from, where, writes, counted },
  ]);
  return recorded;
};

/**
 * How a call ended: done, answered from its stored result, held for its
 * person to confirm, refused before anything was sent, failed without an
 * effect, or failed after it may have had one.
 */
export type CallOutcome =
  | "ok"
  | "replayed"
  | "held"
  | "refused"
  | "failed"
  | "unknown"
  | "reconciled";

const callActor = (claims: CapabilityClaims | undefined): AuditActor => {
  if (claims === undefined) {
    return { type: "system" };
  }
  return claims.context?.type === "teammate"
    ? claims.context.actor
    : delegateActorOf(claims.authority);
};
/** One call, as far as connect got with it. */
export interface CallRecord {
  /** The call as core stated it, once it parsed. */
  call?: Omit<ConnectCall, "capability" | "input" | "attachments">;
  /** What its capability says, once verified: who called, for whom. */
  claims?: CapabilityClaims;
  /** Known once the action is found, or from a stored result. */
  sideEffect?: boolean;
  outcome: CallOutcome;
  /** The error code, when it didn't end well. */
  reason?: string;
  /**
   * Answered, or refused, from an earlier call's stored outcome under the
   * same key: a repeat, not a send of its own.
   */
  replayed?: boolean;
  /**
   * How a call of unknown outcome was taken up again (`repeat`, `find`),
   * for one that was: an auditor counts a `repeat` as a send, under the
   * same effect key, and a `reconciled` outcome as none.
   */
  recovery?: RecoveryMode;
  /** The IDs of the resources it read. */
  provenance?: readonly string[];
  /**
   * Its connection's connector, as the catalog names it: the system it
   * was in, never which connection (a person's own names that person).
   */
  provider?: string;
  /**
   * For a call of a client's connector, the version that ran it, or would
   * have (the build that claimed the call, for a repeat): an admin's
   * approval changes which version a connector runs, between calls.
   */
  connectorVersion?: string;
  /** Why that version wasn't run: what is kept isn't what was approved. */
  versionRefused?: string;
  /** The held action it made, or the one its person confirmed. */
  pendingActionId?: string;
  /**
   * The mailbox a native mail tool's call named (calls/mailboxes.ts
   * `mailboxOfCall`): the one it reached when the outcome is ok, the one it
   * asked for otherwise.
   */
  mailbox?: CallMailbox;
  /**
   * The SHA-256 of the old and new values it changed, as connect keeps
   * them (`call_changes`), for a write that said what it changed.
   */
  changeHash?: string;
}

/**
 * Bytes of provenance per event: an event holds at most 8 KB, and the rest
 * of it (actor, detail) takes up to a few KB of that.
 */
const provenanceBytesPerEvent = 4096;

/** Splits IDs into groups small enough for one event each. */
export const provenanceGroups = (ids: readonly string[]): string[][] => {
  const groups: string[][] = [[]];
  let bytes = 0;
  for (const id of ids) {
    const size = new TextEncoder().encode(JSON.stringify(id)).byteLength + 1;
    const group = groups.at(-1) ?? [];
    if (
      group.length > 0 &&
      (group.length === auditProvenanceMaxItems ||
        bytes + size > provenanceBytesPerEvent)
    ) {
      groups.push([id]);
      bytes = size;
    } else {
      group.push(id);
      bytes += size;
    }
  }
  return groups;
};

/**
 * Whose code made a verified call, by its subject's type and ID, and the
 * run of an independent workflow it is a call of: such a run is the
 * system as an actor (`delegateActorOf`), so these name it.
 */
const callerOf = (
  claims: CapabilityClaims | undefined
): Record<string, AuditDetailValue> => {
  if (claims === undefined) {
    return {};
  }
  const { authority, context } = claims;
  return {
    onBehalfOf: authority.onBehalfOf,
    mode: authority.mode,
    subjectType: authority.subject.type,
    subjectId: codeSubjectId(authority.subject),
    ...(context?.type === "workflowRun" ? { run: context.runId } : {}),
    // Which chat an agent called from: its workspace and its ID there.
    ...(context?.type === "chat"
      ? { workspace: context.workspaceId, chat: context.chatId }
      : {}),
  };
};

/**
 * The receipt of a side effect, for a call that has one (calls/idempotency.ts,
 * "Receipts in the audit log"): the same for every attempt of the call and
 * for its resolution.
 */
const receiptOf = async ({
  call,
  claims,
  sideEffect,
}: CallRecord): Promise<string | undefined> => {
  const scope =
    sideEffect === true && claims !== undefined && call !== undefined
      ? scopeOf(claims, call)
      : undefined;
  return scope === undefined ? undefined : await effectKeyHashOf(scope);
};

/**
 * Records one call: who made it (the platform, while its capability isn't
 * verified), on which connection, what it did and read, and how it ended.
 * Identifiers only, never the input or the output: of the input, only the
 * address of the mailbox a mail tool's call named, or its hash. A call
 * that read more than one event holds continues in
 * `connection.call.provenance` events with the same request ID. `alongside` is the call's stored answer, for a
 * side effect: it is never kept without its events.
 */
export const auditCall = async (
  env: Env,
  record: CallRecord,
  alongside: readonly BatchItem<"sqlite">[] = []
): Promise<void> => {
  const { call, claims, sideEffect, outcome, reason } = record;
  const provenance = record.provenance ?? [];
  const actor = callActor(claims);
  const target =
    call === undefined
      ? undefined
      : { type: "connection", id: call.connectionId };
  const detail: Record<string, AuditDetailValue> = { outcome };
  const add = (key: string, value: AuditDetailValue | undefined): void => {
    if (value !== undefined) {
      detail[key] = value;
    }
  };
  add("action", call?.action);
  add("provider", record.provider);
  add("connectorVersion", record.connectorVersion);
  add("versionRefused", record.versionRefused);
  add("resource", call?.resource);
  // The mailbox the call named: the one it reached when the outcome is ok,
  // the one it asked for otherwise. In plain only where it is a mailbox for
  // certain: the connection's own, one pointed at for its person, or one
  // the call reached, whose provider answered from it. Any other is text
  // the caller chose, so the log gets a hash, as of a key below.
  const address = record.mailbox?.address;
  if (address !== undefined) {
    if (record.mailbox?.known === true || outcome === "ok") {
      add("mailbox", address);
    } else {
      add("mailboxHash", await sha256Hex(address));
    }
  }
  // App code chooses keys, so the log gets a hash, never the key itself.
  add(
    "idempotencyKeyHash",
    call?.idempotencyKey === undefined
      ? undefined
      : await sha256Hex(call.idempotencyKey)
  );
  add("effectKeyHash", await receiptOf(record));
  for (const [key, value] of Object.entries(callerOf(claims))) {
    add(key, value);
  }
  // Which of the App's versions made the call, for a call from App code.
  add("appVersion", claims?.authority.appVersion);
  add("sideEffect", sideEffect);
  add("reason", reason);
  // Only when it is: a repeat answered from the earlier call's outcome.
  add("replayed", record.replayed === true ? true : undefined);
  add("recovery", record.recovery);
  add("pendingActionId", record.pendingActionId);
  add("changeHash", record.changeHash);
  add("provenanceCount", provenance.length);

  const [first = [], ...rest] = provenanceGroups(provenance);
  const common = { actor, target, requestId: claims?.jti };
  await recordEvents(
    env,
    [
      { ...common, action: "connection.call", provenance: first, detail },
      ...rest.map((group) => ({
        ...common,
        action: "connection.call.provenance",
        provenance: group,
      })),
    ],
    alongside
  );
};

/**
 * What core acknowledges: the events it appended, and those the log can't
 * take, with why. At most one take's worth in all.
 */
const ackSchema = z
  .object({
    appended: z.array(z.uuid()),
    rejected: z.array(
      z.object({ id: z.uuid(), reason: z.enum(auditRejectReasons) })
    ),
  })
  .refine(
    ({ appended, rejected }) =>
      appended.length + rejected.length <= auditOutboxTakeMax,
    { message: `At most ${auditOutboxTakeMax} events` }
  );

/** The events a take passes over, by their IDs: none by default. */
const heldSchema = z.array(z.uuid()).default([]);

/**
 * The oldest events in the outbox but those `held` names, in the order
 * they were stored (SQLite's rowid, which an insert sets past every row
 * in the table, also for events stored in one batch, which share their
 * `created_at`), at most {@link auditOutboxTakeMax}: core takes them,
 * appends them to the audit log, and only then acknowledges them
 * (`ackAuditEvents`). Taking removes nothing, so events core took but
 * didn't acknowledge are taken again. Within one drain core names the
 * ones it holds (an erasure it could not finish yet), so those are passed
 * over and keep no newer one from the log.
 */
export const takeAuditEvents = async (
  env: Env,
  held: unknown = []
): Promise<OutboxedAuditEvent[]> => {
  const parsed = heldSchema.safeParse(held);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { results } = await env.DB.prepare(
    "SELECT id, event, created_at AS createdAt FROM audit_outbox WHERE id NOT IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT ?"
  )
    .bind(JSON.stringify(parsed.data), auditOutboxTakeMax)
    .all<OutboxedAuditEvent>();
  return results;
};

/**
 * Settles events core took: removes those it appended to the audit log,
 * and moves those the log can't take to `audit_outbox_rejected`, with why,
 * in one batch. IDs no longer in the outbox are ignored, so acknowledging
 * again changes nothing.
 */
export const ackAuditEvents = async (
  env: Env,
  appended: unknown,
  rejected: unknown = []
): Promise<void> => {
  const parsed = ackSchema.safeParse({ appended, rejected });
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const ids = [
    ...parsed.data.appended,
    ...parsed.data.rejected.map(({ id }) => id),
  ];
  if (ids.length === 0) {
    return;
  }
  const now = Date.now();
  await env.DB.batch([
    ...parsed.data.rejected.map(({ id, reason }) =>
      env.DB.prepare(
        "INSERT INTO audit_outbox_rejected (id, event, reason, created_at, rejected_at) SELECT id, event, ?, created_at, ? FROM audit_outbox WHERE id = ?"
      ).bind(reason, now, id)
    ),
    env.DB.prepare(
      `DELETE FROM audit_outbox WHERE id IN (${ids.map(() => "?").join(", ")})`
    ).bind(...ids),
  ]);
};

/**
 * A chat's own Durable Object SQLite (`ChatSession`), beside pi's tables
 * (`pi_`): what the chat holds besides its agent's history. One chat per
 * object, so no table names it. Migrates itself on first wake-up after a
 * release.
 */
import type { ChatFileType, ChatPictureType } from "@grasp-os/shared/chat";
import { subjectKinds } from "@grasp-os/shared/subject";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { codeRunStatuses } from "../../code-run-statuses.ts";
import type { HeldDecisionValue } from "../../held-steps.ts";
import type { OutsideTextNote } from "../../outside-text.ts";
import type { PendingWriteAnswer } from "../../pending-write.ts";

/**
 * What the chat keeps of its answers besides pi's entries, which are its
 * transcript (chat-transcript.ts): how long a response thought, as core
 * timed it from its stream, and what the person thought of it and why, in
 * their words. By the answer's message ID (`messageIdOf`).
 */
export const answers = sqliteTable("answers", {
  messageId: integer("message_id").primaryKey(),
  /** How long the model thought before the answer, in milliseconds. */
  thinkingMs: integer("thinking_ms"),
  rating: text({ enum: ["up", "down"] }),
  ratingReason: text("rating_reason"),
});

/**
 * Files the person attached to the chat's questions (`chats.attachFile`),
 * as records: the bytes are in the deployment's `FILES` bucket under the
 * chat's own prefix (chat-file-store.ts), a picture whole, any other file
 * as the text core read from it, never its original. `pending` until its
 * bytes are stored and checked against `sha256`; only a `ready` one is
 * shown, read or carried; `removed` while its bytes go, then dropped.
 * `messageId` is the question that carried it (chat-transcript.ts
 * `messageIdOf`), null while it waits for one.
 */
export const files = sqliteTable(
  "files",
  {
    id: text().primaryKey(),
    messageId: integer("message_id"),
    name: text().notNull(),
    type: text().$type<ChatFileType | ChatPictureType>().notNull(),
    /** The file's size as it was attached: what its person is shown. */
    bytes: integer().notNull(),
    /** The stored bytes' size: a picture's, or the length of a file's text. */
    storedBytes: integer("stored_bytes").notNull(),
    /** The stored bytes' SHA-256, as hex. */
    sha256: text().notNull(),
    state: text({ enum: ["pending", "ready", "removed"] }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("files_created").on(table.createdAt, table.id)]
);

/**
 * Audit events of changes to the chat made here (a file attached or
 * removed), each stored in the same transaction as its change, until the
 * object has delivered it to the audit log (`drainObjectOutbox` in
 * audit-outbox.ts): the same shape as every object's outbox.
 */
export const auditOutbox = sqliteTable("audit_outbox", {
  id: text().primaryKey(),
  event: text().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Writes to an App that the chat's agent asked for after the chat used
 * something only its person may read (held-app-calls.ts), held for that
 * person: the call exactly as the agent's code sent it, by its SHA-256,
 * which the person confirms. The request is emptied once it is decided,
 * or once it waited past its day (`lapsed`), when it is neither listed
 * nor confirmable.
 */
export const heldAppCalls = sqliteTable(
  "held_app_calls",
  {
    id: text().primaryKey(),
    agentId: text("agent_id").notNull(),
    personId: text("person_id").notNull(),
    appId: text("app_id").notNull(),
    /** The function's path and kind, as the request names them. */
    function: text().notNull(),
    kind: text().notNull(),
    /** The request, exactly as it would run; null once decided. */
    request: text(),
    /** The request's SHA-256, hex: what confirming names. */
    requestHash: text("request_hash").notNull(),
    heldAt: integer("held_at", { mode: "timestamp_ms" }).notNull(),
    status: text({
      enum: ["waiting", "confirmed", "declined", "lapsed", "withdrawn"],
    }).notNull(),
  },
  (table) => [index("held_app_calls_status").on(table.status, table.heldAt)]
);

/**
 * What the chat's agent has read from, each source once, for every model
 * request of the chat to carry as provenance (`recordSources`).
 */
export const sources = sqliteTable("sources", {
  sourceId: text("source_id").primaryKey(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * What each code run of the chat read from, each source once: what its
 * result rests on, withheld (`withheldAt`) once the person may no longer
 * read one of them.
 */
export const runSources = sqliteTable(
  "run_sources",
  {
    runId: text("run_id").notNull(),
    sourceId: text("source_id").notNull(),
    withheldAt: integer("withheld_at", { mode: "timestamp_ms" }),
  },
  (table) => [primaryKey({ columns: [table.runId, table.sourceId] })]
);

/** Most characters of a tool call's ID a run's record keeps. */
export const maxToolCallIdChars = 200;

/**
 * Every code run of the chat's agent, as evidence of what ran and how it
 * ended: its run ID (the lease its stubs answer to, random and never
 * reused), the tool call and the turn it ran for, the SHA-256 and length
 * of its module (never the module itself), the agent and runtime it ran
 * on, whether that runtime enforces the CPU limit, and its status:
 * `running` until it ends, then how it ended, or `interrupted` when a
 * restart ended it first. Nothing here is ever run again.
 */
export const codeRuns = sqliteTable(
  "code_runs",
  {
    id: text().primaryKey(),
    toolCallId: text("tool_call_id").notNull(),
    /** Null on a run its Workspace kept from before runs named their turn. */
    turnId: text("turn_id"),
    sourceHash: text("source_hash").notNull(),
    sourceChars: integer("source_chars").notNull(),
    agent: text().notNull(),
    compatibilityDate: text("compatibility_date").notNull(),
    runtime: text({ enum: ["cloudflare", "workerd"] }).notNull(),
    cpuLimit: text("cpu_limit", {
      enum: ["enforced", "cpu_limit_unsupported"],
    }).notNull(),
    status: text({ enum: ["running", ...codeRunStatuses] }).notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    /** The connections whose own words the run handed over without calling them. */
    outsideText: text("outside_text", { mode: "json" }).$type<
      OutsideTextNote[]
    >(),
  },
  (table) => [
    index("code_runs_started").on(table.startedAt),
    index("code_runs_running")
      .on(table.status)
      .where(sql`status = 'running'`),
  ]
);

/** What the chat's tool calls did, as its page shows them: each event once, in order. */
export const toolEvents = sqliteTable("tool_events", {
  id: integer().primaryKey({ autoIncrement: true }),
  callId: text("call_id").notNull(),
  event: text().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * What the chat worked on (chat-work.ts): each App or workflow its agent
 * set out to write, or its Build it made, once, as it last did: in turn
 * `turn_id` (null for Build it), in the code step or plan `call_id` the
 * chat's thread shows it in, at `at`. `id` is the order it last did so
 * in, the latest highest.
 */
export const work = sqliteTable(
  "work",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    subjectKind: text("subject_kind", { enum: subjectKinds }).notNull(),
    subjectId: text("subject_id").notNull(),
    turnId: text("turn_id"),
    callId: text("call_id"),
    at: integer({ mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("work_subject").on(table.subjectKind, table.subjectId),
  ]
);

/** How a chat's pending write stands (pending-write.ts has the states). */
export const pendingWriteStates = [
  "waiting",
  "approved",
  "declined",
  "carrying",
  "done",
  "closed",
] as const;

export type PendingWriteState = (typeof pendingWriteStates)[number];

/**
 * What a write's end tells the chat's agent (pending-write.ts): a note and
 * a turn of its own that hears it (`turn`), the note alone, which the turn
 * the person's message started hears (`note`), or nothing (`nothing`).
 */
export const pendingWriteTells = ["turn", "note", "nothing"] as const;

export type PendingWriteTell = (typeof pendingWriteTells)[number];

/**
 * The one write of the chat that waits for its person's OK, and how it
 * went (pending-write.ts): one row at most, by its fixed key (`slot`), so
 * the chat never has two. The held action as connect holds it (`id`), the
 * code step and run that held it and the turn they ran in; how it was
 * decided or ended (`decision`) and what that tells the chat's agent
 * (`tell`), set together by whatever decided or ended it; why it waits
 * again after a refused confirmation, and what it answered once carried
 * out.
 */
export const pendingWrite = sqliteTable(
  "pending_write",
  {
    slot: integer().primaryKey(),
    id: text().notNull(),
    step: text().notNull(),
    runId: text("run_id").notNull(),
    turnId: text("turn_id").notNull(),
    state: text({ enum: pendingWriteStates }).notNull(),
    decision: text({ mode: "json" }).$type<HeldDecisionValue>(),
    tell: text({ enum: pendingWriteTells }),
    reason: text(),
    answer: text({ mode: "json" }).$type<PendingWriteAnswer>(),
  },
  (table) => [check("pending_write_one", sql`${table.slot} = 1`)]
);

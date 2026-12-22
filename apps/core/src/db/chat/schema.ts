/**
 * A chat's own Durable Object SQLite (`ChatSession`), beside pi's tables
 * (`pi_`): what the chat holds besides its agent's history. One chat per
 * object, so no table names it. Migrates itself on first wake-up after a
 * release.
 */
import type { ChatFileType, ChatPictureType } from "@grasp-os/shared/chat";
import type {
  ChatQuestionCredential,
  ModelEffort,
} from "@grasp-os/shared/models";
import {
  chatAboutKinds,
  chatSubjectKinds,
  subjectKinds,
} from "@grasp-os/shared/subject";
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
import type { OutsideTextNote } from "../../outside-text.ts";

/** What an approved plan's build asks the chat's agent, as its person approved it. */
export interface PlanQuestion {
  text: string;
  model: string;
  effort?: ModelEffort | undefined;
  credential?: ChatQuestionCredential | undefined;
}

/**
 * What the chat keeps of its answers besides pi's entries, which are its
 * transcript (chat-transcript.ts): how long a response thought, as core
 * timed it from its stream, and how the person reacted to it, which the
 * model is told with their next question (chat-reactions.ts). By the
 * answer's message ID (`messageIdOf`).
 */
export const answers = sqliteTable("answers", {
  messageId: integer("message_id").primaryKey(),
  /** How long the model thought before the answer, in milliseconds. */
  thinkingMs: integer("thinking_ms"),
  /** The emoji the person reacted with. */
  rating: text(),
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
    /**
     * That the run held a write for its person (chat-code-runs.ts
     * `keepHeld`), for good: none of its calls after it runs, whatever
     * became of the write.
     */
    heldWrite: integer("held_write", { mode: "boolean" })
      .notNull()
      .default(false),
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
    subjectKind: text("subject_kind", { enum: chatSubjectKinds }).notNull(),
    subjectId: text("subject_id").notNull(),
    turnId: text("turn_id"),
    callId: text("call_id"),
    at: integer({ mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("work_subject").on(table.subjectKind, table.subjectId),
  ]
);

/**
 * That the chat waits on one write held for its person (pending-write.ts):
 * one row at most, by its fixed key (`slot`), so the chat never waits on
 * two. The held action as connect holds it (`id`), and the turn, code
 * step and run that held it. What became of it is connect's alone.
 */
export const pendingWrite = sqliteTable(
  "pending_write",
  {
    slot: integer().primaryKey(),
    id: text().notNull(),
    turnId: text("turn_id").notNull(),
    step: text().notNull(),
    runId: text("run_id").notNull(),
  },
  (table) => [check("pending_write_one", sql`${table.slot} = 1`)]
);

/**
 * What the chat is about, and its mode (chat-binding.ts): one row, written
 * with the chat's first question, or as Build it makes what the chat was
 * started to make, and its subject never changed after: an App, a
 * workflow, or the teammate the chat is with, of whom it keeps the ID
 * alone. Both null for a chat about nothing in particular, for good. No row: not decided yet (no
 * question, or a chat started to make something not made yet), or a chat
 * from before chats were bound, which stays about nothing. The one record
 * of what the chat's agent may change: its person's list only has a copy
 * (`Workspace.chatChanged`).
 */
export const binding = sqliteTable(
  "binding",
  {
    slot: integer().primaryKey(),
    subjectKind: text("subject_kind", { enum: chatAboutKinds }),
    subjectId: text("subject_id"),
    mode: text({ enum: ["default", "plan"] })
      .notNull()
      .default("default"),
  },
  (table) => [
    check("binding_one", sql`${table.slot} = 1`),
    check(
      "binding_subject",
      sql`(${table.subjectKind} IS NULL) = (${table.subjectId} IS NULL)`
    ),
  ]
);

/**
 * The chat's latest plan of a change to its App (`writeAppPlan`), one row:
 * the call that wrote it, the App, and the revision of that App's draft an
 * approval of it counts for (`base_revision`), with the paths changed since
 * it was written that its person has to see before they approve (`changed`).
 * `state` is `pending` until its person decides; `approved` from their
 * approval until a turn that isn't its build's comes after it; then `built`;
 * `cancelled` once Plan mode was left without one. An approved one has the revision approved, its
 * build's turn (`build_turn_id`, its request ID in pi, so it starts once),
 * what that turn asks (`question`, until pi has it), the turns that went on
 * with it since (`continued_turns`), and the revision its next write must be
 * over (`next_revision`). That first turn's ID names the approval: another
 * approval of the same plan has another.
 */
export const appPlan = sqliteTable(
  "app_plan",
  {
    slot: integer().primaryKey(),
    callId: text("call_id").notNull(),
    appId: text("app_id").notNull(),
    baseRevision: integer("base_revision").notNull(),
    changed: text({ mode: "json" }).$type<string[]>().notNull(),
    state: text({
      enum: ["pending", "approved", "built", "cancelled"],
    }).notNull(),
    approvedRevision: integer("approved_revision"),
    buildTurnId: text("build_turn_id"),
    question: text({ mode: "json" }).$type<PlanQuestion>(),
    continuedTurns: text("continued_turns", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    nextRevision: integer("next_revision"),
  },
  (table) => [check("app_plan_one", sql`${table.slot} = 1`)]
);

/**
 * What the chat itself had made: by Build it, each part of a plan
 * (`plan_call_id`) under the ID it is made with, kept before it is made, so
 * a build broken off goes on with the same ones; or by its agent, a
 * connector, with no plan. `made` once it is there. Besides its own
 * subject, all a bound chat's agent may change.
 */
export const made = sqliteTable(
  "made",
  {
    subjectKind: text("subject_kind", { enum: subjectKinds }).notNull(),
    subjectId: text("subject_id").notNull(),
    planCallId: text("plan_call_id"),
    /** What it is called, once it is made. */
    name: text(),
    made: integer({ mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.subjectKind, table.subjectId] }),
    uniqueIndex("made_part").on(table.planCallId, table.subjectKind),
  ]
);

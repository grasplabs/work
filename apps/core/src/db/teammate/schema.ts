import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/sqlite-core";

export { auditOutbox } from "../object-outbox.ts";
export const meta = sqliteTable(
  "meta",
  {
    singleton: integer("singleton").primaryKey(),
    teammateId: text("teammate_id").notNull().unique(),
    nextVersion: integer("next_version").notNull(),
    terminal: integer("terminal").notNull().default(0),
    prepareUntil: integer("prepare_until"),
  },
  () => [
    check(
      "meta_valid_0",
      sql`singleton=1 and terminal in (0,1) and next_version>=0`
    ),
  ]
);
export const threads = sqliteTable(
  "threads",
  {
    id: text("id").primaryKey(),
    contact: text("contact"),
    contactHash: text("contact_hash"),
    personId: text("person_id"),
    audience: text("audience").notNull(),
    subject: text("subject").notNull(),
  },
  (t) => [
    index("threads_contact_hash_id_idx").on(t.contactHash, t.id),
    index("threads_person_id_id_idx").on(t.personId, t.id),
    check("threads_valid_0", sql`audience in ('member','outside','former')`),
    check(
      "threads_valid_1",
      sql`(audience='member')=(person_id is not null) and (audience='former')=(contact is null)`
    ),
  ]
);
export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull().unique(),
    inputHash: text("input_hash").notNull(),
    personId: text("person_id"),
    // The workflow whose step asked for it, for that person, and the run it
    // did in; null where they asked themselves.
    workflow: text("workflow"),
    run: text("run"),
    body: text("body").notNull(),
    files: text("files").notNull(),
    suggestTimes: integer("suggest_times"),
  },
  (t) => [
    index("messages_input_hash_person_id_idx").on(t.inputHash, t.personId),
    index("messages_workflow_idx")
      .on(t.workflow)
      .where(sql`workflow is not null`),
    check(
      "messages_valid_0",
      sql`suggest_times in (0,1) and json_valid(files)`
    ),
    uniqueIndex("messages_thread_key").on(t.threadId, t.id),
  ]
);
export const drafts = sqliteTable(
  "drafts",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    state: text("state").notNull(),
    revision: integer("revision").notNull(),
    copiedBy: text("copied_by"),
    copiedAt: integer("copied_at"),
    copiedEdited: integer("copied_edited"),
    settledAt: integer("settled_at"),
    // What it is being written for, kept so that one still waiting its turn
    // outlives a restart. Its turn came once it has a lease.
    job: text("job"),
    leaseUntil: integer("lease_until"),
    body: text("body"),
    proof: text("proof"),
    reasons: text("reasons").notNull(),
    failure: text("failure"),
    failureCode: text("failure_code"),
    mail: text("mail"),
    mailDue: integer("mail_due"),
    decidedBy: text("decided_by"),
    syncVersion: integer("sync_version").notNull(),
    syncDue: integer("sync_due"),
    syncAttempts: integer("sync_attempts").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    // The line of the playbook that how it was corrected taught, and what
    // its owner said to it (teammates/lessons.ts `Taught`).
    lesson: text("lesson"),
  },
  (t) => [
    index("drafts_state_lease_until_idx").on(t.state, t.leaseUntil),
    index("drafts_sync_due_id_idx").on(t.syncDue, t.id),
    index("drafts_sync_version_idx").on(t.syncVersion),
    index("drafts_thread_id_updated_at_id_idx").on(
      t.threadId,
      t.updatedAt,
      t.id
    ),
    index("drafts_message_id_idx").on(t.messageId),
    // A page of the open or the settled drafts, the latest first (`threads`,
    // teammates/teammate.ts), which must spell the expression the same.
    index("drafts_settled_updated_at_id_idx").on(
      sql`(settled_at is not null)`,
      t.updatedAt,
      t.id
    ),
    index("drafts_copied_by_idx").on(t.copiedBy),
    check(
      "drafts_history",
      sql`(copied_at is null)=(copied_by is null) and (copied_at is null)=(copied_edited is null) and copied_edited in (0,1) and (state in ('done','dismissed'))=(settled_at is not null)`
    ),
    index("drafts_mail_due_idx").on(t.mailDue),
    index("drafts_decided_by_idx").on(t.decidedBy),
    index("drafts_lesson_idx")
      .on(t.updatedAt)
      .where(sql`lesson is not null`),
    check(
      "drafts_valid_0",
      sql`state in ('writing','review','dismissed','done') and revision>0 and sync_version>0 and sync_attempts>=0`
    ),
    check(
      "drafts_valid_1",
      sql`(state='writing')=(job is not null) and (job is null or json_valid(job)) and (state='writing' or lease_until is null)`
    ),
    check(
      "drafts_valid_2",
      sql`json_valid(reasons) and (proof is null or json_valid(proof)) and (failure is null or failure in ('writing','prices')) and (failure_code is null or failure is 'writing')`
    ),
    uniqueIndex("drafts_open_thread")
      .on(t.threadId)
      .where(sql`state in ('review','writing')`),
    foreignKey({
      columns: [t.threadId, t.messageId],
      foreignColumns: [messages.threadId, messages.id],
    }).onDelete("cascade"),
  ]
);
export const playbookVersions = sqliteTable(
  "playbook_versions",
  {
    version: integer("version").primaryKey(),
    body: text("body").notNull(),
    updatedBy: text("updated_by"),
    createdAt: integer("created_at").notNull(),
    // Whether it only adds a line learned from corrections: what was written
    // from the version before it still stands.
    learned: integer("learned").notNull().default(0),
  },
  (t) => [
    index("playbook_versions_updated_by_version_idx").on(
      t.updatedBy,
      t.version
    ),
    check("playbook_versions_valid_0", sql`version>0`),
  ]
);
/**
 * What whoever checks its replies had the Soul keep about one person
 * (teammates/teammate.ts `tell`).
 */
export const facts = sqliteTable(
  "facts",
  {
    id: text("id").primaryKey(),
    // The one address it is about, and the colleague whose that is.
    contactHash: text("contact_hash").notNull(),
    aboutId: text("about_id"),
    // Who said so.
    personId: text("person_id").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("facts_contact_hash_created_at_idx").on(t.contactHash, t.createdAt),
  ]
);
export const erasureCleanup = sqliteTable(
  "erasure_cleanup",
  {
    kind: text("kind").notNull(),
    lookup: text("lookup").notNull(),
    operationId: text("operation_id").notNull(),
    floor: integer("floor"),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.lookup] }),
    index("erasure_cleanup_operation_id_idx").on(t.operationId),
    check(
      "erasure_cleanup_valid_0",
      sql`kind in ('person','address','projection','request')`
    ),
  ]
);
/**
 * Threads that began unaddressed (so a chat may hold a pin by their thread ID)
 * and were later addressed, kept across draft retention so contact or person
 * erasure still erases those chat pins. Holds only opaque IDs and keyed hashes.
 */
export const addressedThreads = sqliteTable(
  "addressed_threads",
  {
    threadId: text("thread_id").primaryKey(),
    contactHash: text("contact_hash"),
    personId: text("person_id"),
  },
  (t) => [
    index("addressed_threads_contact_hash_idx").on(t.contactHash),
    index("addressed_threads_person_id_idx").on(t.personId),
    check(
      "addressed_threads_valid_0",
      sql`contact_hash is not null or person_id is not null`
    ),
  ]
);

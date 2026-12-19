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
    epoch: integer("epoch").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("threads_contact_hash_id_idx").on(t.contactHash, t.id),
    index("threads_person_id_id_idx").on(t.personId, t.id),
    index("threads_updated_at_id_idx").on(t.updatedAt, t.id),
    check(
      "threads_valid_0",
      sql`epoch>0 and audience in ('member','outside','former')`
    ),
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
    kind: text("kind").notNull(),
    requestKey: text("request_key").notNull().unique(),
    inputHash: text("input_hash").notNull(),
    personId: text("person_id"),
    sender: text("sender"),
    recipient: text("recipient"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    files: text("files").notNull(),
    suggestTimes: integer("suggest_times"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("messages_thread_id_created_at_id_idx").on(
      t.threadId,
      t.createdAt,
      t.id
    ),
    index("messages_person_id_id_idx").on(t.personId, t.id),
    check(
      "messages_valid_0",
      sql`kind='assignment' and suggest_times in (0,1) and json_valid(files)`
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
    epoch: integer("epoch").notNull(),
    copiedBy: text("copied_by"),
    copiedAt: integer("copied_at"),
    copiedEdited: integer("copied_edited"),
    settledAt: integer("settled_at"),
    attempt: text("attempt"),
    leaseUntil: integer("lease_until"),
    body: text("body"),
    proof: text("proof"),
    reasons: text("reasons").notNull(),
    failure: text("failure"),
    decidedBy: text("decided_by"),
    syncVersion: integer("sync_version").notNull(),
    syncDue: integer("sync_due"),
    syncAttempts: integer("sync_attempts").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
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
    index("drafts_copied_by_idx").on(t.copiedBy),
    check(
      "drafts_history",
      sql`(copied_at is null)=(copied_by is null) and (copied_at is null)=(copied_edited is null) and copied_edited in (0,1) and (state in ('done','dismissed'))=(settled_at is not null)`
    ),
    index("drafts_decided_by_idx").on(t.decidedBy),
    check(
      "drafts_valid_0",
      sql`state in ('writing','review','dismissed','done') and revision>0 and epoch>0 and sync_version>0 and sync_attempts>=0`
    ),
    check(
      "drafts_valid_1",
      sql`(state='writing')=(attempt is not null) and (state='writing')=(lease_until is not null)`
    ),
    check(
      "drafts_valid_2",
      sql`json_valid(reasons) and (proof is null or json_valid(proof)) and (failure is null or failure in ('writing','prices'))`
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
  },
  (t) => [
    index("playbook_versions_updated_by_version_idx").on(
      t.updatedBy,
      t.version
    ),
    check("playbook_versions_valid_0", sql`version>0`),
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

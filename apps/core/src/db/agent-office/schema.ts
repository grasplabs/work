import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export { auditOutbox } from "../object-outbox.ts";

/** Singleton metadata and GDPR erasure tombstone guard for this AgentOffice. */
export const officeMeta = sqliteTable("office_meta", {
  singleton: integer().primaryKey(),
  principal: text().notNull(),
  generation: integer().notNull().default(1),
  erasedAt: integer("erased_at"),
  erasedReason: text("erased_reason"),
  erasurePending: integer("erasure_pending").notNull().default(0),
  connectFenceTarget: integer("connect_fence_target").notNull().default(0),
  connectFenceAcked: integer("connect_fence_acked").notNull().default(0),
  alarmBackoffAttempts: integer("alarm_backoff_attempts").notNull().default(0),
  alarmBackoffUntil: integer("alarm_backoff_until"),
  homeSyncSeq: integer("home_sync_seq").notNull().default(0),
});

/**
 * Teammate-owned versioned playbook stored strictly inside its AgentOffice DO
 * (never bypassing company-wide Brain skill admin approval).
 */
export const officePlaybook = sqliteTable("office_playbook", {
  singleton: integer().primaryKey(),
  skillName: text("skill_name").notNull(),
  version: integer().notNull().default(1),
  text: text().notNull(),
  updatedAt: integer("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

/** Tombstone ledger of erased people so late jobs never recreate their records. */
export const officeErasedPeople = sqliteTable("office_erased_people", {
  personId: text("person_id").primaryKey(),
  emailHash: text("email_hash"),
  erasedAt: integer("erased_at").notNull(),
});

/** Conversation threads owned by this Teammate's AgentOffice. */
export const officeThreads = sqliteTable(
  "office_threads",
  {
    threadId: text("thread_id").primaryKey(),
    contact: text().notNull(),
    subject: text().notNull(),
    known: integer().notNull().default(0),
    external: integer().notNull().default(1),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: integer("last_message_at").notNull(),
    preview: text().notNull().default(""),
    followUpRunId: text("follow_up_run_id"),
  },
  (table) => [
    index("office_threads_last_idx").on(table.lastMessageAt, table.threadId),
  ]
);

/** Chronological inbound and outbound messages in this AgentOffice. */
export const officeMessages = sqliteTable(
  "office_messages",
  {
    seq: integer().primaryKey({ autoIncrement: true }),
    id: text().notNull().unique(),
    threadId: text("thread_id").notNull(),
    direction: text({ enum: ["inbound", "outbound"] }).notNull(),
    sender: text().notNull(),
    recipient: text().notNull(),
    subject: text().notNull(),
    body: text().notNull(),
    messageId: text("message_id").notNull(),
    inReplyTo: text("in_reply_to"),
    badge: text(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("office_messages_thread_idx").on(table.threadId, table.seq),
    index("office_messages_message_id_idx").on(table.messageId),
  ]
);

/** Immutable-revision proposals owned by this AgentOffice. */
export const officeProposals = sqliteTable(
  "office_proposals",
  {
    seq: integer().primaryKey({ autoIncrement: true }),
    id: text().notNull().unique(),
    revision: integer().notNull().default(1),
    generation: integer().notNull(),
    principal: text().notNull(),
    sponsor: text().notNull(),
    requesterJson: text("requester_json").notNull(),
    audienceJson: text("audience_json").notNull(),
    status: text().notNull(),
    trustMode: text("trust_mode").notNull(),
    effectiveTrustMode: text("effective_trust_mode").notNull(),
    forcedAsksFirstReason: text("forced_asks_first_reason"),
    threadId: text("thread_id").notNull(),
    triggerMessageId: text("trigger_message_id"),
    fromAddress: text("from_address").notNull(),
    recipient: text().notNull(),
    ccJson: text("cc_json").notNull().default("[]"),
    subject: text().notNull(),
    draftBody: text("draft_body").notNull(),
    approvedBody: text("approved_body"),
    proposalHash: text("proposal_hash").notNull(),
    approvedHash: text("approved_hash"),
    evidenceJson: text("evidence_json").notNull(),
    taskInstruction: text("task_instruction"),
    allowedConnectionActionsJson: text("allowed_connection_actions_json"),
    wasAutonomous: integer("was_autonomous").notNull().default(0),
    dismissedFromStatus: text("dismissed_from_status"),
    receiptJson: text("receipt_json"),
    failureCode: text("failure_code"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    decidedAt: integer("decided_at"),
    decidedBy: text("decided_by"),
  },
  (table) => [
    index("office_proposals_status_idx").on(table.status, table.createdAt),
    index("office_proposals_gen_idx").on(table.generation, table.status),
    index("office_proposals_seq_idx").on(table.seq, table.id),
  ]
);

/**
 * Durable dispatch recovery jobs: approvals dispatch immediately via `waitUntil`,
 * while DO alarms strictly recover crashes and run bounded jittered retries.
 */
export const officeDispatchJobs = sqliteTable(
  "office_dispatch_jobs",
  {
    proposalId: text("proposal_id").primaryKey(),
    generation: integer().notNull(),
    revision: integer().notNull(),
    deliveryKey: text("delivery_key").notNull(),
    attempt: integer().notNull().default(0),
    transientFailures: integer("transient_failures").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at").notNull(),
    status: text({
      enum: ["pending", "in_flight", "unknown_outcome", "done", "failed"],
    }).notNull(),
    lastError: text("last_error"),
  },
  (table) => [
    index("office_dispatch_jobs_due_idx").on(table.status, table.nextAttemptAt),
  ]
);

/** Local dev verified dispatch capture receipts when running without external SMTP. */
export const officeLocalCaptures = sqliteTable("office_local_captures", {
  deliveryKey: text("delivery_key").primaryKey(),
  proposalId: text("proposal_id").notNull(),
  fromAddress: text("from_address").notNull(),
  toAddress: text("to_address").notNull(),
  subject: text().notNull(),
  body: text().notNull(),
  messageId: text("message_id").notNull(),
  capturedAt: integer("captured_at").notNull(),
});

/** Erased proposal IDs awaiting D1 Home projection cleanup, cleared only after D1 delete succeeds. */
export const officeErasedProposalCleanup = sqliteTable(
  "office_erased_proposal_cleanup",
  {
    proposalId: text("proposal_id").primaryKey(),
    createdAt: integer("created_at").notNull(),
  }
);

/** Pending D1 Home-index writes/deletes, drained by alarm on transient D1 failure. */
export const officeHomeSync = sqliteTable("office_home_sync", {
  proposalId: text("proposal_id").primaryKey(),
  action: text({ enum: ["upsert", "delete"] }).notNull(),
  waitingStatus: text("waiting_status"),
  syncVersion: integer("sync_version").notNull().default(1),
  attempts: integer().notNull().default(0),
  nextAttemptAt: integer("next_attempt_at").notNull(),
});

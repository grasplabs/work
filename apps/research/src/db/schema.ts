/**
 * Grasp Research's one database: the SQLite of its single `InterviewLab`
 * Durable Object (src/interview-lab.ts), which migrates itself as it starts. It
 * holds the study's settings, its interviewer versions and personas, every
 * interview with its recordings' index, the anonymous benchmarks expired
 * interviews leave, the email rate limits and the staff access log. The
 * recordings themselves are in R2 (`RESEARCH_AUDIO`).
 */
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

/**
 * The study's one row (`id` 1): whether it is paused, whether anyone may
 * sign up, which interviewer versions public sign-ups are randomly given
 * (labels of `interviewer_versions`, as JSON), how long a consented
 * interview is kept, how many invitations may be mailed a day, and which
 * staff member changed it last and when (null until one does).
 */
export const settings = sqliteTable(
  "settings",
  {
    id: integer().primaryKey(),
    paused: integer({ mode: "boolean" }).notNull(),
    registrationOpen: integer("registration_open", {
      mode: "boolean",
    }).notNull(),
    activeVersionsJson: text("active_versions_json").notNull(),
    retentionDays: integer("retention_days").notNull(),
    dailyLimit: integer("daily_limit").notNull(),
    updatedAt: integer("updated_at"),
    updatedBy: text("updated_by"),
  },
  (table) => [check("settings_singleton", sql`${table.id} = 1`)]
);

/**
 * An interviewer version: an ElevenLabs agent and the public labels of
 * its prompt, model, voice and conversation settings, under a label that
 * is never reused. Immutable once added; archiving it stops new
 * invitations and sign-ups from using it, while interviews already issued
 * with it go on and their results stay comparable. Research checks with
 * ElevenLabs when adding a version that it stores no recording and
 * keeps the conversation at most
 * `provider_retention_days` (0 to 30), as the participant notice says.
 */
export const interviewerVersions = sqliteTable(
  "interviewer_versions",
  {
    label: text().primaryKey(),
    agentId: text("agent_id").notNull(),
    promptVersion: text("prompt_version").notNull(),
    model: text().notNull(),
    voice: text().notNull(),
    conversationSettings: text("conversation_settings").notNull(),
    providerRecordingOff: integer("provider_recording_off", {
      mode: "boolean",
    }).notNull(),
    providerRetentionDays: integer("provider_retention_days").notNull(),
    // Unknown on older rows. A local fingerprint is not a provider ID,
    // and scheduled deletion at zero days is not zero retention mode.
    providerVersionId: text("provider_version_id"),
    zeroRetentionMode: integer("zero_retention_mode", { mode: "boolean" }),
    createdAt: integer("created_at").notNull(),
    createdBy: text("created_by").notNull(),
    archivedAt: integer("archived_at"),
    archivedBy: text("archived_by"),
  },
  (table) => [
    check(
      "interviewer_versions_recording_off",
      sql`${table.providerRecordingOff} = 1`
    ),
    check(
      "interviewer_versions_retention",
      sql`${table.providerRetentionDays} BETWEEN 0 AND 30`
    ),
  ]
);

/**
 * A persona: a fictional role participants can play, at its current
 * revision, and when staff archived it (null while it is offered).
 */
export const personas = sqliteTable("personas", {
  id: text().primaryKey(),
  version: integer().notNull(),
  archivedAt: integer("archived_at"),
});

/**
 * Every revision of a persona, the current one included: its profile,
 * background and facts (`PersonaInput`, as JSON). Never changed once
 * written: an interview pins the revision it was played with.
 */
export const personaRevisions = sqliteTable(
  "persona_revisions",
  {
    personaId: text("persona_id")
      .notNull()
      .references(() => personas.id),
    version: integer().notNull(),
    dataJson: text("data_json").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.personaId, table.version] })]
);

/**
 * Every interview, by its random ID, in the order issued (`seq`, which
 * the staff list pages by). `record_json` is the interview itself
 * (`Stored`, interviews.ts); `row_json` the staff list's row made from it, as
 * `row_rev` of `rowOf` made it. When each is due: deletion
 * (`expires_at`), erasure of its contact details (`contact_expires_at`)
 * and its automatic review (`review_due_at`). `recipient_email`, the
 * address it was mailed to (lower case) until that erasure, finds a
 * returning participant. The live call's state is kept in columns of its
 * own, so a heartbeat or a recorded clip writes a few numbers rather
 * than the whole interview: the call's pass and lease (`voice_*`), the
 * last upload a closed call may still make (`upload_*`), the characters
 * of the guide's speech spent and the milliseconds recorded.
 */
export const interviews = sqliteTable(
  "interviews",
  {
    id: text().primaryKey(),
    seq: integer().notNull().unique(),
    expiresAt: integer("expires_at").notNull(),
    contactExpiresAt: integer("contact_expires_at"),
    reviewDueAt: integer("review_due_at"),
    recipientEmail: text("recipient_email"),
    rowRev: integer("row_rev").notNull(),
    rowJson: text("row_json").notNull(),
    recordJson: text("record_json").notNull(),
    voicePass: text("voice_pass"),
    voiceUntil: integer("voice_until"),
    voiceDeadline: integer("voice_deadline"),
    uploadPass: text("upload_pass"),
    uploadUntil: integer("upload_until"),
    speechCharacters: integer("speech_characters").notNull(),
    recordedMs: integer("recorded_ms"),
  },
  (table) => [
    index("interviews_expires_at_idx").on(table.expiresAt),
    index("interviews_contact_expires_at_idx")
      .on(table.contactExpiresAt)
      .where(sql`${table.contactExpiresAt} IS NOT NULL`),
    index("interviews_review_due_at_idx")
      .on(table.reviewDueAt)
      .where(sql`${table.reviewDueAt} IS NOT NULL`),
    index("interviews_recipient_email_idx")
      .on(table.recipientEmail)
      .where(sql`${table.recipientEmail} IS NOT NULL`),
  ]
);

/**
 * Each recorded clip, by the R2 key its attempt wrote (`object_key`). A
 * clip is `pending` while its upload is under way, `stored` once it is
 * durable, and `deleting` once its interview, call or consent is gone,
 * when everything but its key and deadline is already erased. A pending
 * or deleting clip has its deadline (`cleanup_at`), when the alarm
 * deletes its object, whatever happened to the upload.
 */
export const audioClips = sqliteTable(
  "audio_clips",
  {
    objectKey: text("object_key").primaryKey(),
    interviewId: text("interview_id"),
    clipId: text("clip_id"),
    attempt: integer(),
    status: text({ enum: ["pending", "stored", "deleting"] }).notNull(),
    channels: integer(),
    durationMs: integer("duration_ms"),
    sizeBytes: integer("size_bytes"),
    sha256: text(),
    recordedAt: integer("recorded_at"),
    cleanupAt: integer("cleanup_at"),
  },
  (table) => [
    uniqueIndex("audio_clips_interview_clip_idx").on(
      table.interviewId,
      table.clipId
    ),
    index("audio_clips_cleanup_at_idx")
      .on(table.cleanupAt)
      .where(sql`${table.cleanupAt} IS NOT NULL`),
  ]
);

/**
 * What an expired interview agreed to under the "benchmarked" terms leaves
 * behind (`AnonymousBenchmark`, as JSON). Keyed by a random ID and stored
 * without a rowid, so not even the storage order says when interviews
 * expired; read in the order of the data. Drizzle can't declare WITHOUT
 * ROWID: its migration (0000_research.sql) says so by hand, and a later
 * migration that rebuilds this table must too.
 */
export const benchmarks = sqliteTable("benchmarks", {
  id: text().primaryKey(),
  dataJson: text("data_json").notNull(),
});

/**
 * The invitation mail's rate limits, by key (the day's budget, a hashed
 * address or a hashed IP): how many were spent, until when.
 */
export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text().primaryKey(),
    count: integer().notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [index("rate_limits_expires_at_idx").on(table.expiresAt)]
);

/**
 * Staff access, kept 30 days independently of what was accessed: who did
 * what, when, to which interview by its random ID (null for the study as
 * a whole: the list, the settings, personas and versions). Never a copy
 * of a participant's data.
 */
export const accessLog = sqliteTable(
  "access_log",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    interviewId: text("interview_id"),
    staffEmail: text("staff_email").notNull(),
    action: text().notNull(),
    accessedAt: integer("accessed_at").notNull(),
  },
  (table) => [
    index("access_log_interview_idx").on(table.interviewId, table.accessedAt),
    index("access_log_accessed_at_idx").on(table.accessedAt),
  ]
);

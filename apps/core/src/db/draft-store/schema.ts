/**
 * A draft's own SQLite, in the object of the App or workflow it drafts
 * (draft-store.ts): its revision, its checkpoints, their contents, and
 * the version it is over. Migrates itself on first wake-up after a
 * release.
 */
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * The draft, one row: the version it is over, its revision, its newest
 * checkpoint (`head`, which holds its changes), and the last generation
 * of its subject it followed (draft-store.ts, the fence).
 */
export const draft = sqliteTable("draft", {
  id: integer().primaryKey(),
  base: integer(),
  revision: integer().notNull(),
  /** The newest checkpoint's number: the draft's changes. 0 for none. */
  head: integer().notNull(),
  generation: integer().notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  updatedBy: text("updated_by"),
});

/**
 * Each checkpoint: the draft as one agent turn left it, as one person's
 * edit left it, or as a restore, discard, publish or roll back made it.
 * `files` maps each changed path to its content's SHA-256 (`blobs`), null
 * for a deleted one.
 */
export const checkpoints = sqliteTable(
  "checkpoints",
  {
    number: integer().primaryKey(),
    revision: integer().notNull(),
    base: integer(),
    /** The SHA-256 of an App's own definition (`blobs`); null for its base's. */
    definition: text(),
    files: text({ mode: "json" })
      .$type<Record<string, string | null>>()
      .notNull(),
    /** Null when it follows a version a release before made live, by whom unknown. */
    personId: text("person_id"),
    workspaceId: text("workspace_id"),
    chatId: text("chat_id"),
    turnId: text("turn_id"),
    callId: text("call_id"),
    restoredFrom: integer("restored_from"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /**
     * The key of the change that kept it, and the SHA-256 of what that
     * change asked: the same change sent again is answered with it, another
     * under the same key refused. Null for one the store kept itself (the
     * fence). An amended checkpoint holds its latest change's.
     */
    changeKey: text("change_key"),
    changeHash: text("change_hash"),
  },
  (table) => [index("checkpoints_change_key").on(table.changeKey)]
);

/** What the checkpoints hold, each content once, by its SHA-256. */
export const blobs = sqliteTable("blobs", {
  sha256: text().primaryKey(),
  content: text().notNull(),
});

/**
 * The version the draft is over, one row, kept so a read or a write
 * doesn't fetch it again: its own definition, and its files in
 * `base_files`, one row each (a whole App's would pass a row's limit).
 */
export const base = sqliteTable("base", {
  id: integer().primaryKey(),
  version: integer().notNull(),
  definition: text(),
});

export const baseFiles = sqliteTable("base_files", {
  path: text().primaryKey(),
  content: text().notNull(),
});

/**
 * Audit events of changes here, each stored in the same transaction as its
 * change, until the object has delivered it to the audit log
 * (`drainObjectOutbox` in audit-outbox.ts).
 */
export const auditOutbox = sqliteTable("audit_outbox", {
  id: text().primaryKey(),
  event: text().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

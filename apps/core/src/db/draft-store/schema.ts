/**
 * A draft's own SQLite, in the object of the App or workflow it drafts
 * (draft-store.ts): its revision, its checkpoints, their contents, and
 * the version it is over; and, for an App's draft, what its gate built of
 * it (app-gate.ts), which a workflow's draft leaves empty. Migrates itself
 * on first wake-up after a release.
 */
import {
  customType,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

import type { GateBuilds } from "../../app-gate.ts";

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
 * edit left it, or as a restore, discard or publish made it.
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
    /**
     * Whether a discard kept it: the draft emptied, the checkpoints before
     * it kept to restore, so History goes on listing them past it.
     */
    discard: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * Whether it is the draft as a publish left it: kept by the fence as
     * the draft moved onto the version gone live, or the claim of a publish
     * of the draft as it was, once that version went live. History lists
     * nothing older, and nothing older is kept.
     */
    published: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * Whether it is the draft as it was before a publish made elsewhere set
     * some of its changes aside (`setAside`): kept past every publish, so
     * the person loses nothing, until they discard it or the draft is
     * erased.
     */
    kept: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * The paths (and `definition`, for the data model) a publish made
     * elsewhere changed as this draft did, whose live content the draft
     * took in place of its own (draft-store.ts, the fence); null for none.
     */
    setAside: text("set_aside", { mode: "json" }).$type<string[]>(),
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

/**
 * The chats that worked on the draft, by workspace: each chat's newest
 * checkpoint number, kept with every checkpoint a chat's agent writes or
 * makes, so the fact outlives the checkpoints a publish lets go; at most
 * `chatsPerWorkspace` per workspace, the newest (draft-store.ts).
 */
export const chats = sqliteTable(
  "chats",
  {
    workspaceId: text("workspace_id").notNull(),
    chatId: text("chat_id").notNull(),
    last: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.chatId] })]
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

export { auditOutbox } from "../object-outbox.ts";

/**
 * What the toolchain made of one module (the compiler's increments.ts) or
 * one file's lint, as JSON, under the key the compiler works out for it:
 * exactly the set the latest gate used, replaced at each gate, each
 * under the toolchain that made it (app-gate.ts `storedKey`).
 */
export const buildRecords = sqliteTable("build_records", {
  key: text().primaryKey(),
  kind: text({ enum: ["module", "lint"] }).notNull(),
  text: text().notNull(),
});

/**
 * The gate's verdict of the draft at one revision over one base, by one
 * toolchain (`sealedBy`), against the App's approved packages as they
 * were (`approval`: the graph of its latest approval, null for none):
 * every build's findings. Only the newest is kept; a verdict the gate
 * couldn't reach (a build that couldn't run or finish) is never kept.
 */
export const gateResults = sqliteTable("gate_results", {
  revision: integer().primaryKey(),
  base: integer(),
  toolchain: text().notNull(),
  approval: text(),
  outcome: text({ enum: ["passed", "refused"] }).notNull(),
  builds: text({ mode: "json" }).$type<GateBuilds>().notNull(),
});

/** Bytes, as SQLite keeps a blob and the object's storage answers one (an `ArrayBuffer`). */
const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer }>({
  dataType: () => "blob",
  toDriver: (value) => new Uint8Array(value).buffer,
  fromDriver: (value) => new Uint8Array(value),
});

/**
 * Each type check's state for the next check of the same request (an
 * incremental one, tsc's `.tsbuildinfo`), one row per check (`pages`
 * today), replaced whenever a check of it ran to its conclusion and never
 * kept beside another: what the gate checked last of the draft over
 * `base`, by one toolchain (`compilerVersion`), of one request's options
 * (`request`, their digest). A check that doesn't match all three checks
 * whole (app-gate.ts `checkState`).
 */
export const checkStates = sqliteTable("check_states", {
  check: text().primaryKey(),
  base: integer().notNull(),
  toolchain: text().notNull(),
  request: text().notNull(),
  state: bytes().notNull(),
});

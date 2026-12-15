/**
 * The study as it was stored before this schema (December 2026): raw
 * SQLite tables beside the Durable Object's key-value storage, which held
 * each interview, its list row, the settings, the personas and the
 * interviewer versions pinned when first used. An object that still has
 * them sets its tables aside before its first migration (`setAside`), so
 * the schema's own tables of the same names start empty, and moves
 * everything over once migrated (`importLegacy`), losing nothing. Remove
 * this module in the first release after every stage's object upgraded.
 */
import type {
  AnonymousBenchmark,
  PersonaInput,
  PersonaVersion,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { settingsRow } from "../catalog.ts";
import { InterviewStore } from "../interviews.ts";
import { coarseBenchmark } from "../record.ts";
import type { StudyInterview } from "../record.ts";
import {
  accessLog,
  audioClips,
  benchmarks,
  interviewerVersions,
  personaRevisions,
  personas,
  rateLimits,
  settings,
} from "./schema.ts";

/** The tables the study kept before this schema. */
const legacyTables = [
  "interviews",
  "recipients",
  "audio",
  "audio_cleanup",
  "access_log",
  "email_limits",
  "anonymous_benchmarks",
] as const;
const aside = (table: string) => `_legacy_${table}`;
type Database = DrizzleSqliteDODatabase;
/** Who added the interviewer versions imported from the old pins. */
export const legacyAuthor = "LAB_AGENTS";

const tablesOf = (sql: SqlStorage) =>
  new Set(
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      )
      .toArray()
      .map(({ name }) => name)
  );

/**
 * Before the first migration: renames each table the study kept before
 * this schema to `_legacy_<name>`, and drops their indexes, so the
 * migration makes the schema's tables and indexes under their own names.
 * Nothing for an object already migrated or a new one.
 */
export const setAside = (storage: DurableObjectStorage) => {
  const { sql } = storage;
  storage.transactionSync(() => {
    const tables = tablesOf(sql);
    if (tables.has("__drizzle_migrations")) {
      return;
    }
    for (const table of legacyTables.filter((name) => tables.has(name))) {
      for (const { name } of sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL",
          table
        )
        .toArray()) {
        sql.exec(`DROP INDEX "${name}"`);
      }
      sql.exec(`ALTER TABLE "${table}" RENAME TO "${aside(table)}"`);
    }
  });
};

const rowsOf = <T extends Record<string, SqlStorageValue>>(
  sql: SqlStorage,
  tables: ReadonlySet<string>,
  table: (typeof legacyTables)[number]
): T[] =>
  tables.has(aside(table))
    ? sql.exec<T>(`SELECT * FROM "${aside(table)}"`).toArray()
    : [];

/** The interviewer an interview pinned when its version was first used. */
type Pin =
  | string
  | {
      agent: string;
      promptVersion?: string;
      model?: string;
      voice?: string;
      conversationSettings?: string;
    };

/** What the key-value storage held under each prefix. */
interface Prefixed {
  "version:": Pin;
  "persona:": PersonaVersion;
  "revision:": PersonaVersion;
}

type Entries = readonly (readonly [string, unknown])[];

// SAFETY: each key-value entry the study wrote held the one type its key
// names: its keys were its own, and nothing else wrote them.
/** The entries under `prefix`, by the rest of their key. */
const under = <P extends keyof Prefixed>(
  entries: Entries,
  prefix: P
): (readonly [string, Prefixed[P]])[] =>
  entries.flatMap(([key, value]) =>
    key.startsWith(prefix)
      ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        [[key.slice(prefix.length), value as Prefixed[P]] as const]
      : []
  );

const personaInput = ({
  name,
  title,
  company,
  team,
  kind,
  background,
  facts,
  factGuides,
}: PersonaVersion): PersonaInput => ({
  name,
  title,
  company,
  team,
  kind,
  background,
  facts,
  ...(factGuides && { factGuides }),
});

/**
 * The interviewer versions every issued interview pinned. The attestation
 * was the old secret's: provider recording off and a retention of at most
 * 30 days.
 */
const importVersions = (db: Database, entries: Entries, now: number) => {
  for (const [label, pin] of under(entries, "version:")) {
    const pinned = typeof pin === "string" ? { agent: pin } : pin;
    db.insert(interviewerVersions)
      .values({
        label,
        agentId: pinned.agent,
        promptVersion: pinned.promptVersion ?? "unspecified",
        model: pinned.model ?? "unspecified",
        voice: pinned.voice ?? "unspecified",
        conversationSettings: pinned.conversationSettings ?? "unspecified",
        providerRecordingOff: true,
        providerRetentionDays: 30,
        createdAt: now,
        createdBy: legacyAuthor,
      })
      .onConflictDoNothing()
      .run();
  }
};

/**
 * The settings, public sign-ups keeping only the versions ever issued: one
 * never used had no pin to import. With none left, they close.
 */
const importSettings = (db: Database, entries: Entries) => {
  const kept = entries.find(([key]) => key === "settings");
  if (kept === undefined) {
    return;
  }
  // SAFETY: as `under`'s: only the settings were kept under this key.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const value = kept[1] as ResearchSettings;
  const imported = new Set(under(entries, "version:").map(([label]) => label));
  const versions = value.versions.filter((label) => imported.has(label));
  db.insert(settings)
    .values({
      id: 1,
      ...settingsRow({
        ...value,
        versions,
        publicRegistration: value.publicRegistration && versions.length > 0,
      }),
    })
    .onConflictDoNothing()
    .run();
};

/**
 * Each persona at its current revision, and every earlier revision. When
 * one was archived wasn't kept: it counts as archived now.
 */
const importPersonas = (db: Database, entries: Entries, now: number) => {
  const current = under(entries, "persona:");
  for (const [id, persona] of current) {
    db.insert(personas)
      .values({
        id,
        version: persona.version,
        archivedAt: persona.archived ? now : null,
      })
      .onConflictDoNothing()
      .run();
  }
  const known = new Set(current.map(([id]) => id));
  for (const [, revision] of [...current, ...under(entries, "revision:")]) {
    if (known.has(revision.id)) {
      db.insert(personaRevisions)
        .values({
          personaId: revision.id,
          version: revision.version,
          dataJson: JSON.stringify(personaInput(revision)),
          createdAt: revision.createdAt,
        })
        .onConflictDoNothing()
        .run();
    }
  }
};

/**
 * Every interview the index listed, in the order it was issued, with the
 * address it was mailed to until its contact details were erased.
 */
const importInterviews = (
  db: Database,
  sql: SqlStorage,
  tables: ReadonlySet<string>,
  entries: Entries
) => {
  const values = new Map(entries);
  const recipients = new Map(
    rowsOf<{ id: string; email: string }>(sql, tables, "recipients").map(
      ({ id, email }) => [id, email]
    )
  );
  const store = new InterviewStore(db);
  for (const { id, seq } of rowsOf<{ id: string; seq: number }>(
    sql,
    tables,
    "interviews"
  )) {
    const kept = values.get(id);
    if (kept !== undefined) {
      // SAFETY: as `under`'s: an interview was kept under its own id.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const interview = kept as StudyInterview;
      store.write(
        {
          ...interview,
          email: interview.email ?? recipients.get(id),
          speechCharacters: interview.speechCharacters ?? 0,
        },
        seq
      );
    }
  }
};

interface LegacyClip extends Record<string, SqlStorageValue> {
  key: string;
  interview: string | null;
  attempt: number | null;
  id: string | null;
  at: number | null;
  durationMs: number | null;
  bytes: number | null;
  channels: number | null;
  digest: string | null;
  cleanup: number | null;
}

/**
 * A clip's state, as its row told it: one its interview let go of is due
 * for deletion, one with no deadline is stored, and one with a deadline is
 * still pending its upload.
 */
const statusOf = ({ interview, cleanup }: LegacyClip) => {
  if (interview === null) {
    return "deleting";
  }
  return cleanup === null ? "stored" : "pending";
};

/** Each clip, the staff access log, the mail limits and the benchmarks. */
const importRows = (
  db: Database,
  sql: SqlStorage,
  tables: ReadonlySet<string>
) => {
  for (const clip of rowsOf<LegacyClip>(sql, tables, "audio")) {
    db.insert(audioClips)
      .values({
        objectKey: clip.key,
        interviewId: clip.interview,
        clipId: clip.id,
        attempt: clip.attempt,
        status: statusOf(clip),
        channels: clip.channels,
        durationMs: clip.durationMs,
        sizeBytes: clip.bytes,
        sha256: clip.digest,
        recordedAt: clip.at,
        cleanupAt: clip.cleanup,
      })
      .onConflictDoNothing()
      .run();
  }
  for (const entry of rowsOf<{
    at: number;
    staff: string;
    action: string;
    interview: string | null;
  }>(sql, tables, "access_log")) {
    db.insert(accessLog)
      .values({
        interviewId: entry.interview,
        staffEmail: entry.staff,
        action: entry.action,
        accessedAt: entry.at,
      })
      .run();
  }
  for (const limit of rowsOf<{ key: string; used: number; expires: number }>(
    sql,
    tables,
    "email_limits"
  )) {
    db.insert(rateLimits)
      .values({ key: limit.key, count: limit.used, expiresAt: limit.expires })
      .onConflictDoNothing()
      .run();
  }
  // Kept in whole seconds before: coarsened as new ones are.
  for (const benchmark of rowsOf<{ id: string; data: string }>(
    sql,
    tables,
    "anonymous_benchmarks"
  )) {
    // SAFETY: only the study's expiry wrote this table, each row an
    // AnonymousBenchmark as JSON.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const kept = JSON.parse(benchmark.data) as AnonymousBenchmark;
    db.insert(benchmarks)
      .values({
        id: benchmark.id,
        dataJson: JSON.stringify(coarseBenchmark(kept)),
      })
      .onConflictDoNothing()
      .run();
  }
};

/**
 * After the migration: moves what the object kept before this schema into
 * its tables, then drops the old tables and empties the key-value storage,
 * all in one transaction. Whether there was anything to move.
 */
export const importLegacy = (
  storage: DurableObjectStorage,
  db: Database,
  now: number
): boolean => {
  const { sql, kv } = storage;
  const tables = tablesOf(sql);
  const kept = legacyTables.filter((table) => tables.has(aside(table)));
  const entries = [...kv.list()];
  if (kept.length === 0 && entries.length === 0) {
    return false;
  }
  storage.transactionSync(() => {
    importVersions(db, entries, now);
    importSettings(db, entries);
    importPersonas(db, entries, now);
    importInterviews(db, sql, tables, entries);
    importRows(db, sql, tables);
    for (const table of kept) {
      sql.exec(`DROP TABLE "${aside(table)}"`);
    }
    for (const [key] of entries) {
      kv.delete(key);
    }
  });
  return true;
};

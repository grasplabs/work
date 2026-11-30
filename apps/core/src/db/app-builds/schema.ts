/**
 * An App's builds, in the App's own object beside its draft
 * (app-gate.ts): what the latest gate reused and made of the draft's
 * modules and lint, and the gate's verdict of the draft's newest
 * revision it built. Migrates itself on first wake-up after a release.
 */
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { GateBuilds } from "../../app-gate.ts";

/**
 * What the toolchain made of one module (the compiler's increments.ts) or
 * one file's lint, as JSON, under the key the compiler works out for it:
 * exactly the set the latest gate used, replaced at each gate.
 */
export const buildRecords = sqliteTable("build_records", {
  key: text().primaryKey(),
  kind: text({ enum: ["module", "lint"] }).notNull(),
  text: text().notNull(),
});

/**
 * The gate's verdict of the draft at one revision over one base, by one
 * toolchain (`sealedBy`): every build's findings. Only the newest is
 * kept; a verdict the gate couldn't reach (a build that couldn't run) is
 * never kept.
 */
export const gateResults = sqliteTable("gate_results", {
  revision: integer().primaryKey(),
  base: integer(),
  toolchain: text().notNull(),
  outcome: text({ enum: ["passed", "refused"] }).notNull(),
  builds: text({ mode: "json" }).$type<GateBuilds>().notNull(),
});

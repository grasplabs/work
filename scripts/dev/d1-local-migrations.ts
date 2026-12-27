/**
 * Applies the local D1 migrations of Wrangler configs to a persisted dev
 * state, as `wrangler d1 migrations apply --local` would, in one batch per
 * database:
 *
 *   node ../../scripts/dev/d1-local-migrations.ts --persist-to <dir> -c wrangler.jsonc -c ../connect/wrangler.jsonc
 *
 * Wrangler starts its local runtime once for every migration file it
 * applies. With core at 136 files that took a minute of the local stack's
 * start (`vp run dev`, and the e2e stack, whose start Playwright gives two
 * minutes). Here each database costs two Wrangler runs, whatever its
 * number of migrations: one reads what is applied, one applies the rest.
 *
 * Each pending migration goes in as Wrangler's own query for it, its file
 * then its row in `d1_migrations`, in Wrangler's order, so Wrangler reads
 * the result as its own and `wrangler d1 migrations apply` still works on
 * the same state.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { packageBin } from "../package-bin.ts";
import { d1DatabasesOf, d1MigrationFiles } from "../workerd/workerd-d1.ts";

/** Wrangler's table of applied migrations, as Wrangler creates it. */
const createMigrationsTable = `CREATE TABLE IF NOT EXISTS "d1_migrations"(
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`;

/** What `wrangler d1 execute --json` answers: each statement's rows. */
const executeAnswerSchema = z.array(
  z.object({ results: z.array(z.record(z.string(), z.unknown())) })
);

/** Makes Wrangler's table if it is missing, and reads the migrations it recorded. */
export const appliedMigrationsQuery = `${createMigrationsTable} SELECT name FROM "d1_migrations";`;

/** One migration as Wrangler applies it: its file, then its row. */
export const migrationQuery = (name: string, sql: string): string =>
  `${sql}\nINSERT INTO "d1_migrations" (name)\nvalues ('${name.replaceAll("'", "''")}');`;

/**
 * The migrations in `migrationsDir` that `applied` doesn't name, in
 * Wrangler's order, and the one query that applies and records them all
 * (`migrationQuery`); none while none is pending. Also how the admin's
 * seed migrates the admin's dev server (scripts/seed/seed-admin.ts).
 */
export const pendingMigrations = (
  migrationsDir: string,
  applied: ReadonlySet<string>
): { names: string[]; query: string | undefined } => {
  const names = d1MigrationFiles(migrationsDir).filter(
    (name) => !applied.has(name)
  );
  return {
    names,
    query:
      names.length === 0
        ? undefined
        : names
            .map((name) =>
              migrationQuery(
                name,
                readFileSync(path.join(migrationsDir, name), "utf-8")
              )
            )
            .join("\n"),
  };
};

/** The `--config` and `--persist-to` arguments, as given. */
const argumentsOf = (
  args: readonly string[]
): { configs: string[]; persistTo: string } => {
  const configs: string[] = [];
  let persistTo: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const [name, value] = [args[index], args[index + 1]];
    if ((name === "-c" || name === "--config") && value !== undefined) {
      configs.push(value);
      index += 1;
    } else if (name === "--persist-to" && value !== undefined) {
      persistTo = value;
      index += 1;
    } else {
      throw new Error(`Unexpected argument: ${name}`);
    }
  }
  if (configs.length === 0 || persistTo === undefined) {
    throw new Error(
      "Usage: node scripts/dev/d1-local-migrations.ts --persist-to <dir> -c <wrangler.jsonc> [-c …]"
    );
  }
  return { configs, persistTo };
};

/**
 * Runs `wrangler d1 execute` on the local state, and returns its output.
 *
 * At Wrangler's own log level, whatever the caller's: `--json` prints its
 * answer as an ordinary log line, so a quieter `WRANGLER_LOG` (the e2e
 * stack's is `warn`, playwright.config.ts) prints nothing at all.
 * Warnings and errors still reach stderr, and the log file
 * (`WRANGLER_LOG_PATH`) still gets every line. Without telemetry: a local
 * step has nothing to report, and Wrangler's notice that its metrics
 * changed is a log line too, which would land before the answer.
 *
 * A failed command's reason is in its error: with `--json`, Wrangler
 * prints it on stdout, as JSON, which is captured here, not shown.
 */
const execute = (
  config: string,
  persistTo: string,
  binding: string,
  args: readonly string[]
): string => {
  const { error, signal, status, stdout } = spawnSync(
    process.execPath,
    [
      packageBin(import.meta.url, "wrangler"),
      "d1",
      "execute",
      binding,
      "--local",
      "-c",
      config,
      "--persist-to",
      persistTo,
      ...args,
    ],
    {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        WRANGLER_LOG: "log",
        WRANGLER_SEND_METRICS: "false",
      },
    }
  );
  if (error !== undefined) {
    throw error;
  }
  if (status !== 0) {
    throw new Error(
      `wrangler d1 execute failed for ${binding} (${config}), exit ${status ?? signal}:\n${stdout.trim() || "(no output; see above)"}`
    );
  }
  return stdout;
};

/** `--json` output as JSON, or nothing when it is none. */
const parsedJson = (output: string): unknown => {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
};

/** The migrations a database has applied, as Wrangler's `--json` says. */
const appliedMigrations = (
  config: string,
  persistTo: string,
  binding: string
): Set<string> => {
  const output = execute(config, persistTo, binding, [
    "--json",
    "--command",
    appliedMigrationsQuery,
  ]);
  const answer = executeAnswerSchema.safeParse(parsedJson(output));
  if (!answer.success) {
    throw new Error(
      `wrangler d1 execute --json printed no answer for ${binding} (${config}):\n${output.trim() || "(nothing; see above)"}`
    );
  }
  return new Set(
    answer.data.flatMap(({ results }) =>
      results.flatMap(({ name }) => (typeof name === "string" ? [name] : []))
    )
  );
};

const main = (): void => {
  const { configs, persistTo } = argumentsOf(process.argv.slice(2));
  const scratch = mkdtempSync(path.join(tmpdir(), "d1-migrations-"));
  try {
    for (const config of configs) {
      for (const { binding, migrationsDir } of d1DatabasesOf(config)) {
        const applied = appliedMigrations(config, persistTo, binding);
        const { names, query } = pendingMigrations(migrationsDir, applied);
        if (query !== undefined) {
          const file = path.join(scratch, `${binding}.sql`);
          writeFileSync(file, query);
          execute(config, persistTo, binding, ["--file", file, "--yes"]);
        }
        process.stdout.write(
          `${config} ${binding}: ${names.length} migrations applied, ${applied.size} already were\n`
        );
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  main();
}

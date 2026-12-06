import { applyD1Migrations } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

/** The deployer's migrations, read by its test pool (test/pool.ts) into a binding. */
const migrations: unknown = Reflect.get(env, "DEPLOYER_MIGRATIONS");

const isMigrationList = (value: unknown): value is D1Migration[] =>
  Array.isArray(value) &&
  value.every(
    (migration: unknown) =>
      typeof migration === "object" &&
      migration !== null &&
      "name" in migration &&
      typeof migration.name === "string" &&
      "queries" in migration &&
      Array.isArray(migration.queries)
  );

if (!isMigrationList(migrations)) {
  throw new TypeError(
    "Expected the deployer's migrations as DEPLOYER_MIGRATIONS"
  );
}

// Runs before each test file; applying is idempotent.
await applyD1Migrations(env.DB, migrations);

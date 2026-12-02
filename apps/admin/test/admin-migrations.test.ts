import { applyD1Migrations } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// The admin's migrations on a database with rows in it, as staging's and
// production's have, rather than the empty one every other test starts
// from: each brought up to the migration before, seeded, then migrated.

const isMigrationList = (value: unknown): value is D1Migration[] =>
  Array.isArray(value) &&
  value.every(
    (migration: unknown) =>
      typeof migration === "object" &&
      migration !== null &&
      "name" in migration &&
      typeof migration.name === "string"
  );

const migrations: unknown = Reflect.get(env, "ADMIN_MIGRATIONS");
const database: unknown = Reflect.get(env, "MIGRATION_D1");

const isDatabase = (value: unknown): value is D1Database =>
  typeof value === "object" &&
  value !== null &&
  "prepare" in value &&
  "batch" in value;

/** The empty database the test pool binds for this file alone. */
const migrationDb = (): D1Database => {
  if (!isDatabase(database)) {
    throw new TypeError("Expected MIGRATION_D1, a D1 database");
  }
  return database;
};

/** The migrations before `name`, and `name` itself. */
const upTo = (name: string): { before: D1Migration[]; it: D1Migration } => {
  if (!isMigrationList(migrations)) {
    throw new TypeError("Expected the admin's migrations as ADMIN_MIGRATIONS");
  }
  const at = migrations.findIndex((migration) => migration.name === name);
  const found = migrations[at];
  if (found === undefined) {
    throw new Error(`No migration ${name}`);
  }
  return { before: migrations.slice(0, at), it: found };
};

/** A manifest as an import of 0063 kept it, with release note `notes`. */
const oldManifest = (notes?: string) =>
  JSON.stringify({
    releaseId: "x",
    workers: {},
    ...(notes === undefined ? {} : { notes }),
  });

describe("the admin's migrations, on rows", () => {
  it("make clients' accounts optional and drop the removed Workflow's claims, keeping every client and what refers to it", async () => {
    const db = migrationDb();
    const { before, it: clientsAsPlacements } = upTo(
      "0028_clients_as_placements.sql"
    );
    await applyD1Migrations(db, before);
    const now = Date.now();
    await db.batch([
      db
        .prepare(
          "INSERT INTO clients (id, name, account_id, created_at, updated_at) VALUES ('acme', 'Acme', 'acct-acme', ?1, ?1), ('beta', 'Beta', 'acct-beta', ?1, ?1)"
        )
        .bind(now),
      db
        .prepare(
          "INSERT INTO client_workers (client_id, worker, script_name, deployed_at) VALUES ('acme', 'core', 'grasp-os-core', ?1)"
        )
        .bind(now),
      db
        .prepare(
          "INSERT INTO client_runs (client_id, run_id, kind, claimed_at) VALUES ('acme', 'acme-run', 'provision', ?1), ('beta', 'rollout-1', 'rollout', ?1)"
        )
        .bind(now),
    ]);

    await applyD1Migrations(db, [clientsAsPlacements]);
    // Added since: no account of its own.
    await db
      .prepare(
        "INSERT INTO clients (id, name, created_at, updated_at) VALUES ('gamma', 'Gamma', ?1, ?1)"
      )
      .bind(now)
      .run();

    const read = async (query: string) => {
      const { results } = await db.prepare(query).all();
      return results;
    };
    expect({
      clients: await read("SELECT id, account_id FROM clients ORDER BY id"),
      workers: await read("SELECT client_id, script_name FROM client_workers"),
      runs: await read(
        "SELECT client_id, kind FROM client_runs ORDER BY client_id"
      ),
      dangling: await read("PRAGMA foreign_key_check"),
    }).toStrictEqual({
      clients: [
        { id: "acme", account_id: "acct-acme" },
        { id: "beta", account_id: "acct-beta" },
        { id: "gamma", account_id: null },
      ],
      workers: [{ client_id: "acme", script_name: "grasp-os-core" }],
      runs: [{ client_id: "beta", kind: "rollout" }],
      dangling: [],
    });
  });

  it("put every client on Stable, and leave a client an old rollout job held to the next deploy's claim", async () => {
    const db = migrationDb();
    const { before, it: channels } = upTo("0049_reconciler_takes_over.sql");
    await applyD1Migrations(db, before);
    const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    await db.batch([
      db
        .prepare(
          "INSERT INTO clients (id, name, created_at, updated_at) VALUES (?1, ?1, ?2, ?2)"
        )
        .bind(clientId, now),
      db
        .prepare(
          "INSERT INTO client_runs (client_id, run_id, kind, claimed_at) VALUES (?1, 'rollout-1', 'rollout', ?2)"
        )
        .bind(clientId, now),
    ]);

    await applyD1Migrations(db, [channels]);
    const read = async (query: string) => {
      const { results } = await db.prepare(query).all();
      return results;
    };

    expect({
      clients: await read(
        `SELECT id, channel FROM clients WHERE id = '${clientId}'`
      ),
      runs: await read(
        `SELECT client_id, run_id, kind FROM client_runs WHERE client_id = '${clientId}'`
      ),
      channels: await read("SELECT id FROM channels"),
    }).toStrictEqual({
      clients: [{ id: clientId, channel: "stable" }],
      runs: [{ client_id: clientId, run_id: "rollout-1", kind: "deploy" }],
      channels: [],
    });
  });

  it("keep every release's record and note, and what refers to it, with its manifest left in the bucket, and sort releases by their index", async () => {
    const db = migrationDb();
    const { before, it: inBucket } = upTo(
      "0064_release_manifests_in_bucket.sql"
    );
    await applyD1Migrations(db, before);
    await db.batch([
      db
        .prepare(
          "INSERT INTO releases (id, commit_sha, manifest, manifest_sha256, built_at, imported_at, bundle_deleted_at) VALUES ('26.10.1', 'c1', ?1, 's1', 1, 10, 20), ('26.10.2', 'c2', ?2, 's2', 2, 11, NULL)"
        )
        .bind(oldManifest("feat(core): first"), oldManifest()),
      db.prepare(
        "INSERT INTO channels (id, release_id, updated_at) VALUES ('stable', '26.10.1', 5), ('edge', '26.10.2', 6)"
      ),
      db.prepare(
        "INSERT INTO clients (id, name, pinned_release_id, created_at, updated_at) VALUES ('pinned', 'Pinned', '26.10.2', 1, 1)"
      ),
    ]);

    await applyD1Migrations(db, [inBucket]);
    const read = async (query: string) => {
      const { results } = await db.prepare(query).all();
      return results;
    };

    const plan = await read(
      "EXPLAIN QUERY PLAN SELECT id FROM releases ORDER BY built_at DESC, id DESC LIMIT 101"
    );
    expect({
      releases: await read("SELECT * FROM releases ORDER BY id"),
      channels: await read("SELECT id, release_id FROM channels ORDER BY id"),
      pinned: await read(
        "SELECT id, pinned_release_id FROM clients WHERE id = 'pinned'"
      ),
      dangling: await read("PRAGMA foreign_key_check"),
      sorted: plan.map((step) => String(step.detail)),
    }).toStrictEqual({
      releases: [
        {
          id: "26.10.1",
          commit_sha: "c1",
          notes: "feat(core): first",
          manifest_sha256: "s1",
          built_at: 1,
          imported_at: 10,
          bundle_deleted_at: 20,
        },
        {
          id: "26.10.2",
          commit_sha: "c2",
          notes: "",
          manifest_sha256: "s2",
          built_at: 2,
          imported_at: 11,
          bundle_deleted_at: null,
        },
      ],
      channels: [
        { id: "edge", release_id: "26.10.2" },
        { id: "stable", release_id: "26.10.1" },
      ],
      pinned: [{ id: "pinned", pinned_release_id: "26.10.2" }],
      dangling: [],
      sorted: ["SCAN releases USING COVERING INDEX releases_built_at_idx"],
    });
  });
});

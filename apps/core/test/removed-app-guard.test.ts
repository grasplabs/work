import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { outcome } from "./sign-in.ts";

// What a removed App takes (migration 0170, apps/removal.ts): every table of
// core's database that names an App either refuses a new row naming a
// removed one (its `<table>_removed_app_insert` trigger) or is left open on
// purpose, for the reason the migration gives. A new table that names an
// App, classified neither way, fails here, so the guard keeps up with the
// schema.

/** Open on purpose: see migration 0170 for why each one is. */
const leftOpen = new Set([
  "access_revocations",
  "notifications",
  "workflow_resource_run_controls",
  "sdk_release_pins",
  // What a response used is recorded after it, even for an App removed
  // meanwhile: the provider billed it (src/models/usage.ts).
  "model_usage",
]);

/**
 * A column by which a table can name an App, as its `CREATE TABLE` names
 * it (D1 refuses `pragma_table_info`).
 */
const appColumn =
  /[`"](?:\w*app_id|subject_id|object_id|invoker_id|resource_id)[`"]/u;

describe("the database's guard for removed Apps", () => {
  it("refuses new rows in every table that names an App, but those left open on purpose", async () => {
    const { results: all } = await env.DB.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL"
    ).all<{ name: string; sql: string }>();
    const naming = all.filter(({ sql }) => appColumn.test(sql));
    const { results: guarded } = await env.DB.prepare(
      "SELECT tbl_name AS name FROM sqlite_master WHERE type = 'trigger' AND name = tbl_name || '_removed_app_insert'"
    ).all<{ name: string }>();
    const tables = new Set(naming.map(({ name }) => name));
    const refusing = new Set(guarded.map(({ name }) => name));

    expect({
      unclassified: [...tables]
        .filter((table) => !refusing.has(table) && !leftOpen.has(table))
        .toSorted(),
      bothWays: [...leftOpen].filter((table) => refusing.has(table)).toSorted(),
      stale: [...leftOpen].filter((table) => !tables.has(table)).toSorted(),
    }).toStrictEqual({ unclassified: [], bothWays: [], stale: [] });
  });

  it("takes no new approval, store or blueprint of a removed App, and none revoked made active again", async () => {
    const app = crypto.randomUUID();
    const approve = async (alias: string, status: string) =>
      await outcome(
        env.DB.prepare(
          "INSERT INTO binding_approvals (id, subject_type, subject_id, alias, kind, contract_id, declaration_hash, target, reviewed_version, status, approved_by, approved_at) VALUES (?, 'app', ?, ?, 'connector', 'contract', 'hash', '{}', 1, ?, 'admin', 1)"
        )
          .bind(`${app}-${alias}`, app, alias, status)
          .run()
      );
    const writes = async (alias: string) => ({
      approval: await approve(alias, "active"),
      activation: await outcome(
        env.DB.prepare(
          "UPDATE binding_approvals SET status = 'active' WHERE id = ?"
        )
          .bind(`${app}-revoked-${alias}`)
          .run()
      ),
      store: await outcome(
        env.DB.prepare(
          "INSERT INTO app_release_stores (app_id, version, store_id, schema_hash, manifest_hash) VALUES (?, ?, 'store', 'schema', 'manifest')"
        )
          .bind(app, alias === "before" ? 1 : 2)
          .run()
      ),
      blueprint: await outcome(
        env.DB.prepare(
          "INSERT INTO blueprints (id, name, description, tree, definition, app_id, version, permissions, workflows, marked_by, marked_at) VALUES (?, 'Notes', '', 'tree', '{}', ?, ?, '[]', '[]', 'admin', 1)"
        )
          .bind(`${app}-${alias}`, app, alias === "before" ? 1 : 2)
          .run()
      ),
    });
    await env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Notes', '', 'owner', 1)"
    )
      .bind(app)
      .run();
    await approve("revoked-before", "revoked");
    await approve("revoked-after", "revoked");
    const before = await writes("before");
    await env.DB.prepare("UPDATE apps SET removed_at = 2 WHERE id = ?")
      .bind(app)
      .run();

    const refused: unknown = expect.stringContaining("takes nothing new");
    // The same writes went through while it was there.
    expect({ before, after: await writes("after") }).toMatchObject({
      before: {
        approval: "ok",
        activation: "ok",
        store: "ok",
        blueprint: "ok",
      },
      after: {
        approval: refused,
        activation: refused,
        store: refused,
        blueprint: refused,
      },
    });
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { auditEventSchema } from "@grasp-os/shared/audit";
import { bindingTargetSchema } from "@grasp-os/shared/binding-approvals";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

// Migration 0347 moves what an admin approved of Apps' and workflows'
// bindings into one table, and each App release's store into one of its
// own. Rows written before it must come through as they were, an event
// approval's owner's consent and a connection the HTTP contracts named
// among them: core's database is built as 0346 left it, the rows written,
// and 0347 applied as it is deployed (scripts/migration-data.ts, whose
// check:migrations finds no lost data of a table a migration drops).

const migrations = path.join(import.meta.dirname, "../src/db/core/migrations");

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number(), tag: z.string() })),
});

/** Migration `tag` applied as deployed: in one transaction, no foreign_keys toggles. */
const apply = (db: DatabaseSync, tag: string): void => {
  const sql = readFileSync(path.join(migrations, `${tag}.sql`), "utf-8")
    .replaceAll(/^PRAGMA foreign_keys\s*=\s*\w+;/gimu, "")
    .replaceAll("--> statement-breakpoint", "");
  db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
};

const { entries } = journalSchema.parse(
  JSON.parse(readFileSync(path.join(migrations, "meta/_journal.json"), "utf-8"))
);
/** Replay hundreds of historical migrations as setup, keeping the normal
 * test timeout for the migration under test and its assertions. */
const databaseBefore = (tag: string) => {
  const migration = entries.find((entry) => entry.tag === tag);
  if (migration === undefined) {
    throw new Error(`Missing migration ${tag}`);
  }
  let db: DatabaseSync;
  beforeEach(() => {
    db = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    for (const entry of entries) {
      if (entry.idx < migration.idx) {
        apply(db, entry.tag);
      }
    }
    return () => {
      db.close();
    };
  }, 30_000);
  return () => db;
};

/** `query`'s rows, as plain objects. */
const rowsOf = (db: DatabaseSync, query: string) =>
  db
    .prepare(query)
    .all()
    .map((row) => ({ ...row }));

/** `action` expected to fail, returning its error message or `"allowed"`. */
const failed = (action: () => void): string => {
  try {
    action();
    return "allowed";
  } catch (error) {
    return error instanceof Error ? error.message : "error";
  }
};

describe("migration 0347", () => {
  const tag = "0347_binding_approvals";
  const before = databaseBefore(tag);

  it("keeps every approval of both kinds, an owner's consent and HTTP rows among them, and each release's store", () => {
    const db = before();
    const appApproval = db.prepare(
      "INSERT INTO app_resource_bindings (id, app_id, alias, kind, target, declaration_hash, contract_id, fingerprint, reviewed_version, status, approved_by, approved_at, revoked_by, revoked_at) VALUES (?, 'app-1', ?, ?, ?, ?, ?, ?, 1, ?, 'admin-1', 10, ?, ?)"
    );
    appApproval.run(
      "a-crm",
      "crm",
      "connector",
      '{"kind":"connector","permissionId":"permission-crm"}',
      "declared-crm",
      "connector.crm@1",
      "served-crm",
      "active",
      null,
      null
    );
    // Revoked, and of a connection only the HTTP contracts named before
    // #3182 (`http.request@1` on Apps, `grasp/http` catalog key on
    // workflows): it binds nothing, stays for the audit log's references,
    // and parses through the production target schema.
    appApproval.run(
      "a-http",
      "web",
      "connector",
      '{"kind":"connector","permissionId":"permission-http"}',
      "declared-http",
      "http.request@1",
      "served-http",
      "revoked",
      "admin-2",
      20
    );
    appApproval.run(
      "a-model",
      "ai",
      "model",
      '{"kind":"model","model":"mistral/mistral-large-2512"}',
      "declared-ai",
      "ai",
      "served-ai",
      "active",
      null,
      null
    );
    const workflowApproval = db.prepare(
      "INSERT INTO workflow_binding_approvals (id, workflow_resource_id, alias, kind, contract_id, fingerprint, target, reviewed_version, status, approved_by, approved_at, revoked_by, revoked_at, event_listen, owner_consented_by, owner_consented_at) VALUES (?, 'wf-1', ?, ?, ?, ?, ?, 2, ?, 'owner-1', 30, ?, ?, ?, ?, ?)"
    );
    // Approved by the connection's owner: their consent comes along.
    workflowApproval.run(
      "w-mail",
      "mail",
      "event",
      "mail.received@1",
      "catalog-mail",
      '{"kind":"event","permissionId":"permission-mail"}',
      "active",
      null,
      null,
      '{"owner":"owner-1","connection":"connection-mail"}',
      "owner-1",
      31
    );
    workflowApproval.run(
      "w-http",
      "fetch",
      "connector",
      "grasp/http",
      "catalog-http",
      '{"kind":"connector","permissionId":"permission-http","contract":"http.request@1"}',
      "revoked",
      "admin-2",
      40,
      null,
      null,
      null
    );
    const declared = db.prepare(
      "INSERT INTO sdk_resource_bindings (resource_id, resource_version, alias, kind, target_id, schema_hash, manifest_hash, target_version, contract_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    declared.run(
      "app-1",
      1,
      "default",
      "store",
      "store-1",
      "schema-1",
      "manifest-1",
      1,
      null
    );
    declared.run(
      "app-1",
      2,
      "default",
      "store",
      "store-1",
      "schema-2",
      "manifest-2",
      2,
      null
    );
    declared.run(
      "wf-1",
      2,
      "mail",
      "event",
      "mail.received@1",
      "catalog-mail",
      "manifest-wf",
      null,
      "mail.received@1"
    );

    apply(db, tag);
    const migrated = rowsOf(db, "SELECT * FROM binding_approvals ORDER BY id");
    const parsedTargets = migrated.map((row) =>
      bindingTargetSchema.parse(JSON.parse(String(row.target)))
    );

    expect({
      approvals: migrated,
      parsedKinds: parsedTargets.map(({ kind }) => kind),
      stores: rowsOf(db, "SELECT * FROM app_release_stores ORDER BY version"),
      declared: rowsOf(db, "SELECT * FROM sdk_resource_bindings"),
      gone: rowsOf(
        db,
        "SELECT name FROM sqlite_master WHERE name IN ('app_resource_bindings', 'workflow_binding_approvals')"
      ),
    }).toStrictEqual({
      approvals: [
        {
          id: "a-crm",
          subject_type: "app",
          subject_id: "app-1",
          alias: "crm",
          kind: "connector",
          contract_id: "connector.crm@1",
          declaration_hash: "declared-crm",
          fingerprint: "served-crm",
          // Every connector target names the contract it serves.
          target:
            '{"kind":"connector","permissionId":"permission-crm","contract":"connector.crm@1"}',
          reviewed_version: 1,
          status: "active",
          approved_by: "admin-1",
          approved_at: 10,
          revoked_by: null,
          revoked_at: null,
          event_listen: null,
          owner_consented_by: null,
          owner_consented_at: null,
        },
        {
          id: "a-http",
          subject_type: "app",
          subject_id: "app-1",
          alias: "web",
          kind: "connector",
          contract_id: "http.request@1",
          declaration_hash: "declared-http",
          fingerprint: "served-http",
          target:
            '{"kind":"connector","permissionId":"permission-http","contract":"http.request@1"}',
          reviewed_version: 1,
          status: "revoked",
          approved_by: "admin-1",
          approved_at: 10,
          revoked_by: "admin-2",
          revoked_at: 20,
          event_listen: null,
          owner_consented_by: null,
          owner_consented_at: null,
        },
        {
          id: "a-model",
          subject_type: "app",
          subject_id: "app-1",
          alias: "ai",
          kind: "model",
          contract_id: "ai",
          declaration_hash: "declared-ai",
          fingerprint: "served-ai",
          target: '{"kind":"model","model":"mistral/mistral-large-2512"}',
          reviewed_version: 1,
          status: "active",
          approved_by: "admin-1",
          approved_at: 10,
          revoked_by: null,
          revoked_at: null,
          event_listen: null,
          owner_consented_by: null,
          owner_consented_at: null,
        },
        {
          id: "w-http",
          subject_type: "workflow",
          subject_id: "wf-1",
          alias: "fetch",
          kind: "connector",
          contract_id: "grasp/http",
          // A workflow's declaration is its catalog contract's fingerprint.
          declaration_hash: "catalog-http",
          fingerprint: null,
          target:
            '{"kind":"connector","permissionId":"permission-http","contract":"http.request@1"}',
          reviewed_version: 2,
          status: "revoked",
          approved_by: "owner-1",
          approved_at: 30,
          revoked_by: "admin-2",
          revoked_at: 40,
          event_listen: null,
          owner_consented_by: null,
          owner_consented_at: null,
        },
        {
          id: "w-mail",
          subject_type: "workflow",
          subject_id: "wf-1",
          alias: "mail",
          kind: "event",
          contract_id: "mail.received@1",
          declaration_hash: "catalog-mail",
          fingerprint: null,
          target: '{"kind":"event","permissionId":"permission-mail"}',
          reviewed_version: 2,
          status: "active",
          approved_by: "owner-1",
          approved_at: 30,
          revoked_by: null,
          revoked_at: null,
          event_listen: '{"owner":"owner-1","connection":"connection-mail"}',
          owner_consented_by: "owner-1",
          owner_consented_at: 31,
        },
      ],
      parsedKinds: ["connector", "connector", "model", "connector", "event"],
      stores: [
        {
          app_id: "app-1",
          version: 1,
          store_id: "store-1",
          store_version: 1,
          schema_hash: "schema-1",
          manifest_hash: "manifest-1",
        },
        {
          app_id: "app-1",
          version: 2,
          store_id: "store-1",
          store_version: 2,
          schema_hash: "schema-2",
          manifest_hash: "manifest-2",
        },
      ],
      // What versions declare stays; the store's rows moved.
      declared: [
        {
          resource_id: "wf-1",
          resource_version: 2,
          alias: "mail",
          kind: "event",
          target_id: "mail.received@1",
          schema_hash: "catalog-mail",
          manifest_hash: "manifest-wf",
          contract_id: "mail.received@1",
        },
      ],
      gone: [],
    });
  });

  it("preserves malformed or non-object historical connector targets verbatim and enforces removed-App triggers after backfill", () => {
    const db = before();
    // An App whose historical rows were written before it was removed:
    // they must still migrate, and new writes after 0347 must be refused.
    db.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at, removed_at) VALUES ('removed-app', 'Old', '', 'admin-1', 1, NULL)"
    ).run();
    const appApproval = db.prepare(
      "INSERT INTO app_resource_bindings (id, app_id, alias, kind, target, declaration_hash, contract_id, fingerprint, reviewed_version, status, approved_by, approved_at, revoked_by, revoked_at) VALUES (?, 'removed-app', ?, 'connector', ?, 'decl', 'connector.crm@1', 'fp', 1, 'revoked', 'admin-1', 10, 'admin-1', 20)"
    );
    appApproval.run("bad-json", "b1", "{not-json");
    appApproval.run("bad-null", "b2", "null");
    appApproval.run("bad-array", "b3", "[]");
    appApproval.run("bad-scalar", "b4", '"scalar"');
    db.prepare(
      "INSERT INTO sdk_resource_bindings (resource_id, resource_version, alias, kind, target_id, schema_hash, manifest_hash, target_version, contract_id) VALUES ('removed-app', 1, 'default', 'store', 'store-old', 's1', 'm1', 1, NULL)"
    ).run();
    db.prepare("UPDATE apps SET removed_at = 5 WHERE id = 'removed-app'").run();

    apply(db, tag);

    const preserved = rowsOf(
      db,
      "SELECT id, target FROM binding_approvals ORDER BY id"
    );
    const insertApproval = failed(() => {
      db.prepare(
        "INSERT INTO binding_approvals (id, subject_type, subject_id, alias, kind, contract_id, declaration_hash, target, reviewed_version, status, approved_by, approved_at) VALUES ('new-1', 'app', 'removed-app', 'crm', 'connector', 'c', 'd', '{}', 1, 'active', 'admin-1', 30)"
      ).run();
    });
    const reactivateApproval = failed(() => {
      db.prepare(
        "UPDATE binding_approvals SET status = 'active' WHERE id = 'bad-null'"
      ).run();
    });
    const insertStore = failed(() => {
      db.prepare(
        "INSERT INTO app_release_stores (app_id, version, store_id, schema_hash, manifest_hash) VALUES ('removed-app', 2, 'store-2', 's2', 'm2')"
      ).run();
    });

    expect({
      preserved,
      insertApproval,
      reactivateApproval,
      insertStore,
    }).toStrictEqual({
      preserved: [
        { id: "bad-array", target: "[]" },
        { id: "bad-json", target: "{not-json" },
        { id: "bad-null", target: "null" },
        { id: "bad-scalar", target: '"scalar"' },
      ],
      insertApproval: "binding_approvals: takes nothing new for a removed App",
      reactivateApproval:
        "binding_approvals: takes nothing new for a removed App",
      insertStore: "app_release_stores: takes nothing new for a removed App",
    });
  });
});

describe("migration 0357", () => {
  const tag = "0357_connector_approval_versions";
  const before = databaseBefore(tag);

  it("preserves approved connector writes and separates only workflow connector versions", () => {
    const db = before();
    const approve = (
      subject: string,
      kind: string,
      version: number,
      id = "subject"
    ) =>
      db
        .prepare(
          "INSERT INTO binding_approvals (id, subject_type, subject_id, alias, kind, contract_id, declaration_hash, target, reviewed_version, status, approved_by, approved_at) VALUES (?, ?, ?, 'mail', ?, 'contract', 'hash', ?, ?, 'active', 'admin', 10)"
        )
        .run(
          id === "subject" ? `${subject}-${kind}-${version}` : id,
          subject,
          id,
          kind,
          JSON.stringify({
            kind,
            permissionId: "mail-send",
            contract: "mail@1",
          }),
          version
        );
    db.exec(
      "INSERT INTO sdk_release_manifests (app_id, version, manifest_hash, manifest, sealed_at) VALUES ('subject', 1, 'hash', '{}', 10), ('resealed', 1, 'replacement', '{}', 11)"
    );
    approve("app", "connector", 1);
    approve("app", "connector", 1, "swept");
    approve("app", "connector", 1, "resealed");
    approve("workflow", "connector", 1);
    approve("workflow", "model", 1);
    apply(db, tag);
    const event = db.prepare("SELECT event FROM audit_outbox").get();
    expect(
      auditEventSchema.parse(JSON.parse(z.string().parse(event?.event)))
    ).toMatchObject({
      actor: { type: "system" },
      action: "app.resource_binding.revoked",
      detail: { count: 2, reason: "reviewed_seal_missing" },
    });
    expect(
      rowsOf(
        db,
        "SELECT id FROM binding_approvals WHERE status='revoked' ORDER BY id"
      )
    ).toStrictEqual([{ id: "resealed" }, { id: "swept" }]);
    approve("workflow", "connector", 2);
    expect(() => approve("app", "connector", 2)).toThrow(/UNIQUE/u);
    expect(() => approve("workflow", "model", 2)).toThrow(/UNIQUE/u);
    expect(
      rowsOf(
        db,
        "SELECT id FROM binding_approvals WHERE status='active' ORDER BY id"
      )
    ).toStrictEqual([
      { id: "app-connector-1" },
      { id: "workflow-connector-1" },
      { id: "workflow-connector-2" },
      { id: "workflow-model-1" },
    ]);
  });
});

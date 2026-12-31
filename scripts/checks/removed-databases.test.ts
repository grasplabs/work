import { describe, expect, it } from "vite-plus/test";

import {
  namesKey,
  ofRemovedDatabase,
  replacedDirs,
  storageOf,
} from "./removed-databases.ts";
import type { BranchView } from "./removed-databases.ts";

const dir = "apps/core/src/db/model-ledger";
const migration = `${dir}/migrations/0003_spend.sql`;
const journal = `${dir}/migrations/meta/_journal.json`;

/** The branch as it would be, its database removed whole unless said otherwise. */
const branch = ({
  deleted = [migration, journal],
  tree = [],
  config = "",
  deletedClasses = ["ModelLedger"],
  removedMigrationDirs = [],
  replacedMigrationDirs = [],
}: {
  deleted?: string[];
  tree?: string[];
  config?: string;
  deletedClasses?: string[];
  removedMigrationDirs?: string[];
  replacedMigrationDirs?: string[];
} = {}): BranchView => ({
  deleted: new Set(deleted),
  hasTree: (path) => tree.some((file) => file.startsWith(`${path}/`)),
  configNames: (text) => config.includes(text),
  deletedClasses: new Set(deletedClasses),
  removedMigrationDirs: new Set(removedMigrationDirs),
  replacedMigrationDirs: new Set(replacedMigrationDirs),
});

describe(ofRemovedDatabase, () => {
  it("lets go the migrations of a database removed whole, its storage deleted by its class or its D1 binding", () => {
    expect({
      byClass: ofRemovedDatabase(migration, branch()),
      byBinding: ofRemovedDatabase(
        migration,
        branch({
          deletedClasses: [],
          removedMigrationDirs: [`${dir}/migrations`],
        })
      ),
    }).toStrictEqual({ byClass: true, byBinding: true });
  });

  it("lets go the migrations of a D1 database replaced by a fresh one, whose folder starts again", () => {
    expect(
      ofRemovedDatabase(
        migration,
        branch({
          deleted: [migration],
          tree: [`${dir}/migrations/0000_fresh.sql`],
          deletedClasses: [],
          replacedMigrationDirs: [`${dir}/migrations`],
        })
      )
    ).toBeTruthy();
  });

  it("holds every other deletion of a migration main shipped to the rule", () => {
    expect({
      // The folder and journal gone, its storage still live: no class
      // deleted, no binding removed.
      storageLives: ofRemovedDatabase(
        migration,
        branch({ deletedClasses: [] })
      ),
      // Another class deleted, not this database's.
      otherClass: ofRemovedDatabase(
        migration,
        branch({ deletedClasses: ["ChatState"] })
      ),
      // The journal deleted while the folder stays.
      folderStays: ofRemovedDatabase(
        migration,
        branch({ tree: [`${dir}/schema.ts`] })
      ),
      // The migration alone, its journal kept.
      journalKept: ofRemovedDatabase(
        migration,
        branch({ deleted: [migration] })
      ),
      // The folder moved: its new place named by the package's scripts.
      moved: ofRemovedDatabase(
        migration,
        branch({
          config:
            '"db:generate": "drizzle-kit generate --config src/db/model-ledger/drizzle.config.ts"',
        })
      ),
      // A migration folder that has no journal of its own, as testdata's.
      noJournal: ofRemovedDatabase(
        "scripts/release/testdata/migrations/0001_init.sql",
        branch({
          deleted: ["scripts/release/testdata/migrations/0001_init.sql"],
        })
      ),
      // A migration the branch didn't delete.
      notDeleted: ofRemovedDatabase(migration, branch({ deleted: [journal] })),
    }).toStrictEqual({
      storageLives: false,
      otherClass: false,
      folderStays: false,
      journalKept: false,
      moved: false,
      noJournal: false,
      notDeleted: false,
    });
  });
});

describe(storageOf, () => {
  it("reads a config's deleted classes and its D1 migration folders, from the repository's root", () => {
    expect(
      storageOf(
        "apps/core/wrangler.jsonc",
        `{
          // Comments, as Wrangler's configs have them.
          "d1_databases": [{ "binding": "DB", "migrations_dir": "./src/db/core/migrations" }],
          "migrations": [
            { "tag": "v1", "new_sqlite_classes": ["ModelLedger"] },
            { "tag": "v2", "deleted_classes": ["ModelLedger"] },
          ],
        }`
      )
    ).toStrictEqual({
      deletedClasses: ["ModelLedger"],
      migrationDirs: ["apps/core/src/db/core/migrations"],
      databases: [{ dir: "apps/core/src/db/core/migrations", name: "" }],
    });
  });

  it("reads a D1 migration folder outside the config's own by its path from the root", () => {
    expect(
      storageOf(
        "apps/core/wrangler.jsonc",
        `{ "d1_databases": [{ "binding": "KNOWLEDGE", "migrations_dir": "../../packages/brain/src/db/migrations" }] }`
      ).migrationDirs
    ).toStrictEqual(["packages/brain/src/db/migrations"]);
  });
});

describe(replacedDirs, () => {
  const folder = "apps/admin/src/db/migrations";
  const bound = (...names: string[]) =>
    names.map((name) => ({ dir: folder, name }));
  /** The admin's own database, in each stage, as the names module names it. */
  const fresh = new Set([
    namesKey(["grasp-admin-db", "grasp-admin-db-staging"]),
  ]);

  it("finds a platform Worker's folder whose binding names its own fresh database in every stage", () => {
    expect(
      replacedDirs(
        bound("grasp-admin", "grasp-admin-staging"),
        bound("grasp-admin-db", "grasp-admin-db-staging"),
        fresh
      )
    ).toStrictEqual(new Set([folder]));
  });

  it("finds none where a stage's database keeps its name, the new names aren't the platform's own in every stage, or no binding names the folder any more", () => {
    expect({
      kept: replacedDirs(
        bound("grasp-admin", "grasp-admin-staging"),
        bound("grasp-admin", "grasp-admin-staging"),
        fresh
      ),
      // One stage's database kept: its migrations still apply there.
      oneKept: replacedDirs(
        bound("grasp-admin", "grasp-admin-staging"),
        bound("grasp-admin-db", "grasp-admin-staging"),
        fresh
      ),
      // Any other name: never a fresh platform database.
      otherName: replacedDirs(
        bound("grasp-admin", "grasp-admin-staging"),
        bound("grasp-admin-2", "grasp-admin-2-staging"),
        fresh
      ),
      removed: replacedDirs(bound("grasp-admin"), [], fresh),
    }).toStrictEqual({
      kept: new Set(),
      oneKept: new Set(),
      otherName: new Set(),
      removed: new Set(),
    });
  });

  it("refuses core's migrations when its placeholder database name is renamed: each client's database keeps its history", () => {
    const core = "apps/core/src/db/core/migrations";
    const replaced = replacedDirs(
      [{ dir: core, name: "grasp-os-core" }],
      [{ dir: core, name: "grasp-os-core-fresh" }],
      fresh
    );
    const permissions = `${core}/0001_permissions.sql`;
    expect({
      replaced,
      deletable: ofRemovedDatabase(
        permissions,
        branch({
          deleted: [permissions],
          tree: [`${core}/0000_fresh.sql`],
          deletedClasses: [],
          replacedMigrationDirs: [...replaced],
        })
      ),
    }).toStrictEqual({ replaced: new Set(), deletable: false });
  });

  it("reads each env's binding, staging's too", () => {
    expect(
      storageOf(
        "apps/admin/wrangler.jsonc",
        `{
          "d1_databases": [{ "binding": "ADMIN_DB", "database_name": "grasp-admin-db", "migrations_dir": "src/db/migrations" }],
          "env": { "staging": { "d1_databases": [{ "binding": "ADMIN_DB", "database_name": "grasp-admin-db-staging", "migrations_dir": "src/db/migrations" }] } },
        }`
      ).databases
    ).toStrictEqual(bound("grasp-admin-db", "grasp-admin-db-staging"));
  });
});

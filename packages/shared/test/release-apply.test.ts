import { describe, expect, it } from "vite-plus/test";

import { canMove, installMismatch } from "../src/release-apply.ts";
import { MANIFEST_VERSION } from "../src/release.ts";
import type { ReleaseManifest, WorkerEntry } from "../src/release.ts";

// Whether a deployment may move between two releases (`canMove`), and
// whether what it answers is a release installed (`installMismatch`):
// pure, on manifests. Their callers, the admin's operation and promotion,
// are tried end to end in the admin's tests.

/** A Worker of a release, with its Durable Object migrations by tag. */
const worker = (name: string, tags: readonly string[]): WorkerEntry => ({
  name,
  mainModule: "index.js",
  modules: [],
  compatibilityFlags: [],
  bindings: [],
  d1Databases: [],
  durableObjectMigrations: tags.map((tag) => ({ tag })),
  crons: [],
  requiredSecrets: [],
  keepVars: false,
  workersDev: false,
  previewUrls: false,
  observability: {},
});

/** A release with core's migrations `coreTags`, on pi-durable `pi` (none when undefined). */
const release = (
  coreTags: readonly string[],
  pi?: string
): ReleaseManifest => ({
  manifestVersion: MANIFEST_VERSION,
  releaseId: "26.11.1",
  commit: "0".repeat(40),
  createdAt: "2026-11-27T09:00:00.000Z",
  notes: "feat(core): something",
  commits: [],
  wranglerVersion: "4.0.0",
  compatibilityDate: "2026-09-15",
  packages: pi === undefined ? {} : { "@earendil-works/pi-durable": pi },
  workers: {
    core: worker("grasp-os-core", coreTags),
    connect: worker("grasp-os-connect", ["v1"]),
  },
  assets: {},
  modelFiles: [],
  coreConfigShape: 1,
});

const on = (pi?: string) => release(["v1"], pi);

describe("moving a deployment between releases", () => {
  it("lets a deployment go forward, or back to a release with every migration its scripts ran", () => {
    const older = release(["v1", "v2"], "1.6.0");
    const newer = release(["v1", "v2", "v3"], "1.6.2");
    expect({
      forward: canMove(older, newer, {
        migrated: { core: "v2" },
        databasesAt: older,
      }),
      back: canMove(newer, older, {
        migrated: { core: "v2" },
        databasesAt: newer,
      }),
      // A Worker that ran no migration holds nothing back.
      none: canMove(newer, older, {
        migrated: { core: null },
        databasesAt: newer,
      }),
      // Nothing observed: nothing is known to hold it back.
      unobserved: canMove(newer, older, { migrated: {}, databasesAt: newer }),
    }).toStrictEqual({
      forward: null,
      back: null,
      none: null,
      unobserved: null,
    });
  });

  it("refuses to take a script back past a Durable Object migration it ran, naming the Worker", () => {
    const older = release(["v1", "v2"], "1.6.0");
    const newer = release(["v1", "v2", "v3"], "1.6.0");
    expect({
      core: canMove(newer, older, {
        migrated: { core: "v3" },
        databasesAt: newer,
      }),
      // A Worker the target lacks has none of its migrations.
      gone: canMove(newer, older, {
        migrated: { stray: "v1" },
        databasesAt: newer,
      }),
    }).toStrictEqual({
      core: { reason: "behind_migration", worker: "core" },
      gone: { reason: "behind_migration", worker: "stray" },
    });
  });

  it("refuses a release that can't read the chats the running one stores, a patch apart or not", () => {
    const observed = { migrated: {}, databasesAt: on() };
    expect({
      olderMinor: canMove(on("1.6.0"), on("1.5.9"), observed),
      olderMajor: canMove(on("2.0.0"), on("1.9.0"), observed),
      withoutChats: canMove(on("1.6.0"), on(), observed),
      olderPatch: canMove(on("1.6.3"), on("1.6.0"), observed),
      newerMinor: canMove(on("1.5.0"), on("1.6.0"), observed),
      newerMajor: canMove(on("1.9.0"), on("2.0.0"), observed),
      fromNoChats: canMove(on(), on("1.0.0"), observed),
    }).toStrictEqual({
      olderMinor: { reason: "behind_chat_storage" },
      olderMajor: { reason: "behind_chat_storage" },
      withoutChats: { reason: "behind_chat_storage" },
      olderPatch: null,
      newerMinor: null,
      newerMajor: null,
      fromNoChats: null,
    });
  });

  it("names a migration it would go back past before chats it couldn't read", () => {
    const newer = release(["v1", "v2"], "1.6.0");
    const older = release(["v1"], "1.5.0");
    expect(
      canMove(newer, older, { migrated: { core: "v2" }, databasesAt: newer })
    ).toStrictEqual({
      reason: "behind_migration",
      worker: "core",
    });
  });
});

/** A release whose core binds DB with `migrations`, by name. */
const migrated = (migrations: readonly string[]): ReleaseManifest => {
  const base = release(["v1"]);
  const core = worker("grasp-os-core", ["v1"]);
  return {
    ...base,
    workers: {
      ...base.workers,
      core: {
        ...core,
        d1Databases: [
          {
            binding: "DB",
            databaseName: "grasp-os-core",
            migrations: migrations.map((name) => ({
              name,
              r2Key: `migrations/${name}`,
              sha256: "0".repeat(64),
              size: 1,
            })),
          },
        ],
      },
    },
  };
};

/** At `manifest`'s databases, its scripts unobserved. */
const at = (manifest: ReleaseManifest) => ({
  migrated: {},
  databasesAt: manifest,
});

describe("moving a deployment between releases' databases", () => {
  const older = migrated(["0000_init.sql"]);
  const newer = migrated(["0000_init.sql", "0001_more.sql"]);

  it("refuses to go back past a database change, naming the database, and lets a move that keeps every migration go", () => {
    expect({
      back: canMove(newer, older, at(newer)),
      forward: canMove(older, newer, at(older)),
      same: canMove(newer, newer, at(newer)),
      // A release that failed before it migrated: its databases are at
      // the release before, which it may run again.
      unmigrated: canMove(newer, older, at(older)),
      // Databases never migrated hold nothing back.
      never: canMove(newer, older, { migrated: {}, databasesAt: null }),
    }).toStrictEqual({
      back: { reason: "behind_database", database: "grasp-os-core" },
      forward: null,
      same: null,
      unmigrated: null,
      never: null,
    });
  });

  it("refuses to go back to an older release that doesn't use a database the deployment's release added and migrated, and lets a later one stop using it", () => {
    const added: ReleaseManifest = {
      ...older,
      releaseId: "26.11.2",
      workers: {
        ...older.workers,
        connect: {
          ...worker("grasp-os-connect", ["v1"]),
          d1Databases:
            newer.workers.core?.d1Databases.map((database) => ({
              ...database,
              binding: "CONNECT_DB",
              databaseName: "grasp-os-connect",
            })) ?? [],
        },
      },
    };
    const later = { ...older, releaseId: "26.11.3" };
    expect({
      back: canMove(added, older, at(added)),
      stopped: canMove(added, later, at(added)),
    }).toStrictEqual({
      back: { reason: "behind_database", database: "grasp-os-connect" },
      stopped: null,
    });
  });
});

describe("what a deployment answers it runs", () => {
  const to = migrated(["0000_init.sql", "0001_more.sql"]);

  it("takes the release on its last migration", () => {
    expect({
      exact: installMismatch(to, "core", {
        release: to.releaseId,
        schema: { DB: "0001_more.sql" },
      }),
      // A release that migrates nothing holds no database to a name.
      none: installMismatch(migrated([]), "core", {
        release: migrated([]).releaseId,
        schema: { DB: null },
      }),
    }).toStrictEqual({ exact: null, none: null });
  });

  it("refuses another release or none, and a database at any migration but the release's last", () => {
    const schemaOff = { reason: "schema", binding: "DB" };
    const atSchema = (schema: Record<string, string | null>) =>
      installMismatch(to, "core", { release: to.releaseId, schema });
    expect({
      other: installMismatch(to, "core", {
        release: "26.11.0",
        schema: { DB: "0001_more.sql" },
      }),
      unnamed: installMismatch(to, "core", {
        release: null,
        schema: { DB: "0001_more.sql" },
      }),
      behind: atSchema({ DB: "0000_init.sql" }),
      empty: atSchema({ DB: null }),
      // It answers for its databases, but not this one.
      unanswered: atSchema({}),
      // Ahead of it: a release since changed it, which this one may not read.
      ahead: atSchema({ DB: "0002_later.sql" }),
    }).toStrictEqual({
      other: { reason: "release" },
      unnamed: { reason: "release" },
      behind: schemaOff,
      empty: schemaOff,
      unanswered: schemaOff,
      ahead: schemaOff,
    });
  });
});

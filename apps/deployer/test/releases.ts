/**
 * Publishes releases to the test pool's R2 bucket laid out as CI publishes
 * them (scripts/release/upload-release.ts): content-addressed blobs first,
 * then GitHub's proofs for the manifest (test/github.ts), then
 * `releases/<id>/manifest.json`.
 */
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import {
  assetContentKey,
  assetKey,
  MANIFEST_VERSION,
  manifestKey,
  migrationKey,
  modelBlobKey,
  modelFilesBinding,
  moduleKey,
  proofKey,
  releaseManifestSchema,
  releaseProofKinds,
  sha256OfBytes,
} from "@grasp-os/shared/release";
import type { ReleaseManifest, WorkerEntry } from "@grasp-os/shared/release";
import {
  nextReleaseId as nextPublishedId,
  parsePublishedReleaseId,
} from "@grasp-os/shared/release-id";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import { adminDatabase } from "../src/db/act.ts";
import { releases } from "../src/db/schema.ts";
import { githubProof } from "./github.ts";

const encoder = new TextEncoder();

/**
 * A test release's packages with core on pi-durable `version`, whose minor
 * is how it stores chats (`canMove`, @grasp-os/shared/release-apply).
 */
export const onPi = (version: string) => ({
  packages: { "@earendil-works/pi-durable": version },
});

/** What a test release holds; everything else is fixed. */
export interface ReleaseSpec {
  notes: string;
  /**
   * The commits on main before its own it names, newest first: none by
   * default. Its own comes first, with `notes` as its subject.
   */
  earlier?: { commit: string; subject: string }[];
  /** core's entry module. */
  core?: string;
  /**
   * core's other modules, by name, as its bundle splits it
   * (apps/core/build-steps/bundle.ts): its chunks (`.js`) and their source
   * maps (`.js.map`).
   */
  coreModules?: Record<string, string>;
  /** connect's entry module. */
  connect?: string;
  /** core's D1 migrations, by file name, in order. */
  migrations?: Record<string, string>;
  /** core's static assets, by URL path. */
  assets?: Record<string, string>;
  packages?: Record<string, string>;
  crons?: string[];
  /** Secrets core requires besides its derived ones. */
  coreSecrets?: string[];
  /** core's Durable Object migration tags, in order: `v1` by default. */
  durableObjectMigrations?: string[];
  /**
   * The model files it names, by name, and their contents: given at all
   * (none, too), core binds
   * `MODEL_FILES` to `grasp-os-models`, as the real one does.
   */
  modelFiles?: Record<string, string>;
  /**
   * The shape of the config its core parses to let people in
   * (deployment-config.ts `coreConfigShape`): this code's by default.
   */
  coreConfigShape?: number;
}

/** A built release: its manifest and every blob, by R2 key. */
export interface TestRelease {
  id: string;
  manifest: ReleaseManifest;
  /** The manifest as it's stored. */
  manifestText: string;
  blobs: Map<string, Uint8Array>;
}

// Every release is published in one month far in the future, so each new
// one is the newest in the bucket, its ids made as CI's publish makes them
// (@grasp-os/shared/release-id). They start at N 8, so the first releases
// already go from one digit to two: any order by text instead of by
// number shows.
const publishedIn = new Date(Date.UTC(2089, 10, 15));
const FIRST_N = 8;

/**
 * The ids taken so far: kept on `globalThis`, as the browser journeys'
 * Worker may evaluate this module again (apps/admin/test/e2e-worker.ts
 * keeps its fake there for the same reason), and a release built after
 * that must still be the newest.
 */
const takenKey = Symbol.for("grasp-os.test-releases.taken");
const isTaken = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string");
const held: unknown = Reflect.get(globalThis, takenKey);
const taken: string[] = isTaken(held) ? held : [];
if (!isTaken(held)) {
  for (let n = 1; n < FIRST_N; n += 1) {
    taken.push(nextPublishedId(taken, publishedIn));
  }
  Reflect.set(globalThis, takenKey, taken);
}
// Build times a minute apart, in the order of the releases' ids: never
// the same millisecond, however fast the test runs.
const firstBuild = Date.now();

const randomHex = (length: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) =>
    (byte % 16).toString(16)
  ).join("");

/** A new release id, newer than every one before it in this file. */
export const nextReleaseId = (): string => {
  const id = nextPublishedId(taken, publishedIn);
  taken.push(id);
  return id;
};

const file = async (
  name: string,
  content: string,
  key: (hash: string) => string,
  blobs: Map<string, Uint8Array>
) => {
  const bytes = encoder.encode(content);
  const sha256 = await sha256OfBytes(bytes);
  blobs.set(key(sha256), bytes);
  return { name, sha256, size: bytes.length, r2Key: key(sha256) };
};

const worker = (
  name: string,
  crons: string[]
): Omit<WorkerEntry, "modules"> => ({
  name,
  mainModule: "index.js",
  compatibilityFlags: ["nodejs_compat"],
  bindings: [],
  d1Databases: [],
  durableObjectMigrations: [],
  crons,
  requiredSecrets: [],
  keepVars: true,
  workersDev: false,
  previewUrls: false,
  observability: { enabled: true },
});

/** Builds release `id` from `spec`, without publishing it. */
export const buildRelease = async (
  spec: ReleaseSpec,
  id = nextReleaseId()
): Promise<TestRelease> => {
  const blobs = new Map<string, Uint8Array>();
  const module = async (content: string, name = "index.js") => ({
    ...(await file(name, content, moduleKey, blobs)),
    type: name.endsWith(".map") ? ("sourcemap" as const) : ("esm" as const),
  });
  const migrations = await Promise.all(
    Object.entries(
      spec.migrations ?? { "0000_init.sql": "CREATE TABLE a (id TEXT);" }
    ).map(
      async ([name, content]) => await file(name, content, migrationKey, blobs)
    )
  );
  // The database connect binds, as in the real release.
  const connectDb = await file(
    "0000_connect.sql",
    "CREATE TABLE c (id TEXT);",
    migrationKey,
    blobs
  );
  const assetManifest: Record<string, { hash: string; size: number }> = {};
  const assets: ReleaseManifest["assets"] = {};
  for (const [path, content] of Object.entries(
    spec.assets ?? { "/index.html": "<html></html>" }
  )) {
    const bytes = encoder.encode(content);
    // oxlint-disable-next-line no-await-in-loop -- a handful of assets
    const hash = await assetContentKey(bytes, path);
    assetManifest[path] = { hash, size: bytes.length };
    assets[hash] = { size: bytes.length, r2Key: assetKey(hash) };
    blobs.set(assetKey(hash), bytes);
  }
  const modelFiles = await Promise.all(
    Object.entries(spec.modelFiles ?? {}).map(
      async ([name, content]) => await file(name, content, modelBlobKey, blobs)
    )
  );
  const commit = randomHex(40);
  const manifest = releaseManifestSchema.parse({
    coreConfigShape: spec.coreConfigShape ?? coreConfigShape,
    manifestVersion: MANIFEST_VERSION,
    releaseId: id,
    commit,
    // From the id's run, so releases built at once still get their order.
    createdAt: new Date(
      firstBuild + (parsePublishedReleaseId(id)?.n ?? 0) * 60_000
    ).toISOString(),
    notes: spec.notes,
    commits: [{ commit, subject: spec.notes }, ...(spec.earlier ?? [])],
    wranglerVersion: "4.0.0",
    compatibilityDate: "2026-09-15",
    packages: spec.packages ?? { zod: "4.0.0" },
    workers: {
      connect: {
        ...worker("grasp-os-connect", []),
        requiredSecrets: ["CAPABILITY_SIGNING_KEY"],
        modules: [await module(spec.connect ?? "export default {};")],
        bindings: [{ type: "d1", name: "DB", id: "$D1_DB_ID" }],
        d1Databases: [
          {
            binding: "DB",
            databaseName: "grasp-os-connect",
            migrations: [connectDb],
          },
        ],
      },
      core: {
        ...worker("grasp-os-core", spec.crons ?? ["* * * * *"]),
        requiredSecrets: [
          "ROUTER_SECRET",
          "BETTER_AUTH_SECRET",
          "CAPABILITY_SIGNING_KEY",
          ...(spec.coreSecrets ?? []),
        ],
        durableObjectMigrations: (spec.durableObjectMigrations ?? ["v1"]).map(
          (tag) => ({ tag, new_sqlite_classes: [`Class${tag}`] })
        ),
        modules: [
          await module(spec.core ?? "export default { core: 1 };"),
          ...(await Promise.all(
            Object.entries(spec.coreModules ?? {}).map(
              async ([name, content]) => await module(content, name)
            )
          )),
        ],
        bindings: [
          {
            type: "durable_object_namespace",
            name: "WORKSPACES",
            class_name: "Workspace",
          },
          {
            type: "workflow",
            name: "WORKFLOWS",
            workflow_name: "grasp-os-workflows",
            class_name: "WorkflowDispatcher",
          },
          { type: "service", name: "CONNECT", service: "grasp-os-connect" },
          { type: "worker_loader", name: "LOADER" },
          { type: "version_metadata", name: "CF_VERSION_METADATA" },
          { type: "assets", name: "ASSETS" },
          { type: "d1", name: "DB", id: "$D1_DB_ID" },
          {
            type: "r2_bucket",
            name: "FILES",
            bucket_name: "grasp-os-files",
            jurisdiction: "eu",
          },
          {
            type: "r2_bucket",
            name: "AUDIT_ARCHIVE",
            bucket_name: "grasp-os-audit-archive",
            jurisdiction: "eu",
          },
          ...(spec.modelFiles === undefined
            ? []
            : [
                {
                  type: "r2_bucket",
                  name: modelFilesBinding,
                  bucket_name: "grasp-os-models",
                  jurisdiction: "eu",
                },
              ]),
        ],
        d1Databases: [
          { binding: "DB", databaseName: "grasp-os-core", migrations },
        ],
        assets: { config: {}, manifest: assetManifest },
      },
    },
    assets,
    modelFiles,
  });
  return {
    id,
    manifest,
    manifestText: `${JSON.stringify(manifest, null, 2)}\n`,
    blobs,
  };
};

/**
 * Stores a release's blobs, as CI does before its manifest: each with its
 * SHA-256, which R2 checks and keeps.
 */
export const putBlobs = async (
  release: Pick<TestRelease, "blobs">
): Promise<void> => {
  await Promise.all(
    [...release.blobs].map(
      async ([key, bytes]) =>
        await env.RELEASES.put(key, bytes, {
          sha256: await sha256OfBytes(new Uint8Array(bytes)),
        })
    )
  );
};

/** The SHA-256 of a release's manifest as it's stored: what its proofs vouch for. */
export const manifestSha256Of = async (
  release: Pick<TestRelease, "manifestText">
): Promise<string> => await sha256OfBytes(encoder.encode(release.manifestText));

/**
 * Stores a release's manifest, as CI does last, after GitHub's proofs for
 * it: CI's, and the approved promotion's, which production's bucket holds
 * besides.
 */
export const putManifest = async (release: TestRelease): Promise<void> => {
  const vouched = {
    manifestSha256: await manifestSha256Of(release),
    commit: release.manifest.commit,
  };
  await Promise.all(
    releaseProofKinds.map(async (kind) => {
      await env.RELEASES.put(
        proofKey(vouched.manifestSha256, kind),
        await githubProof(kind, vouched)
      );
    })
  );
  await env.RELEASES.put(manifestKey(release.id), release.manifestText);
};

/**
 * Records `manifest` imported, as an import that checked it out does
 * (src/releases/import.ts): the manifest in the bucket, where every read
 * of it goes, and its record with its SHA-256, built and imported at
 * `builtAt`.
 */
export const recordImported = async (
  manifest: ReleaseManifest,
  builtAt = new Date()
): Promise<void> => {
  const text = JSON.stringify(manifest);
  await env.RELEASES.put(manifestKey(manifest.releaseId), text);
  await adminDatabase(env.DB)
    .insert(releases)
    .values({
      id: manifest.releaseId,
      commitSha: manifest.commit,
      notes: manifest.notes,
      manifestSha256: await sha256OfBytes(encoder.encode(text)),
      builtAt,
      importedAt: builtAt,
    });
};

/**
 * Rewrites release `releaseId`'s stored manifest as an import from before
 * its manifest named its config shape kept it, its record's hash its own:
 * what it was imported as, in a format this deployer no longer reads
 * (`release_format_retired`), as a deployer updated past it reads it.
 */
export const retireRelease = async (releaseId: string): Promise<void> => {
  const stored = await env.RELEASES.get(manifestKey(releaseId));
  const { coreConfigShape: _shape, ...manifest } = releaseManifestSchema.parse(
    JSON.parse((await stored?.text()) ?? "{}")
  );
  const text = JSON.stringify(manifest);
  await env.RELEASES.put(manifestKey(releaseId), text);
  await adminDatabase(env.DB)
    .update(releases)
    .set({ manifestSha256: await sha256OfBytes(encoder.encode(text)) })
    .where(eq(releases.id, releaseId));
};

/** Changes release `releaseId`'s stored manifest since its import: its hash no longer holds. */
export const tamperRelease = async (releaseId: string): Promise<void> => {
  const stored = await env.RELEASES.get(manifestKey(releaseId));
  const manifest = releaseManifestSchema.parse(
    JSON.parse((await stored?.text()) ?? "{}")
  );
  await env.RELEASES.put(
    manifestKey(releaseId),
    JSON.stringify({ ...manifest, notes: "feat(core): rewritten" })
  );
};

/** Builds a release from `spec` and publishes it, blobs first. */
export const publishRelease = async (
  spec: ReleaseSpec
): Promise<TestRelease> => {
  const release = await buildRelease(spec);
  await putBlobs(release);
  await putManifest(release);
  return release;
};

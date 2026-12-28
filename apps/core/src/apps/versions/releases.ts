import {
  contractFingerprints,
  contractsFormatVersion,
  generatedPaths,
  readSealedWorkflows,
  readAppManifest,
  schemaHash,
} from "@grasp-os/runtime/host";
import type {
  AppManifest,
  WorkflowBindingExtras,
} from "@grasp-os/runtime/host";
import {
  checkEvidencePath,
  releaseFormatVersion,
  appVersionManifestSchema,
  versionErrors,
} from "@grasp-os/shared/app-releases";
import type {
  DataStoreBinding,
  ReleaseArtifact,
  AppVersionManifest,
} from "@grasp-os/shared/app-releases";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalText, deepFreeze } from "@grasp-os/shared/json";
import { lazyPromise } from "@grasp-os/shared/lazy";
import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import {
  isPackageAssetType,
  packageFileTypes,
} from "@grasp-os/shared/packages";
import type { PackageAssetType } from "@grasp-os/shared/packages";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { appReleaseStores, releaseManifests } from "../../db/core/schema.ts";
import { keepRecent, readRecent } from "../../platform/keep-recent.ts";
import type { SealedPages } from "../pages/frame/builds.ts";
import type { PublishedPages } from "../pages/frame/document.ts";
import { pageArtifact } from "./builds.ts";
import { evidenceMatches } from "./check-evidence.ts";
import { cachedFilesManifest, filesManifest } from "./inspection.ts";
import { evidenceFits } from "./migration-run.ts";
import {
  releaseRevocationRead,
  releaseRevocationSql,
  requireInForceIn,
} from "./release-in-force.ts";
import {
  artifactKey,
  generationsOf,
  verifiedArtifactBytes,
} from "./sealed-artifacts.ts";
import { readsAtOnce } from "./server-packages.ts";
import type { PackageReader, ServerPackage } from "./server-packages.ts";

// An App's release as it was sealed (sealing.ts), loaded and verified:
// every invocation runs from it, never from source again. Threat model,
// and how each is closed:
//
// - A release is served that isn't the one sealed: loading reads back its
//   manifest and every artifact, and checks every hash, the manifest's,
//   each artifact's and the contracts' (`loadRelease`), and that its store
//   is the one its App has.
// - A load that dies mid-read without settling (an object reset; not a
//   cancelled request, which `sharedRun` keeps it past) holds every later
//   load of that release in the isolate, or a load that
//   failed or ran on past its time is served as verified: loads of one
//   release share one only for as long as a load may take (`sharedRun`),
//   and only a load that verified every byte keeps its release
//   (`verified`); a failure keeps nothing (`loadRelease`).
// - A release vouches for itself: its trust is never the manifest's;
//   revocation is the host's record (`release_manifests`).
// - A release's packages held whole: a load keeps none of their text
//   (`verified`): its server code's are read and checked before a call,
//   where the core isolate doesn't hold them already (server-packages.ts),
//   its pages' served by stream from their artifacts as a frame asks for
//   them (`sealedPages`).

/** A release as the host runs it: verified, every hash checked. */
export interface Release {
  readonly manifest: AppVersionManifest;
  readonly manifestHash: string;
  /** The App's registration, read as the host reads it. */
  readonly app: AppManifest;
  /** Each function's contract fingerprint, by path. */
  readonly fingerprints: Readonly<Record<string, string>>;
  /**
   * The App's code, as modules by flat name, each importing the files of
   * its approved packages by name (`packages`), never holding their code.
   */
  readonly modules: Readonly<Record<string, string>>;
  /**
   * The files of its approved packages its server code loads, by name,
   * with their bytes' SHA-256 and size: read only as an isolate of it
   * starts (`readPackages`, server-packages.ts), never kept with it.
   */
  readonly packages: readonly ServerPackage[];
  /** The approved graph its packages are of, if it has any: what a revocation of it stops. */
  readonly packageGraph: string | null;
  /**
   * The files of its approved packages only its tests load (`sealedTests`),
   * as `packages` names its server code's: never loaded by its server code.
   */
  readonly testPackages: readonly ServerPackage[];
  /** Reads a file of `packages` or `testPackages` where the release keeps it: its artifacts, or a draft's from the builder's files. */
  readonly readPackages: PackageReader;
  /**
   * The SDK's modules it was inspected with, by flat name, sealed with it
   * (`sdk/` artifacts): what it runs with, whatever SDK the host has now.
   */
  readonly sdk: Readonly<Record<string, string>>;
  /** The store it reads and writes, if it declares tables. */
  readonly store: DataStoreBinding | null;
  /**
   * What its seal resolved of each workflow it declares
   * (bindings/bound-workflows.ts), as its contracts seal it: what its
   * references were generated with, whatever the App's bindings say now.
   */
  readonly workflows: readonly WorkflowBindingExtras[];
}

/** `contracts.json` as the host reads it back. */
// It names no release: the release's manifest names it by its hash.
export const contractsSchema = z.strictObject({
  formatVersion: z.literal(contractsFormatVersion),
  manifest: z.unknown(),
  fingerprints: z.record(z.string(), z.string()),
  workflows: z.record(z.string(), z.unknown()),
});

/**
 * Releases loaded and verified, by manifest hash: their content never
 * changes. Only a load that verified every byte against that hash puts
 * one here, so a failed load leaves nothing, and two loads of one hash
 * can only put the same release.
 */
const verified = new Map<string, VerifiedRelease>();

/**
 * A release as its load verified it, as the isolate keeps it
 * (`verified`): no text of its packages, nor a way to read them, which
 * each load gives it (`storedPackages`).
 */
type VerifiedRelease = Omit<Release, "manifestHash" | "readPackages">;

/** How many verified releases one isolate keeps. */
const verifiedMax = 32;

/**
 * Reads an artifact's bytes by their SHA-256, given how many bytes the
 * manifest says it has: undefined for none. A reader may answer undefined
 * for one of another size without reading it.
 */
type ArtifactReader = (
  sha256: string,
  bytes: number
) => Promise<ArrayBuffer | Uint8Array | undefined>;

/** The live generation of each of `manifest`'s artifacts that has one, by its SHA-256: one read of D1 for all of them. */
const artifactGenerations = async (
  env: Env,
  manifest: AppVersionManifest
): Promise<Map<string, string>> =>
  await generationsOf(
    env,
    manifest.artifacts.map(({ sha256 }) => sha256)
  );

/** The stored object of artifact `sha256` under its generation in `generations`; null for none. */
const artifactObject = async (
  env: Env,
  generations: ReadonlyMap<string, string>,
  sha256: string
): Promise<R2ObjectBody | null> => {
  const generation = generations.get(sha256);
  return generation === undefined
    ? null
    : await env.FILES.get(artifactKey(sha256, generation));
};

/** The artifacts stored under `generations` (`storedArtifacts`). */
const artifactsAt =
  (env: Env, generations: ReadonlyMap<string, string>): ArtifactReader =>
  async (sha256, bytes) => {
    const object = await artifactObject(env, generations, sha256);
    if (object !== null && object.size !== bytes) {
      await object.body.cancel();
    }
    return object?.size === bytes ? await object.arrayBuffer() : undefined;
  };

/**
 * `manifest`'s artifacts, as stored: in R2, under each artifact's live
 * generation. One whose size isn't the manifest's is never read, so an
 * object grown in R2 costs no memory before it is refused.
 */
const storedArtifacts = async (
  env: Env,
  manifest: AppVersionManifest
): Promise<ArtifactReader> =>
  artifactsAt(env, await artifactGenerations(env, manifest));

/**
 * The SHA-256 of `manifest`'s artifacts as stored (`storedArtifacts`),
 * each streamed through the hash, never held whole: empty for one
 * missing or of another size, never read.
 */
const storedDigests = async (
  env: Env,
  manifest: AppVersionManifest
): Promise<(sha256: string, bytes: number) => Promise<string>> => {
  const generations = await artifactGenerations(env, manifest);
  return async (sha256, bytes) => {
    const object = await artifactObject(env, generations, sha256);
    if (object === null || object.size !== bytes) {
      await object?.body.cancel();
      return "";
    }
    const digest = new crypto.DigestStream("SHA-256");
    await object.body.pipeTo(digest);
    return toHex(new Uint8Array(await digest.digest));
  };
};

/**
 * `manifest`'s package files, as stored (`storedArtifacts`): their
 * generations read only once a file is first read, before a call, and
 * read again by the next where they couldn't be.
 */
export const storedPackages = (
  env: Env,
  manifest: AppVersionManifest
): PackageReader => {
  const reader = lazyPromise(async () => await storedArtifacts(env, manifest));
  return async (sha256, bytes) => await (await reader())(sha256, bytes);
};

/**
 * Where a release keeps the files of its approved packages its server
 * code loads (`packages/<graph>/<address>.js`), those its pages load
 * (`page-packages/…`, a stylesheet or a file one points at by its
 * address and its type, `<address>.css`, `packageAssetAddress`) and
 * those only its tests load (`test-packages/…`):
 * their graph in their path, which the manifest's hash covers.
 */
const packagePattern = new RegExp(
  `^(?<kind>packages|page-packages|test-packages)/(?<graph>[0-9a-f]{64})/(?<name>[0-9a-f]{64}\\.(?:${Object.keys(packageFileTypes).join("|")}))$`,
  "u"
);

/** What a release's package files are loaded by. */
export type PackageKind = "packages" | "page-packages" | "test-packages";

/** The artifact path of the file of an approved package of `graph` named `name` (`<address>.<type>`), for `kind`. */
export const packageArtifactPath = (
  kind: PackageKind,
  graph: string,
  name: string
): string => `${kind}/${graph}/${name}`;

/**
 * Of `manifest`, the files of its approved packages its server code
 * loads, those only its tests load, and the graph they are of (the
 * pages' or the tests' where its server code has none).
 */
export const packagesOfManifest = (
  manifest: AppVersionManifest
): Pick<Release, "packages" | "packageGraph" | "testPackages"> => {
  const packages: ServerPackage[] = [];
  const testPackages: ServerPackage[] = [];
  let packageGraph: string | null = null;
  for (const { path, sha256, bytes } of manifest.artifacts) {
    const found = packagePattern.exec(path)?.groups;
    if (found?.graph === undefined || found.name === undefined) {
      continue;
    }
    if (found.kind === "packages") {
      packages.push({ name: found.name, sha256, bytes });
      ({ graph: packageGraph } = found);
    } else {
      if (found.kind === "test-packages") {
        testPackages.push({ name: found.name, sha256, bytes });
      }
      packageGraph ??= found.graph;
    }
  }
  return { packages, packageGraph, testPackages };
};

/**
 * The loads running now in this isolate, by manifest hash: loads of a
 * release asked for while one runs share it. A load runs on past the
 * request that started it, so a cancelled request leaves it to finish for
 * the next; one that dies without settling (an object reset) is waited
 * for only as long as a load may take (`sharedRun`, `releaseReadMs`),
 * never until the release is evicted.
 */
const verifying = new Map<string, SharedRun<VerifiedRelease>>();

/**
 * The longest a load of a release takes: its manifest bounds how many
 * artifacts it reads (one R2 read and one hash of each), one after the
 * other, so a base for the first plus a share for each. A real release
 * has a few dozen and loads in well under a second; past this, a load
 * is taken for abandoned and the next to ask reads it anew.
 */
const releaseReadBaseMs = 5000;

/** {@link releaseReadBaseMs}'s share for each artifact a release reads. */
const releaseArtifactReadMs = 100;

/**
 * How long a load of `manifest` may take before it is taken for
 * abandoned, or less where tests set `RELEASE_READ_MS`.
 */
const releaseReadMs = (env: Env, manifest: AppVersionManifest): number => {
  const bound =
    releaseReadBaseMs + manifest.artifacts.length * releaseArtifactReadMs;
  const set = Number(env.RELEASE_READ_MS);
  return Number.isInteger(set) && set > 0 && set < bound ? set : bound;
};

/** The artifact `entry` names found missing or changed: `version.artifact_corrupt`, logged. */
const corruptArtifact = (entry: ReleaseArtifact): Error => {
  log.error("release.artifact_corrupt", {
    path: entry.path,
    sha256: entry.sha256,
  });
  return versionErrors.create("version.artifact_corrupt", {
    path: entry.path,
  });
};

/** The bytes of the artifact `entry` names, checked against its hash and size. */
const artifactBytes = async (
  read: ArtifactReader,
  entry: ReleaseArtifact
): Promise<ArrayBuffer | Uint8Array> => {
  const bytes = await verifiedArtifactBytes(
    await read(entry.sha256, entry.bytes),
    entry
  );
  if (bytes === undefined) {
    throw corruptArtifact(entry);
  }
  return bytes;
};

/** The text of the artifact `entry` names (`artifactBytes`), as UTF-8. */
const artifactText = async (
  read: ArtifactReader,
  entry: ReleaseArtifact
): Promise<string> =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    await artifactBytes(read, entry)
  );

/**
 * Where a release's sealed pages are among its artifacts
 * (apps/pages/frame/builds.ts `sealedPagesPath`): one build of them all,
 * named by its artifact (`pageArtifact`, what an admin approves and its
 * frame's scope), each of its App modules, bundled, an artifact of its own
 * (`sealedChunkPath`), served from there as its frame asks for it.
 */
const sealedPagesPattern = /^page-builds\/(?<artifact>[0-9a-f]{64})\.json$/u;

/** Where a release keeps its pages' bundled App modules (`sealedChunkPath`). */
const sealedChunksDir = "page-chunks/";

/**
 * Where a release keeps each kit file its pages load, by its name, the
 * SHA-256 of its bytes: an artifact like any other, so the same file
 * sealed by every App and version is stored once, and kept while any
 * release names it (sealed-artifacts.ts). Their pages' frame loads it
 * from where core archives it, put back from here when it is gone
 * (apps/pages/frame/document.ts `publishedFrameResponse`).
 */
export const kitArtifactPath = (file: string): string => `kit/${file}.js`;

/** Whether `path` is of a release's sealed pages: their build, its modules, or its kit files. */
const isPagesPath = (path: string): boolean =>
  sealedPagesPattern.test(path) ||
  path.startsWith(sealedChunksDir) ||
  path.startsWith("kit/");

const kitFileSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * Sealed pages, as their artifact holds them (apps/pages/frame/builds.ts
 * `SealedPages`): core's own build of them, the App's alone, each module
 * by the SHA-256 of its bytes; those modules and the kit's files they
 * load are artifacts of their own (`sealedChunkPath`, `kitArtifactPath`).
 */
const sealedPagesSchema = z.strictObject({
  entry: z.string(),
  runtime: z.string(),
  modules: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/u)),
  addresses: z.record(z.string(), z.string()),
  packages: z.record(
    z.string().regex(/^[0-9a-f]{64}$/u),
    z.strictObject({
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      size: z.int().min(0),
      type: z
        .custom<PackageAssetType>(
          (value) => typeof value === "string" && isPackageAssetType(value)
        )
        .optional(),
    })
  ),
  packageGraph: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  kit: z.record(z.string(), kitFileSchema),
  lazyKit: z.array(kitFileSchema),
  css: z.string(),
  preload: z.array(z.string().regex(/^[0-9a-f]{64}$/u)),
});

/** Where a release's sealed SDK modules are among its artifacts. */
export const sdkArtifactDir = "sdk/";

/**
 * Where a release keeps its tests as its seal built them (`sealedTests`):
 * read only when they run, and by a read-back.
 */
export const testsPath = "tests.json";

/**
 * A release's tests as its seal built them, with its server code and of
 * the same packages: their modules but for those of its server code, or
 * why they don't build.
 */
const sealedTestsSchema = z.union([
  z.strictObject({ modules: z.record(z.string(), z.string()) }),
  z.strictObject({
    diagnostics: z.array(
      z.strictObject({
        file: z.string().optional(),
        line: z.int().optional(),
        message: z.string(),
      })
    ),
  }),
]);

/** A release's tests as sealed (`sealedTestsSchema`). */
type SealedTests = z.infer<typeof sealedTestsSchema>;

/** A manifest's whole release, every artifact read back and checked. */
const verifiedRelease = async (
  read: ArtifactReader,
  manifest: AppVersionManifest,
  /**
   * Whether the sealed pages and tests are read too. A load to run the
   * App's code leaves them: they are read, and checked against their
   * hashes, when a page opens (`sealedPages`) or the tests run
   * (`sealedTests`), and by a read-back (`readBackRelease`).
   */
  { pages }: { pages: boolean }
): Promise<VerifiedRelease> => {
  // Its packages' files are never read here: an isolate's start reads
  // its server code's (server-packages.ts), a published frame serves its
  // pages' from the release's own (apps/pages/frame/modules.ts).
  const wanted = manifest.artifacts.filter(
    ({ path }) =>
      !packagePattern.test(path) &&
      (pages || !(isPagesPath(path) || path === testsPath))
  );
  // Each path in the manifest's order, whichever read ends first: a
  // path's text set later keeps its place.
  const texts = new Map(wanted.map(({ path }): [string, string] => [path, ""]));
  // As a package load reads its files: a failure stops the rest.
  await mapConcurrently(wanted, readsAtOnce, async (entry) => {
    texts.set(entry.path, await artifactText(read, entry));
  });
  const contractsText = texts.get(generatedPaths.contracts);
  if (
    contractsText === undefined ||
    (await sha256Hex(contractsText)) !== manifest.contractHash
  ) {
    throw versionErrors.create("version.artifact_corrupt", {
      path: generatedPaths.contracts,
    });
  }
  let app: AppManifest;
  let fingerprints: Record<string, string>;
  let workflows: WorkflowBindingExtras[];
  try {
    const contracts = contractsSchema.parse(JSON.parse(contractsText));
    app = readAppManifest(JSON.stringify(contracts.manifest));
    ({ fingerprints } = contracts);
    workflows = readSealedWorkflows(contracts.workflows);
    if (
      canonicalText(await contractFingerprints(app)) !==
        canonicalText(fingerprints) ||
      (await schemaHash(app.schema)) !== manifest.schemaHash ||
      !(await evidenceFits(app.migrations, manifest.migrationEvidence))
    ) {
      throw new Error("The contracts don't match their release");
    }
  } catch (error) {
    log.error("release.contracts_corrupt", errorFields(error));
    throw versionErrors.create("version.artifact_corrupt", {
      path: generatedPaths.contracts,
    });
  }
  const [store = null] = manifest.dataStoreBindings;
  const modules: Record<string, string> = {};
  const sdk: Record<string, string> = {};
  for (const [path, text] of texts) {
    if (path.startsWith("modules/")) {
      modules[path.slice("modules/".length)] = text;
    } else if (path.startsWith(sdkArtifactDir)) {
      sdk[path.slice(sdkArtifactDir.length)] = text;
    }
  }
  // The check's evidence, under the hash the manifest names, recorded
  // against this release and what it seals (check-evidence.ts).
  const evidenceEntry = manifest.artifacts.find(
    ({ path }) => path === checkEvidencePath
  );
  if (
    evidenceEntry?.sha256 !== manifest.verificationReportHash ||
    !(await evidenceMatches(
      manifest,
      { manifest: app, modules, sdk },
      texts.get(checkEvidencePath) ?? ""
    ))
  ) {
    log.error("release.evidence_corrupt", {
      app: manifest.resourceId,
      version: manifest.resourceVersion,
    });
    throw versionErrors.create("version.artifact_corrupt", {
      path: checkEvidencePath,
    });
  }
  // Shared by every load of the release in this isolate: frozen, so no
  // caller changes what another runs.
  return deepFreeze({
    manifest,
    app,
    fingerprints,
    modules,
    ...packagesOfManifest(manifest),
    sdk,
    store,
    workflows,
  });
};

/**
 * The manifest in `text`, the release of `key`'s: canonical, of the known
 * shape, and naming that release; `version.outdated` for one
 * sealed in another release format, `version.manifest_corrupt` otherwise.
 */
const manifestOf = (
  text: string,
  key: { app: AppId; version: number }
): AppVersionManifest => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw versionErrors.create("version.manifest_corrupt");
  }
  // Its hash checked already: a format this platform doesn't read is a
  // release of another platform version, not tampering.
  const format: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "formatVersion")
      : undefined;
  if (typeof format === "number" && format !== releaseFormatVersion) {
    throw versionErrors.create("version.outdated");
  }
  let manifest: AppVersionManifest;
  try {
    manifest = appVersionManifestSchema.parse(parsed);
  } catch {
    throw versionErrors.create("version.manifest_corrupt");
  }
  // The App's own release, as canonical text.
  if (
    manifest.resourceId !== key.app ||
    manifest.resourceVersion !== key.version ||
    canonicalText(manifest) !== text
  ) {
    throw versionErrors.create("version.manifest_corrupt");
  }
  return manifest;
};

/** Whether the host's record of the store binding is the manifest's. */
const bindingAgrees = (
  manifest: AppVersionManifest,
  binding: { storeId: string; schemaHash: string } | undefined
): boolean => {
  const [store] = manifest.dataStoreBindings;
  if (store === undefined || binding === undefined) {
    return store === undefined && binding === undefined;
  }
  return (
    binding.storeId === store.storeId && binding.schemaHash === store.schemaHash
  );
};

/** The host's record of the store `app`'s `version` binds, as a condition. */
const storeBindingOf = (app: string, version: number | SQL): SQL =>
  sql.join(
    [eq(appReleaseStores.appId, app), eq(appReleaseStores.version, version)],
    sql` AND `
  );

/**
 * The sealed manifest of `app`'s `version`, whether it is in force
 * (`releaseRevocationSql`) and the host's record of its store binding, as
 * statements to batch with others (`manifestFrom` and `releaseFrom` read
 * them back). `version` may be SQL, as the App's current version is read
 * by the batch itself.
 */
export const manifestReads = (
  db: DrizzleD1Database,
  app: string,
  version: number | SQL
) =>
  [
    db
      .select({
        manifest: releaseManifests.manifest,
        hash: releaseManifests.manifestHash,
        revocation: releaseRevocationSql(sql`${releaseManifests}`),
      })
      .from(releaseManifests)
      .where(
        and(
          eq(releaseManifests.appId, app),
          eq(releaseManifests.version, version)
        )
      )
      .limit(1),
    db
      .select({
        storeId: appReleaseStores.storeId,
        schemaHash: appReleaseStores.schemaHash,
        manifestHash: appReleaseStores.manifestHash,
      })
      .from(appReleaseStores)
      .where(storeBindingOf(app, version))
      .limit(1),
  ] as const;

/**
 * The ID of the store the host bound `app`'s `version` to, as SQL: for a
 * batch that reads the store with the manifest that binds it.
 */
export const boundStoreSql = (app: string, version: number | SQL): SQL =>
  sql`(SELECT ${appReleaseStores.storeId} FROM ${appReleaseStores} WHERE ${storeBindingOf(app, version)})`;

/** What `manifestReads` read, in its order. */
export type ManifestRows = readonly [
  readonly Awaited<ReturnType<typeof manifestReads>[0]>[number][],
  readonly Awaited<ReturnType<typeof manifestReads>[1]>[number][],
];

/**
 * The sealed manifest of `app`'s `version` and its hash, from what
 * `manifestReads` read: its text checked against the hash and the host's
 * record of its store binding, its artifacts not read.
 * `version.not_sealed`, `version.outdated` or
 * `version.manifest_corrupt` as `loadRelease` says. Whether the release
 * is in force is decided by what runs or serves it (`requireInForceIn`),
 * not here: a view that lists what it holds ships none of it.
 */
const manifestFrom = async (
  key: { app: AppId; version: number },
  [rows, [binding]]: ManifestRows,
  pinned?: string
): Promise<{ manifest: AppVersionManifest; hash: string }> => {
  const { app, version } = key;
  const [row] = rows;
  if (row === undefined) {
    throw versionErrors.create("version.not_sealed");
  }
  const hash = await sha256Hex(row.manifest);
  if (
    hash !== row.hash ||
    (pinned !== undefined && pinned !== hash) ||
    (binding !== undefined && binding.manifestHash !== hash)
  ) {
    log.error("release.manifest_corrupt", { app, version });
    throw versionErrors.create("version.manifest_corrupt");
  }
  const manifest = manifestOf(row.manifest, key);
  // The host's own record of the binding and the manifest's must agree:
  // neither alone routes a call. Checked on every load, as the record is
  // read on every load.
  if (!bindingAgrees(manifest, binding)) {
    log.error("release.binding_mismatch", { app, version });
    throw versionErrors.create("version.manifest_corrupt");
  }
  return { manifest, hash };
};

/** What `manifestReads` reads of `app`'s `version` now, in one round trip. */
const manifestRowsOf = async (
  env: Env,
  app: AppId,
  version: number
): Promise<ManifestRows> => {
  const db = drizzle(env.DB);
  return await db.batch(manifestReads(db, app, version));
};

/**
 * The releases a load had to verify from storage, or wait on another's
 * verifying, rather than find verified in this isolate: each is the load's
 * own object, so it marks that load alone (`verifiedNow`).
 */
const verifiedCold = new WeakSet<Release>();

/**
 * Whether the load that answered `release` had to verify it (or wait on
 * its verifying) rather than find it verified: one that may have taken
 * seconds, which a call admitted before it checks its start again for
 * (apps/functions/call-admission.ts `rolesAdmitted`).
 */
export const verifiedNow = (release: Release): boolean =>
  verifiedCold.has(release);

/**
 * The sealed release of `app`'s `version`, verified, from what
 * `manifestReads` read of it: its manifest's text against its hash, then
 * every artifact's bytes against theirs, the contracts against the
 * manifest's contract hash and the registration read again as the host
 * reads it. `version.not_sealed` for a version never sealed;
 * `version.manifest_corrupt` or `version.artifact_corrupt` for one that
 * no longer matches what was sealed. With `pinned`, the manifest hash an
 * invocation was admitted under, a release whose hash is another is
 * refused too.
 */
export const releaseFrom = async (
  env: Env,
  key: { app: AppId; version: number },
  rows: ManifestRows,
  pinned?: string
): Promise<Release> => {
  // Out of force (an admin's revocation, or one of its package graphs
  // revoked as malware since), nothing of it loads.
  requireInForceIn(rows[0]);
  const { manifest, hash } = await manifestFrom(key, rows, pinned);
  const warm = readRecent(verified, hash);
  const kept =
    warm ??
    (await sharedRun(
      verifying,
      hash,
      releaseReadMs(env, manifest),
      async () => {
        const loaded = await verifiedRelease(
          await storedArtifacts(env, manifest),
          manifest,
          {
            pages: false,
          }
        );
        // A load that ran on past being taken for abandoned keeps what is
        // there already: the same release, as the hash is the same.
        if (!verified.has(hash)) {
          keepRecent(verified, verifiedMax, hash, loaded);
        }
        return loaded;
      }
    ));
  // Verifying it took this load long (`verifiedNow`): whether it is in
  // force is read again, the same way.
  if (warm === undefined) {
    requireInForceIn(
      await releaseRevocationRead(drizzle(env.DB), key.app, key.version)
    );
  }
  const release = {
    ...kept,
    manifestHash: hash,
    readPackages: storedPackages(env, manifest),
  };
  if (warm === undefined) {
    verifiedCold.add(release);
  }
  return release;
};

/** `releaseFrom`, of what `manifestReads` reads now. */
export const loadRelease = async (
  env: Env,
  app: AppId,
  version: number,
  pinned?: string
): Promise<Release> =>
  await releaseFrom(
    env,
    { app, version },
    await manifestRowsOf(env, app, version),
    pinned
  );

/**
 * The sealed release of `app`'s `version`, read back from storage and
 * verified as `loadRelease` verifies it (`verifiedRelease`), pages
 * included, but never from or into the isolate's cache of verified
 * releases, so a later load still reads storage: what sealing a version
 * again and making one current check (`activateVersion`).
 * `version.artifact_corrupt` for an artifact missing or changed.
 */
export const readBackRelease = async (
  env: Env,
  app: AppId,
  version: number,
  /** What `manifestReads` read of it, where read already. */
  read?: ManifestRows
): Promise<Release> => {
  const rows = read ?? (await manifestRowsOf(env, app, version));
  // As every load decides: out of force, nothing of it is read back, run
  // or migrated.
  requireInForceIn(rows[0]);
  const { manifest, hash } = await manifestFrom({ app, version }, rows);
  const release = await verifiedRelease(
    await storedArtifacts(env, manifest),
    manifest,
    {
      pages: true,
    }
  );
  // Its packages' files read back too, its pages' with its server
  // code's, each streamed through its hash, never held whole (a page's
  // may be most of what an isolate holds): not one is missing or changed.
  const digestOf = await storedDigests(env, manifest);
  for (const entry of manifest.artifacts) {
    if (
      packagePattern.test(entry.path) &&
      // oxlint-disable-next-line no-await-in-loop -- one file read at a time
      (await digestOf(entry.sha256, entry.bytes)) !== entry.sha256
    ) {
      throw corruptArtifact(entry);
    }
  }
  return {
    ...release,
    manifestHash: hash,
    readPackages: storedPackages(env, manifest),
  };
};

/**
 * `release`'s tests as its seal built them, read and checked against the
 * hash its manifest names: undefined for a release sealed without them,
 * `version.artifact_corrupt` for bytes missing or changed.
 */
export const sealedTests = async (
  env: Env,
  release: Pick<Release, "manifest">
): Promise<SealedTests | undefined> => {
  const { manifest } = release;
  const entry = manifest.artifacts.find(({ path }) => path === testsPath);
  if (entry === undefined) {
    return undefined;
  }
  const text = await artifactText(await storedArtifacts(env, manifest), entry);
  try {
    return sealedTestsSchema.parse(JSON.parse(text));
  } catch {
    throw corruptArtifact(entry);
  }
};

/**
 * The sealed pages of `app`'s `version`, not read yet
 * (apps/pages/frame/document.ts `PublishedPages`): the build they are
 * (`artifact`), as the release's manifest names them, how to read that build
 * (`read`), each kit file it loads (`kitFile`), and where the release keeps
 * each of its modules and package files (`generation`): the very bytes its
 * release sealed, read back and checked against the manifest's hash of them,
 * the build against its name too, never built; `version.artifact_corrupt`
 * when their bytes are missing or changed. Undefined when the release seals
 * no pages; `version.outdated` for a release sealed in another format
 * (`manifestOf`), and the refusals of a release that can't load or is out of
 * force (`requireInForceIn`), read now. A page's open reads this, and its
 * frame's document reads the build (`publishedFrameResponse`).
 */
export const sealedPages = async (
  env: Env,
  app: AppId,
  version: number
): Promise<PublishedPages | undefined> => {
  const rows = await manifestRowsOf(env, app, version);
  // Out of force, none of its pages is opened.
  requireInForceIn(rows[0]);
  const { manifest } = await manifestFrom({ app, version }, rows);
  const entry = manifest.artifacts.find(({ path }) =>
    sealedPagesPattern.test(path)
  );
  const artifact = sealedPagesPattern.exec(entry?.path ?? "")?.groups?.artifact;
  if (entry === undefined || artifact === undefined) {
    return undefined;
  }
  // One read of the artifacts' generations, for the pages, each kit file,
  // module and package file a frame names.
  const generations = lazyPromise(
    async () => await artifactGenerations(env, manifest)
  );
  const stored = lazyPromise(async () => artifactsAt(env, await generations()));
  const read = async (): Promise<SealedPages> => {
    const text = await artifactText(await stored(), entry);
    try {
      const { preload, ...code } = sealedPagesSchema.parse(JSON.parse(text));
      // Sealed releases hold production's builds alone: a preview's
      // artifact never passes for one.
      if ((await pageArtifact("production", code)) !== artifact) {
        throw new Error("The page doesn't match its build");
      }
      return { ...code, preload };
    } catch (error) {
      log.error("release.page_corrupt", {
        app,
        version,
        ...errorFields(error),
      });
      throw versionErrors.create("version.artifact_corrupt", {
        path: entry.path,
      });
    }
  };
  const kitFile = async (file: string): Promise<ArrayBuffer | Uint8Array> => {
    const path = kitArtifactPath(file);
    const named = manifest.artifacts.find((each) => each.path === path);
    if (named?.sha256 !== file) {
      log.error("release.artifact_corrupt", {
        path,
        sha256: named?.sha256,
      });
      throw versionErrors.create("version.artifact_corrupt", { path });
    }
    return await artifactBytes(await stored(), named);
  };
  const generation = async (sha256: string): Promise<string> => {
    const named = manifest.artifacts.find(
      (each) =>
        each.sha256 === sha256 &&
        (each.path.startsWith(sealedChunksDir) ||
          packagePattern.exec(each.path)?.groups?.kind === "page-packages")
    );
    const known = named === undefined ? undefined : await generations();
    const kept = known?.get(sha256);
    if (named === undefined || kept === undefined) {
      log.error("release.artifact_corrupt", { path: named?.path, sha256 });
      throw versionErrors.create("version.artifact_corrupt", {
        path: named?.path ?? `page-chunks/${sha256}`,
      });
    }
    return kept;
  };
  return { artifact, pages: manifest.pages, read, kitFile, generation };
};

/** A draft release as its sealed entry keeps it (apps/drafts/seals.ts). */
export interface StoredDraft {
  /** Its manifest's canonical text. */
  readonly manifest: string;
  /** The SHA-256 of that text, as it was sealed. */
  readonly manifestHash: string;
}

/**
 * A draft release (`sealDraftRelease`), verified with `loadRelease`'s own
 * checks: the manifest's text against its hash, canonical, of the known
 * shape and naming `key`, binding no store; then every artifact `read`
 * gives back against its hash and size, and the contracts against the
 * manifest. `version.manifest_corrupt` or `version.artifact_corrupt` for
 * one that no longer matches what was sealed. Every read of a sealed
 * draft's entry loads it so (apps/drafts/seals.ts), its MAC held or not.
 */
export const loadDraftRelease = async (
  key: { app: AppId; version: number },
  stored: StoredDraft,
  read: ArtifactReader,
  /** Reads its packages' files: from where the builder's are kept (server-packages.ts `packageFilesReader`). */
  readPackages: PackageReader
): Promise<Release> => {
  const hash = await sha256Hex(stored.manifest);
  if (hash !== stored.manifestHash) {
    log.error("release.draft_manifest_corrupt", key);
    throw versionErrors.create("version.manifest_corrupt");
  }
  const manifest = manifestOf(stored.manifest, key);
  // A draft is never bound to a store: its preview's store is the host's
  // to hand each invocation, and no other.
  if (manifest.dataStoreBindings.length > 0) {
    log.error("release.draft_binds_store", key);
    throw versionErrors.create("version.manifest_corrupt");
  }
  // Every load reads every artifact back and checks it: no cache between
  // loads, so what a keeper loads again is always what it keeps now.
  return {
    ...(await verifiedRelease(read, manifest, { pages: false })),
    manifestHash: hash,
    readPackages,
  };
};

/**
 * What `manifestReads` reads of `app`'s `version` now (`manifestRowsOf`),
 * or undefined for a version never sealed: whether it is sealed and what
 * its sealed manifest is checked from, in one read.
 */
export const sealedRowsOf = async (
  env: Env,
  app: AppId,
  version: number
): Promise<ManifestRows | undefined> => {
  const rows = await manifestRowsOf(env, app, version);
  return rows[0].length === 0 ? undefined : rows;
};

/**
 * The App manifest of `version` of `app`, as the host reads it: its
 * sealed release's when it has one, otherwise its code built and
 * inspected in the sandbox as a seal's first inspection does (symbolic
 * references, nothing stored). Throws as a seal would for code that
 * doesn't build or inspect.
 */
export const versionManifest = async (
  env: Env,
  app: AppId,
  version: number,
  files: Readonly<Record<string, string>>
): Promise<AppManifest> => {
  const rows = await sealedRowsOf(env, app, version);
  if (rows !== undefined) {
    const release = await releaseFrom(env, { app, version }, rows);
    return release.app;
  }
  return await filesManifest(env, files, app);
};

/**
 * A sealed release's App manifest alone, from what `manifestReads` read
 * of it (`rows`): its release manifest checked against its hash, and its
 * contracts artifact read and checked against the release's hash of it,
 * its other artifacts not read. Refused as `loadRelease` refuses the same
 * faults, in force or not: for reads that only list, which ship none of
 * its code.
 */
const sealedAppManifest = async (
  env: Env,
  key: { app: AppId; version: number },
  rows: ManifestRows
): Promise<AppManifest> => {
  const { app, version } = key;
  const { manifest } = await manifestFrom(key, rows);
  const entry = manifest.artifacts.find(
    ({ path }) => path === generatedPaths.contracts
  );
  const text =
    entry === undefined
      ? undefined
      : await artifactText(await storedArtifacts(env, manifest), entry);
  if (text === undefined || (await sha256Hex(text)) !== manifest.contractHash) {
    throw versionErrors.create("version.artifact_corrupt", {
      path: generatedPaths.contracts,
    });
  }
  try {
    const contracts = contractsSchema.parse(JSON.parse(text));
    return readAppManifest(JSON.stringify(contracts.manifest));
  } catch (error) {
    // A release sealed by an SDK whose manifest this one no longer reads
    // (a hard cut) as much as one damaged: a listing skips it, logged.
    log.warn("release.contracts_unreadable", {
      appId: app,
      version,
      ...errorFields(error),
    });
    throw versionErrors.create("version.artifact_corrupt", {
      path: generatedPaths.contracts,
    });
  }
};

/**
 * `version`'s manifest as core already holds it, never working it out:
 * its sealed release's, or the one kept for its code (`cachedFilesManifest`);
 * undefined when core has neither yet.
 */
export const heldManifest = async (
  env: Env,
  app: AppId,
  version: number,
  files: Readonly<Record<string, string>>
): Promise<AppManifest | undefined> => {
  const rows = await sealedRowsOf(env, app, version);
  if (rows !== undefined) {
    return await sealedAppManifest(env, { app, version }, rows);
  }
  return await cachedFilesManifest(env, files, app);
};

/**
 * What running `version`'s migrations on their fixtures found as it was
 * sealed (`AppVersionManifest.migrationEvidence`); undefined while it isn't
 * sealed. Read from its manifest alone, checked against its hash: its
 * artifacts aren't loaded, so asking leaves no verified release cached
 * for its first run to take (`loadRelease` checks every byte then).
 */
export const sealedEvidence = async (
  env: Env,
  app: AppId,
  version: number
): Promise<AppVersionManifest["migrationEvidence"] | undefined> => {
  const rows = await sealedRowsOf(env, app, version);
  if (rows === undefined) {
    return undefined;
  }
  const { manifest } = await manifestFrom({ app, version }, rows);
  return manifest.migrationEvidence;
};

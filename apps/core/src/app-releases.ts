import {
  compilerVersion,
  graphsOfModules,
  isPageFile,
  kitFiles,
  serverSdkModules,
} from "@grasp-os/compiler";
import {
  definitionSources,
  isFunctionPath,
  serverFunctionsIn,
  undeclaredFunctions,
} from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import {
  contractFingerprints,
  contractsFormatVersion,
  generatedPaths,
  generateModules,
  ownFiles,
  readSealedWorkflows,
  manifestVersion,
  readAppManifest,
  schemaHash,
  symbolicModules,
} from "@grasp-os/runtime/host";
import type {
  AppManifest,
  ServerFunctions,
  WorkflowBindingExtras,
} from "@grasp-os/runtime/host";
import {
  checkEvidencePath,
  releaseFormatVersion,
  releaseManifestSchema,
  versionErrors,
} from "@grasp-os/shared/app-releases";
import type {
  DataStoreBinding,
  ReleaseArtifact,
  ReleaseManifest,
} from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { sha256Hex, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalText, deepFreeze } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { dataErrors } from "@grasp-os/shared/stores";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import {
  builtCode,
  checkedCode,
  cachedFilesManifest,
  filesManifest,
  inspected,
  readManifest,
} from "./app-inspection.ts";
import {
  appFor,
  findVersion,
  readStored,
  storedDefinition,
  versionFiles,
  versionTree,
} from "./apps.ts";
import { auditedBatch, outboxed } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { sealedWorkflowBindings } from "./bound-workflows.ts";
import { checkEvidenceText, evidenceMatches } from "./check-evidence.ts";
import { appStoreFor, openStore } from "./data-stores.ts";
import {
  businessStoreVersions,
  sdkReleaseManifests,
  sdkResourceBindings,
} from "./db/core/schema.ts";
import { isUniqueViolation, notNullFailed } from "./db/d1.ts";
import { pageModulesOf, withReferencesText } from "./draft-references.ts";
import { hostModules } from "./host-modules.ts";
import {
  evidenceFits,
  migrationEvidence,
  requireMigrationsTarget,
} from "./migration-run.ts";
import {
  bundlesRevoked,
  graphsInForceRead,
  revokedAmong,
} from "./packages/approvals.ts";
import type { SealedCode } from "./page-frame.ts";
import { buildAppCode, pageArtifact, versionPages } from "./pages.ts";
import type { BuildProfile, BuiltPage } from "./pages.ts";
import {
  artifactKey,
  generationsOf,
  newSeal,
  releaseSealQuietly,
  sealReferencedSql,
  storeArtifacts,
} from "./sealed-artifacts.ts";
import { liveStoreSql } from "./store-deletion.ts";

// Sealing an App's release (spec 8, 16): turning one version of an App of
// spec 8's layout into an immutable manifest and the content-addressed
// artifacts it names, which every invocation then runs from. Threat
// model, and how each is closed:
//
// - App code runs while it is inspected: only in Loader isolates with no
//   network, no env and a bound on their time, never in core: the
//   runtime's CPU limit on Cloudflare, a process of their own killed at
//   the deadline on-prem (`callSandboxed`). What they answer is hostile
//   text, read by declaring the App again through the SDK's constructors
//   (`readAppManifest`), which refuses anything no declaration makes.
// - The registration depends on references that don't exist yet: the
//   inspection lends symbolic ones, which resolve only against the
//   registration; the host then generates the real modules from what it
//   read and builds and type-checks the code again with them, which is
//   what is sealed. It isn't inspected again: the host decides everything
//   a call may do from the registration read here (function-host.ts), never
//   from what the code would register, so code that registered otherwise
//   with the real modules gains nothing. Nothing symbolic is sealed.
// - A release is changed after it was sealed: its manifest is canonical
//   text stored once with its SHA-256 (a second seal of the version with
//   another manifest is refused), and every artifact is stored under the
//   SHA-256 of its bytes, the SDK modules it was inspected with among
//   them, so it runs the SDK it was sealed with whatever SDK the host
//   serves later. Loading reads it all back and checks every hash,
//   the manifest's, each artifact's and the contracts' (`loadRelease`),
//   and the evidence of the seal's checks against the identities and
//   artifacts it names (check-evidence.ts).
//   A new version is a new manifest; a sealed one never changes.
// - Bytes a release names are deleted: its seal references every artifact
//   it names before uploading them, its manifest's row is written only
//   while every reference stands, and an artifact is collected only once
//   nothing references it (sealed-artifacts.ts).
// - A release reaches a store it shouldn't: no App code, request or
//   manifest field names a store. The seal binds its App's own store, the
//   one `app_default_stores` keys by the App (data-stores.ts,
//   `appStoreFor`), and records the binding apart from the manifest
//   (`sdk_resource_bindings`), only while that table still names the
//   store for the App and it is live; loading requires both to agree. A
//   store ID enters that table only as it is minted, so a store serves
//   one App for good.
// - A release vouches for itself: its trust is always `unreviewed` in the
//   manifest; revocation is the host's record (`sdk_release_manifests`).
//
// - Someone seals an App they don't build: `sealRelease` checks itself
//   that `by` builds the App before anything else, its store's creation
//   included.
// - A load that dies mid-read without settling (an object reset; not a
//   cancelled request, which `sharedRun` keeps it past) holds every later
//   load of that release in the isolate, or a load that
//   failed or ran on past its time is served as verified: loads of one
//   release share one only for as long as a load may take (`sharedRun`),
//   and only a load that verified every byte keeps its release
//   (`verified`); a failure keeps nothing (`loadRelease`).

const encoder = new TextEncoder();

/** One artifact, as the manifest names it, and the bytes hashed. */
interface Artifact {
  readonly entry: ReleaseArtifact;
  readonly bytes: Uint8Array;
}

/** `text` as the artifact at `path`: its UTF-8 bytes, as stored. */
const artifactOf = async (path: string, text: string): Promise<Artifact> => {
  const bytes = encoder.encode(text);
  return {
    entry: {
      path,
      sha256: await sha256HexOfBytes(bytes),
      bytes: bytes.byteLength,
    },
    bytes,
  };
};

/** What the host that seals a release gives it. */
interface SealRequest {
  readonly app: AppId;
  readonly version: number;
  /** Who seals it: one of the App's builders. */
  readonly by: Acting;
}

/** A release as the host runs it: verified, every hash checked. */
export interface Release {
  readonly manifest: ReleaseManifest;
  readonly manifestHash: string;
  /** The App's registration, read as the host reads it. */
  readonly app: AppManifest;
  /** Each function's contract fingerprint, by path. */
  readonly fingerprints: Readonly<Record<string, string>>;
  /** The App's code, as modules by flat name. */
  readonly modules: Readonly<Record<string, string>>;
  /**
   * The SDK's modules it was inspected with, by flat name, sealed with it
   * (`sdk/` artifacts): what it runs with, whatever SDK the host has now.
   */
  readonly sdk: Readonly<Record<string, string>>;
  /** The store it reads and writes, if it declares tables. */
  readonly store: DataStoreBinding | null;
  /**
   * What its seal resolved of each workflow it declares (bound-workflows.ts),
   * as its contracts seal it: what its references were generated with,
   * whatever the App's bindings say now.
   */
  readonly workflows: readonly WorkflowBindingExtras[];
}

/** `contracts.json` as the host reads it back. */
// It names no release: the release's manifest names it by its hash.
const contractsSchema = z.strictObject({
  formatVersion: z.literal(contractsFormatVersion),
  manifest: z.unknown(),
  fingerprints: z.record(z.string(), z.string()),
  workflows: z.record(z.string(), z.unknown()),
});

/** What `contracts` (a release's `contracts.json`) seal of its workflows. */
const sealedWorkflowsOf = (contracts: string): WorkflowBindingExtras[] =>
  readSealedWorkflows(contractsSchema.parse(JSON.parse(contracts)).workflows);

/**
 * Releases loaded and verified, by manifest hash: their content never
 * changes. Only a load that verified every byte against that hash puts
 * one here, so a failed load leaves nothing, and two loads of one hash
 * can only put the same release.
 */
const verified = new Map<string, Omit<Release, "manifestHash">>();

/** How many verified releases one isolate keeps. */
const verifiedMax = 32;

/**
 * Reads an artifact's bytes by their SHA-256, given how many bytes the
 * manifest says it has: undefined for none. A reader may answer undefined
 * for one of another size without reading it.
 */
export type ArtifactReader = (
  sha256: string,
  bytes: number
) => Promise<ArrayBuffer | Uint8Array | undefined>;

/**
 * `manifest`'s artifacts, as stored: in R2, under each artifact's live
 * generation. One whose size isn't the manifest's is never read, so an
 * object grown in R2 costs no memory before it is refused.
 */
const storedArtifacts = async (
  env: Env,
  manifest: ReleaseManifest
): Promise<ArtifactReader> => {
  const generations = await generationsOf(
    env,
    manifest.artifacts.map(({ sha256 }) => sha256)
  );
  return async (sha256, bytes) => {
    const generation = generations.get(sha256);
    const object =
      generation === undefined
        ? null
        : await env.FILES.get(artifactKey(sha256, generation));
    if (object !== null && object.size !== bytes) {
      await object.body.cancel();
    }
    return object?.size === bytes ? await object.arrayBuffer() : undefined;
  };
};

/**
 * The loads running now in this isolate, by manifest hash: loads of a
 * release asked for while one runs share it. A load runs on past the
 * request that started it, so a cancelled request leaves it to finish for
 * the next; one that dies without settling (an object reset) is waited
 * for only as long as a load may take (`sharedRun`, `releaseReadMs`),
 * never until the release is evicted.
 */
const verifying = new Map<string, SharedRun<Omit<Release, "manifestHash">>>();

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
const releaseReadMs = (env: Env, manifest: ReleaseManifest): number => {
  const bound =
    releaseReadBaseMs + manifest.artifacts.length * releaseArtifactReadMs;
  const set = Number(env.RELEASE_READ_MS);
  return Number.isInteger(set) && set > 0 && set < bound ? set : bound;
};

/** The bytes of the artifact `entry` names, checked against its hash and size. */
const artifactBytes = async (
  read: ArtifactReader,
  entry: ReleaseArtifact
): Promise<ArrayBuffer | Uint8Array> => {
  const bytes = await read(entry.sha256, entry.bytes);
  if (
    bytes === undefined ||
    bytes.byteLength !== entry.bytes ||
    (await sha256HexOfBytes(bytes)) !== entry.sha256
  ) {
    log.error("release.artifact_corrupt", {
      path: entry.path,
      sha256: entry.sha256,
    });
    throw versionErrors.create("version.artifact_corrupt", {
      path: entry.path,
    });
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
 * Where a release's sealed pages are among its artifacts: one build of
 * them all, named by its artifact (`pageArtifact`, what an admin
 * approves and its frame is staged under). The manifest names it so, in
 * the text its hash covers, so whoever reads the manifest, as every open
 * does, knows which build the pages are without reading them.
 */
const sealedPagesPath = (artifact: string): string => `pages/${artifact}.json`;

const sealedPagesPattern = /^pages\/(?<artifact>[0-9a-f]{64})\.json$/u;

/**
 * Where a release keeps each kit file its pages load, by its name, the
 * SHA-256 of its bytes: an artifact like any other, so the same file
 * sealed by every App and version is stored once, and kept while any
 * release names it (sealed-artifacts.ts). Their pages' frame loads it
 * from where core archives it, put back from here when it is gone
 * (page-frame.ts `stageSealedFrame`).
 */
const kitArtifactPath = (file: string): string => `kit/${file}.js`;

/**
 * Where releases sealed before their pages were named by their build kept
 * them, the kit's code in them: a format this release doesn't read,
 * refused as such (`version.format_unsupported`), to publish again.
 */
const olderPagesPath = "pages.json";

/** Whether `path` is of a release's sealed pages: their build, or its kit files. */
const isPagesPath = (path: string): boolean =>
  sealedPagesPattern.test(path) || path.startsWith("kit/");

const kitFileSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * Sealed pages, as their artifact holds them: core's own build of them,
 * the App's alone; the kit's files they load are artifacts of their own
 * (`kitArtifactPath`).
 */
const sealedPagesSchema = z.strictObject({
  entry: z.string(),
  runtime: z.string(),
  modules: z.record(z.string(), z.string()),
  addresses: z.record(z.string(), z.string()),
  kit: z.record(z.string(), kitFileSchema),
  lazyKit: z.array(kitFileSchema),
  css: z.string(),
});

/** Where a release's sealed SDK modules are among its artifacts. */
const sdkArtifactDir = "sdk/";

/** A manifest's whole release, every artifact read back and checked. */
const verifiedRelease = async (
  read: ArtifactReader,
  manifest: ReleaseManifest,
  /**
   * Whether the sealed pages are read too. A load to run the App's code
   * leaves them: they are read, and checked against their hashes, when a
   * page opens (`sealedPages`), and by a read-back (`readBackRelease`).
   */
  { pages }: { pages: boolean }
): Promise<Omit<Release, "manifestHash">> => {
  const texts = new Map<string, string>();
  for (const entry of manifest.artifacts) {
    if (!pages && isPagesPath(entry.path)) {
      continue;
    }
    // One after the other: a release has a few dozen, and a failure stops
    // the rest.
    // oxlint-disable-next-line no-await-in-loop -- see above
    texts.set(entry.path, await artifactText(read, entry));
  }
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
    sdk,
    store,
    workflows,
  });
};

/**
 * The manifest in `text`, the release of `key`'s: canonical, of the known
 * shape, and naming that release; `version.format_unsupported` for one
 * sealed in another release format, `version.manifest_corrupt` otherwise.
 */
const manifestOf = (
  text: string,
  key: { app: AppId; version: number }
): ReleaseManifest => {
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
    throw versionErrors.create("version.format_unsupported");
  }
  let manifest: ReleaseManifest;
  try {
    manifest = releaseManifestSchema.parse(parsed);
  } catch {
    throw versionErrors.create("version.manifest_corrupt");
  }
  // An App's release, binding one store at most (the one the host chose).
  if (
    manifest.resourceId !== key.app ||
    manifest.resourceVersion !== key.version ||
    manifest.target !== "app" ||
    manifest.dataStoreBindings.length > 1 ||
    canonicalText(manifest) !== text
  ) {
    throw versionErrors.create("version.manifest_corrupt");
  }
  return manifest;
};

/** Whether the host's record of the store binding is the manifest's. */
const bindingAgrees = (
  manifest: ReleaseManifest,
  binding: { targetId: string; schemaHash: string } | undefined
): boolean => {
  const [store] = manifest.dataStoreBindings;
  if (store === undefined || binding === undefined) {
    return store === undefined && binding === undefined;
  }
  return (
    binding.targetId === store.storeId &&
    binding.schemaHash === store.schemaHash
  );
};

/** The host's record of the store `app`'s `version` binds, as a condition. */
const storeBindingOf = (app: string, version: number | SQL): SQL =>
  sql.join(
    [
      eq(sdkResourceBindings.kind, "store"),
      eq(sdkResourceBindings.resourceId, app),
      eq(sdkResourceBindings.resourceVersion, version),
      eq(sdkResourceBindings.alias, "default"),
    ],
    sql` AND `
  );

/**
 * Whether release `version` of `app` is revoked, as a statement to batch
 * with others (`requireNotRevokedIn` decides on it).
 */
export const revokedRead = (
  db: DrizzleD1Database,
  app: string,
  version: number
) =>
  db
    .select({ revokedAt: sdkReleaseManifests.revokedAt })
    .from(sdkReleaseManifests)
    .where(
      and(
        eq(sdkReleaseManifests.appId, app),
        eq(sdkReleaseManifests.version, version)
      )
    )
    .limit(1);

/**
 * Refuses, on what `revokedRead` read, with `version.not_sealed` for a
 * version never sealed and `version.revoked` once it is revoked.
 */
export const requireNotRevokedIn = ([row]: readonly Awaited<
  ReturnType<typeof revokedRead>
>[number][]): void => {
  if (row === undefined) {
    throw versionErrors.create("version.not_sealed");
  }
  if (row.revokedAt !== null) {
    throw versionErrors.create("version.revoked");
  }
};

/**
 * The sealed manifest of `app`'s `version`, the host's record of its
 * store binding and which of its package graphs are in force, as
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
        manifest: sdkReleaseManifests.manifest,
        hash: sdkReleaseManifests.manifestHash,
        revokedAt: sdkReleaseManifests.revokedAt,
      })
      .from(sdkReleaseManifests)
      .where(
        and(
          eq(sdkReleaseManifests.appId, app),
          eq(sdkReleaseManifests.version, version)
        )
      )
      .limit(1),
    db
      .select({
        targetId: sdkResourceBindings.targetId,
        schemaHash: sdkResourceBindings.schemaHash,
        manifestHash: sdkResourceBindings.manifestHash,
      })
      .from(sdkResourceBindings)
      .where(storeBindingOf(app, version))
      .limit(1),
    // The package graphs it records (`package_graphs`, its server's and
    // its pages'), those still in force: one a build bundles that isn't
    // among them was revoked, or never recorded as approved.
    graphsInForceRead(
      db,
      sql`(SELECT graph.value FROM ${sdkReleaseManifests}, json_each(${sdkReleaseManifests.packageGraphs}) AS graph WHERE ${sdkReleaseManifests.appId} = ${app} AND ${sdkReleaseManifests.version} = ${version})`
    ),
  ] as const;

/**
 * The ID of the store the host bound `app`'s `version` to, as SQL: for a
 * batch that reads the store with the manifest that binds it.
 */
export const boundStoreSql = (app: string, version: number | SQL): SQL =>
  sql`(SELECT ${sdkResourceBindings.targetId} FROM ${sdkResourceBindings} WHERE ${storeBindingOf(app, version)})`;

/** What `manifestReads` read, in its order. */
export type ManifestRows = readonly [
  readonly Awaited<ReturnType<typeof manifestReads>[0]>[number][],
  readonly Awaited<ReturnType<typeof manifestReads>[1]>[number][],
  readonly Awaited<ReturnType<typeof manifestReads>[2]>[number][],
];

/**
 * The sealed manifest of `app`'s `version` and its hash, from what
 * `manifestReads` read: its text checked against the hash and the host's
 * record of its store binding, its artifacts not read.
 * `version.not_sealed`, `version.revoked`, `version.format_unsupported`
 * or `version.manifest_corrupt` as `loadRelease` says.
 */
const manifestFrom = async (
  key: { app: AppId; version: number },
  [[row], [binding]]: ManifestRows,
  pinned?: string
): Promise<{ manifest: ReleaseManifest; hash: string }> => {
  const { app, version } = key;
  if (row === undefined) {
    throw versionErrors.create("version.not_sealed");
  }
  // Revoked: it runs no more, whatever else holds (its bytes stay).
  if (row.revokedAt !== null) {
    throw versionErrors.create("version.revoked");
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

/** `manifestFrom`, of what `manifestReads` reads now. */
const checkedManifest = async (
  env: Env,
  app: AppId,
  version: number,
  pinned?: string
): Promise<{ manifest: ReleaseManifest; hash: string }> =>
  await manifestFrom(
    { app, version },
    await manifestRowsOf(env, app, version),
    pinned
  );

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
 * (call-admission.ts `rolesAtStart`).
 */
export const verifiedNow = (release: Release): boolean =>
  verifiedCold.has(release);

/**
 * The approved package graphs `release`'s server code bundles
 * (@grasp-os/compiler's `graphsOfModules`): what it loads only while they
 * are in force.
 */
export const releaseGraphs = (release: Pick<Release, "modules">): string[] =>
  graphsOfModules(Object.keys(release.modules));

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
  const { manifest, hash } = await manifestFrom(key, rows, pinned);
  const warm = verified.get(hash);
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
          verified.set(hash, loaded);
          if (verified.size > verifiedMax) {
            const [oldest] = verified.keys();
            if (oldest !== undefined) {
              verified.delete(oldest);
            }
          }
        }
        return loaded;
      }
    ));
  // A release whose approved packages were revoked as malware since
  // loads none of them: every call of it is refused until a version
  // without them is published. Decided on what was read with its
  // manifest, unless verifying it took this load long (`verifiedNow`):
  // read again then, as the call's first gate is (call-admission.ts).
  const graphs = releaseGraphs(kept);
  if (
    warm === undefined
      ? await bundlesRevoked(env, graphs)
      : revokedAmong(graphs, rows[2])
  ) {
    throw dependencyErrors.create("dependency.revoked");
  }
  const release = { ...kept, manifestHash: hash };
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
  version: number
): Promise<Release> => {
  const { manifest, hash } = await checkedManifest(env, app, version);
  const release = await verifiedRelease(
    await storedArtifacts(env, manifest),
    manifest,
    {
      pages: true,
    }
  );
  return { ...release, manifestHash: hash };
};

/**
 * The sealed pages of `app`'s `version`, not read yet: the build they
 * are (`artifact`), as the release's manifest names them, how to read
 * that build (`read`) and each kit file it loads (`kitFile`): the very
 * bytes its release sealed, read back and checked against the manifest's
 * hash of them, the build against its name too, never built;
 * `version.artifact_corrupt` when their bytes are missing or changed.
 * Undefined when the release seals no pages; `version.format_unsupported`
 * for pages sealed in the older format (`olderPagesPath`), and the
 * refusals of a release that can't load (`checkedManifest`), read now. A
 * page's open reads this every time, and the pages only when their frame
 * isn't staged (page-frame.ts `stageSealedFrame`).
 */
export const sealedPages = async (
  env: Env,
  app: AppId,
  version: number
): Promise<
  | {
      artifact: string;
      read: () => Promise<SealedCode>;
      kitFile: (file: string) => Promise<ArrayBuffer | Uint8Array>;
    }
  | undefined
> => {
  const { manifest } = await checkedManifest(env, app, version);
  if (manifest.artifacts.some(({ path }) => path === olderPagesPath)) {
    throw versionErrors.create("version.format_unsupported");
  }
  const entry = manifest.artifacts.find(({ path }) =>
    sealedPagesPattern.test(path)
  );
  const artifact = sealedPagesPattern.exec(entry?.path ?? "")?.groups?.artifact;
  if (entry === undefined || artifact === undefined) {
    return undefined;
  }
  let reader: Promise<ArtifactReader> | undefined;
  const stored = async (): Promise<ArtifactReader> => {
    reader ??= storedArtifacts(env, manifest);
    return await reader;
  };
  const read = async (): Promise<SealedCode> => {
    const text = await artifactText(await stored(), entry);
    try {
      const code = sealedPagesSchema.parse(JSON.parse(text));
      // Sealed releases hold production's builds alone: a preview's
      // artifact never passes for one.
      if ((await pageArtifact("production", code)) !== artifact) {
        throw new Error("The page doesn't match its build");
      }
      return code;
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
  return { artifact, read, kitFile };
};

/** A draft release as its sealed entry keeps it (draft-seals.ts). */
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
 * draft's entry loads it so (draft-seals.ts), its MAC held or not.
 */
export const loadDraftRelease = async (
  key: { app: AppId; version: number },
  stored: StoredDraft,
  read: ArtifactReader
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
  };
};

/** The empty dependency lock: server code imports no packages. */
const emptyLock = "{}";

/** The App needs a store: its schema has tables. */
const needsStore = (app: AppManifest): boolean =>
  Object.keys(app.schema.tables).length > 0;

/** The SHA-256 of the canonical text of the App's functions. */
const functionManifestHash = async (app: AppManifest): Promise<string> =>
  await sha256Hex(canonicalText(app.functions));

/** Whether `version` of `app` has a sealed release. */
export const isSealed = async (
  env: Env,
  app: AppId,
  version: number
): Promise<boolean> =>
  (await drizzle(env.DB)
    .select({ version: sdkReleaseManifests.version })
    .from(sdkReleaseManifests)
    .where(
      and(
        eq(sdkReleaseManifests.appId, app),
        eq(sdkReleaseManifests.version, version)
      )
    )
    .get()) !== undefined;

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
  if (await isSealed(env, app, version)) {
    const release = await loadRelease(env, app, version);
    return release.app;
  }
  return await filesManifest(env, files, app);
};

/**
 * A sealed release's App manifest alone: its release manifest checked
 * against its hash, and its contracts artifact read and checked against
 * the release's hash of it, its other artifacts not read. Refused as
 * `loadRelease` refuses the same faults; for reads that only list.
 */
const sealedAppManifest = async (
  env: Env,
  app: AppId,
  version: number
): Promise<AppManifest> => {
  const { manifest } = await checkedManifest(env, app, version);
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
  if (await isSealed(env, app, version)) {
    return await sealedAppManifest(env, app, version);
  }
  return await cachedFilesManifest(env, files);
};

/**
 * What running `version`'s migrations on their fixtures found as it was
 * sealed (`ReleaseManifest.migrationEvidence`); undefined while it isn't
 * sealed. Read from its manifest alone, checked against its hash: its
 * artifacts aren't loaded, so asking leaves no verified release cached
 * for its first run to take (`loadRelease` checks every byte then).
 */
export const sealedEvidence = async (
  env: Env,
  app: AppId,
  version: number
): Promise<ReleaseManifest["migrationEvidence"] | undefined> => {
  const sealed = await drizzle(env.DB)
    .select({ version: sdkReleaseManifests.version })
    .from(sdkReleaseManifests)
    .where(
      and(
        eq(sdkReleaseManifests.appId, app),
        eq(sdkReleaseManifests.version, version)
      )
    )
    .get();
  if (sealed === undefined) {
    return undefined;
  }
  const { manifest } = await checkedManifest(env, app, version);
  return manifest.migrationEvidence;
};

/**
 * The store release `request` binds, its App's own (`appStoreFor`, created
 * now if the App has none that lives), with the App's schema (`schema`,
 * its hash); or null for an App without tables. Sealing
 * changes nothing in the store: its schema is applied as the version is
 * published (app-schema.ts).
 */
const boundStore = async (
  env: Env,
  request: SealRequest,
  manifest: AppManifest,
  schema: string
): Promise<DataStoreBinding | null> => {
  if (!needsStore(manifest)) {
    return null;
  }
  const opened = await openStore(
    env,
    await appStoreFor(env, request.by, request.app)
  );
  return {
    alias: "default",
    storeId: opened.id,
    schemaVersion: manifestVersion,
    schemaHash: schema,
    functionManifestHash: await functionManifestHash(manifest),
  };
};

/**
 * A release sealed already: read back, every byte checked
 * (`readBackRelease`). Its store's definition was recorded with its seal,
 * in the same write.
 */
const resealed = async (
  env: Env,
  { app, version }: { app: AppId; version: number }
): Promise<Release> => await readBackRelease(env, app, version);

/** What sealing makes of an App's files, before the host binds or stores any of it. */
interface InspectedRelease {
  /** The registration, as the inspection read it. */
  readonly manifest: AppManifest;
  /** The modules generated from it, with the release's identity. */
  readonly generated: Readonly<Record<string, string>>;
  /** The App's code, built with the generated modules. */
  readonly final: Readonly<Record<string, string>>;
  /** The SDK it was inspected with, sealed with it. */
  readonly sdk: {
    readonly version: string;
    readonly modules: Record<string, string>;
  };
  readonly schema: string;
  readonly evidence: ReleaseManifest["migrationEvidence"];
  /** What the inspection answered, recorded in the check's evidence. */
  readonly inspection: string;
}

/**
 * Refuses a release where what its code registers and what its syntax
 * declares (`functions`) disagree (`undeclaredFunctions`): its pages and
 * code could never reach those functions as the release has them
 * (`version.function_undeclared`, naming each).
 */
const requireDeclaredFunctions = (
  manifest: AppManifest,
  functions: ServerFunctions
): void => {
  const undeclared = undeclaredFunctions(manifest, functions);
  if (undeclared.length > 0) {
    throw versionErrors.create("version.function_undeclared", {
      functions: undeclared.slice(0, 50),
    });
  }
};

/**
 * `files`, a version's or a draft's, as a seal reads them: their config
 * and schema generated again from `definition`, and nothing of their
 * `server/_generated/`, which the seal generates once, from them
 * (`inspectForSeal`). A release never takes the copy: one written by an
 * earlier generator, or changed in storage, seals as if it were current.
 * The version's tree stays as it was committed.
 */
const sealedSource = (
  files: Readonly<Record<string, string>>,
  definition: AppDefinition
): Record<string, string> => ({
  ...ownFiles(files),
  ...definitionSources(definition),
});

/**
 * `files`, an App's code for release `key`, built and inspected as a seal
 * does (see the header): inspected with symbolic references, then built
 * and type-checked with the modules generated from what it read and the
 * workflow versions it binds, `definition` its definition; then each
 * explicit migration run on its fixtures.
 */
const inspectForSeal = async (
  env: Env,
  key: { app: AppId; version: number },
  files: Readonly<Record<string, string>>,
  definition: AppDefinition,
  /** `preview` for the App's draft. */
  profile: BuildProfile
): Promise<InspectedRelease> => {
  // The SDK read once: the modules the inspection runs with are the
  // modules sealed with the release, and what it runs with.
  const sdk = await serverSdkModules(env.ASSETS);

  // Symbolic references, resolved against the registration they come
  // with.
  const symbolic = await builtCode(
    env,
    {
      ...files,
      ...symbolicModules(),
      ...hostModules,
    },
    key.app,
    { profile }
  );
  const inspection = await inspected(env, symbolic, sdk.modules);
  const manifest = readManifest(inspection);

  // The real modules, then the same code built with them: the references
  // from the functions its syntax declares, each one it registers among
  // them, and the workflows it binds once current, sealed with it.
  const functions = serverFunctionsIn(files);
  requireDeclaredFunctions(manifest, functions);
  const generated = await generateModules(
    manifest,
    functions,
    sealedWorkflowBindings(manifest, definition)
  );
  // Type-checked with them, against the SDK's server side: nothing is
  // sealed that doesn't check.
  const final = await checkedCode(
    env,
    { ...files, ...generated },
    key.app,
    profile
  );

  const schema = await schemaHash(manifest.schema);
  requireMigrationsTarget(manifest.migrations, schema);
  // Each explicit migration run on its fixtures, the release's own code in
  // the sandbox, before the store is handed it: what the host found is
  // sealed into the manifest, passed or failed, and only a passed
  // migration runs on records or is published (migration-run.ts).
  const evidence = await migrationEvidence(env, {
    app: manifest,
    modules: final,
    sdk: sdk.modules,
  });
  return {
    manifest,
    generated,
    final,
    sdk,
    schema,
    evidence,
    inspection,
  };
};

/**
 * Every page of `files` (of `key.version` of an App), built with the
 * references the release is sealing (`generated`), so opening a page of
 * the release never compiles. The build is the one a save made, from the
 * build cache, when its files are the same. `page.build_failed` for a
 * page that doesn't build, `page.build_slow` for a build that doesn't
 * answer within its wait: the version is not sealed with pages that
 * can't open.
 */
const builtPages = async (
  env: Env,
  key: { app: AppId; version: number },
  files: Readonly<Record<string, string>>,
  generated: Readonly<Record<string, string>>
): Promise<BuiltPage | null> => {
  if (!Object.keys(files).some((path) => isPageFile(path))) {
    return null;
  }
  const withReferences = await withReferencesText(
    { ...files },
    async () => await Promise.resolve(pageModulesOf(generated))
  );
  return await versionPages(
    env,
    withReferences,
    key.version,
    key.app,
    "production"
  );
};

/**
 * The artifacts of `pages`, as a release seals them: their own build,
 * named by its artifact (`sealedPagesPath`), each kit file it loads apart
 * (`kitArtifactPath`).
 */
const pagesArtifacts = (pages: BuiltPage): Promise<Artifact>[] => {
  const { kitCode, ...own } = pages.code;
  return [
    artifactOf(sealedPagesPath(pages.artifact), canonicalText(own)),
    ...Object.entries(kitCode).map(async ([file, text]) => {
      const kept = await artifactOf(kitArtifactPath(file), text);
      if (kept.entry.sha256 !== file) {
        throw new Error(`The kit's file ${file} holds other bytes.`);
      }
      return kept;
    }),
  ];
};

/** A release as sealed: its artifacts, and its canonical manifest and hash. */
interface PackagedRelease {
  readonly artifacts: readonly Artifact[];
  readonly releaseManifest: ReleaseManifest;
  /** The manifest's canonical text, as stored. */
  readonly text: string;
  /** The SHA-256 of `text`. */
  readonly hash: string;
}

/**
 * The release of `built` for `key`: every artifact under the SHA-256 of
 * its bytes, and the manifest naming them, the source tree `tree`, the
 * definition `definition` (its hash) and the store binding `store` the
 * host chose, as canonical text and its hash.
 */
const packaged = async (
  env: Env,
  key: { app: AppId; version: number },
  built: InspectedRelease,
  {
    tree,
    definition,
    store,
    pages = null,
  }: {
    tree: string;
    definition: string;
    store: DataStoreBinding | null;
    /** The pages, built, sealed beside the code (`builtPages`). */
    pages?: BuiltPage | null;
  }
): Promise<PackagedRelease> => {
  const { manifest, generated, final, sdk, schema, evidence, inspection } =
    built;
  const contracts = generated[generatedPaths.contracts] ?? "";
  const kit = await kitFiles(env.ASSETS);
  // What the release is, before what it seals: the check's evidence is
  // recorded against these, and the manifest names its hash.
  const identity = {
    formatVersion: releaseFormatVersion,
    resourceId: key.app,
    resourceVersion: key.version,
    sourceTreeHash: tree,
    definitionHash: definition,
    schemaHash: schema,
    contractHash: await sha256Hex(contracts),
    sdkVersion: sdk.version,
    uiVersion: kit.version,
    compilerVersion,
    dependencyLockHash: await sha256Hex(emptyLock),
    target: "app",
    dataStoreBindings: store === null ? [] : [store],
    bindings: [],
    migrationEvidence: evidence,
    artifactTrust: "unreviewed",
  } as const;
  const report = await checkEvidenceText(
    identity,
    { manifest, modules: final, sdk: sdk.modules },
    inspection
  );
  const artifacts = await Promise.all([
    ...Object.entries(final).map(
      async ([name, code]) => await artifactOf(`modules/${name}`, code)
    ),
    ...Object.entries(generated).map(
      async ([path, text]) => await artifactOf(path, text)
    ),
    ...Object.entries(sdk.modules).map(
      async ([name, code]) => await artifactOf(`${sdkArtifactDir}${name}`, code)
    ),
    ...(pages === null ? [] : pagesArtifacts(pages)),
    artifactOf(checkEvidencePath, report),
  ]);
  artifacts.sort((a, b) => (a.entry.path < b.entry.path ? -1 : 1));
  const reportEntry = artifacts.find(
    ({ entry }) => entry.path === checkEvidencePath
  );

  const releaseManifest: ReleaseManifest = releaseManifestSchema.parse({
    ...identity,
    artifacts: artifacts.map(({ entry }) => entry),
    verificationReportHash: reportEntry?.entry.sha256,
  });
  const text = canonicalText(releaseManifest);
  return { artifacts, releaseManifest, text, hash: await sha256Hex(text) };
};

/** A draft release, sealed: its manifest, and every artifact's bytes by hash. */
export interface SealedDraft extends StoredDraft {
  readonly artifacts: readonly { sha256: string; bytes: Uint8Array }[];
}

/**
 * Seals `files` and `definition`, the draft of App `key.app`, as the
 * release of the version it would become (`key.version`), exactly as
 * `sealRelease` seals a version (see the header), but bound to no store
 * and stored nowhere: its keeper (draft-seals.ts) keeps what this answers,
 * and loads it back through `loadDraftRelease`. Stored nowhere a
 * version's release is, so nothing that runs a version (`loadRelease`)
 * ever finds it, even when it names a committed one (a read-only
 * preview's, `draftReferences`).
 */
export const sealDraftRelease = async (
  env: Env,
  key: { app: AppId; version: number },
  files: ReadonlyMap<string, string>,
  definition: AppDefinition
): Promise<SealedDraft> => {
  const { tree } = await versionTree(files);
  const stored = await storedDefinition(definition);
  const built = await inspectForSeal(
    env,
    key,
    sealedSource(Object.fromEntries(files), definition),
    definition,
    "preview"
  );
  const { artifacts, text, hash } = await packaged(env, key, built, {
    tree,
    definition: stored.hash,
    store: null,
  });
  const unique = new Map<string, Uint8Array>();
  for (const { entry, bytes } of artifacts) {
    unique.set(entry.sha256, bytes);
  }
  return {
    manifest: text,
    manifestHash: hash,
    artifacts: [...unique].map(([sha256, bytes]) => ({ sha256, bytes })),
  };
};

/**
 * Refuses sealing a version whose definition gives no ID to a query or
 * mutation its code exports, as the commit's build finds them
 * (`buildAppCode`, the same build, cached): one committed while its build
 * didn't finish in time gave none (apps.ts, `storedVersion`), and the
 * next commit does. So every query and mutation the compiler finds in a
 * sealed version (`export const name = query(…)` or `mutation(…)`) has
 * one; one exported another way gets none, and can't be granted.
 */
const requireFunctionIds = async (
  env: Env,
  app: AppId,
  files: Readonly<Record<string, string>>,
  definition: AppDefinition
): Promise<void> => {
  const build = await buildAppCode(env, { ...files }, app);
  if (!build.ok) {
    return;
  }
  const given = new Set((definition.functions ?? []).map(({ name }) => name));
  const missing = (build.functions ?? []).filter(
    (path) => isFunctionPath(path) && !given.has(path)
  );
  if (missing.length > 0) {
    throw appErrors.create("app.definition_invalid", {
      issues: [
        `${missing
          .slice(0, 10)
          .map((path) => `\`${path}\``)
          .join(
            ", "
          )} has no ID yet: the version was committed before its build finished. Commit again to give it one.`,
      ],
    });
  }
};

/**
 * Seals the release of `request.app`'s `request.version` (see the header)
 * and answers it. A version sealed
 * already answers its release as sealed; a seal racing another with a different manifest is refused
 * (`version.seal_conflict`).
 */
export const sealRelease = async (
  env: Env,
  request: SealRequest
): Promise<Release> => {
  const { app, version } = request;
  // Only the App's builders seal its versions.
  await appFor(env, request.by, app, "builder");
  if (await isSealed(env, app, version)) {
    return await resealed(env, { app, version });
  }
  const row = await findVersion(env, app, version);
  // Checked against its hash, and refused for a version with none: its
  // release names the definition its schema is applied by (app-schema.ts).
  const { hash: definition, definition: defined } = await readStored(row);
  const files = sealedSource(await versionFiles(env, app, version), defined);
  const built = await inspectForSeal(
    env,
    { app, version },
    files,
    defined,
    "production"
  );
  await requireFunctionIds(env, app, files, defined);
  const store = await boundStore(env, request, built.manifest, built.schema);
  // Every page built and sealed with the release, so none is compiled
  // when it opens.
  const pages = await builtPages(env, { app, version }, files, built.generated);
  const { artifacts, releaseManifest, text, hash } = await packaged(
    env,
    { app, version },
    built,
    { tree: row.tree, definition, store, pages }
  );
  const { manifest, final, sdk, schema } = built;

  // Referenced and uploaded first, so a manifest never names a missing
  // artifact; then the row, only while every reference stands
  // (sealed-artifacts.ts).
  const seal = newSeal();
  const db = drizzle(env.DB);
  try {
    await storeArtifacts(
      env,
      seal,
      artifacts.map(({ entry, bytes }) => [entry.sha256, bytes] as const)
    );
    await auditedBatch(env, db, [
      db.insert(sdkReleaseManifests).values({
        appId: app,
        version,
        // Every approved graph it bundles, its pages' too: what keeps a
        // replaced approval in force (packages/approvals.ts).
        packageGraphs: graphsOfModules([
          ...Object.keys(final),
          ...Object.keys(pages?.code.modules ?? {}),
        ]),
        // The hash only while the seal references every artifact the
        // manifest names: otherwise NULL, which the column refuses, and
        // the whole seal with it.
        manifestHash: sql`(SELECT ${hash} WHERE ${sealReferencedSql(seal, text, "$.artifacts")})`,
        manifest: text,
        sealedAt: new Date(),
        sealId: seal,
      }),
      ...(store === null
        ? []
        : [
            // The target only while it is this App's store, live and not
            // being deleted: otherwise NULL, which the column refuses, and
            // the whole seal with it. So of a seal binding the store and
            // its deletion's closing mark, one wins.
            // The store's definition in core's inventory, numbered as it
            // first appears; the binding below names its version.
            db
              .insert(businessStoreVersions)
              .values({
                storeId: store.storeId,
                version: sql`COALESCE((SELECT MAX(version) FROM business_store_versions
                  WHERE store_id = ${store.storeId}), 0) + 1`,
                schemaHash: store.schemaHash,
                functionManifestHash: store.functionManifestHash,
                sourceTreeHash: row.tree,
                createdAt: new Date(),
              })
              .onConflictDoNothing({
                target: [
                  businessStoreVersions.storeId,
                  businessStoreVersions.schemaHash,
                  businessStoreVersions.functionManifestHash,
                ],
              }),
            db.insert(sdkResourceBindings).values({
              resourceId: app,
              resourceVersion: version,
              alias: store.alias,
              kind: "store" as const,
              targetId: sql`(SELECT ${store.storeId} WHERE EXISTS (SELECT 1 FROM app_default_stores
                WHERE store_id = ${store.storeId} AND app_id = ${app})
                AND ${liveStoreSql(sql`${store.storeId}`, Date.now())})`,
              schemaHash: store.schemaHash,
              manifestHash: hash,
              targetVersion: sql`(SELECT version FROM business_store_versions
                WHERE store_id = ${store.storeId} AND schema_hash = ${store.schemaHash}
                  AND operation_manifest_hash = ${store.functionManifestHash})`,
            }),
          ]),
      outboxed(db, {
        actor: request.by.actor ?? actorOf(request.by),
        action: "app.release.sealed",
        target: { type: "app", id: app },
        detail: {
          version,
          manifestHash: hash,
          contractHash: releaseManifest.contractHash,
          schemaHash: schema,
          // The check's evidence, by its hash: in the audit chain, out of
          // the storage the release is kept in (check-evidence.ts).
          verificationReportHash: releaseManifest.verificationReportHash,
          ...(store === null ? {} : { store: store.storeId }),
        },
      }),
    ]);
  } catch (error) {
    // Not written: nothing names this seal's references.
    await releaseSealQuietly(env, seal);
    if (notNullFailed(error, "sdk_resource_bindings.target_id")) {
      // Being deleted (or gone), or replaced, as the batch ran.
      throw dataErrors.create("data.store_unavailable");
    }
    if (notNullFailed(error, "sdk_release_manifests.manifest_hash")) {
      throw versionErrors.create("version.seal_busy");
    }
    if (!isUniqueViolation(error)) {
      throw error;
    }
    // Another seal of the version won: the same manifest is this one.
    const won = await loadRelease(env, app, version);
    if (won.manifestHash !== hash) {
      throw versionErrors.create("version.seal_conflict");
    }
    return won;
  }
  // What was just built and stored, as it was verified here: the next load
  // reads it all back from storage.
  return deepFreeze({
    manifest: releaseManifest,
    manifestHash: hash,
    app: manifest,
    fingerprints: await contractFingerprints(manifest),
    modules: { ...final },
    sdk: { ...sdk.modules },
    store,
    // As the next load reads them back from the contracts just sealed.
    workflows: sealedWorkflowsOf(
      built.generated[generatedPaths.contracts] ?? ""
    ),
  });
};

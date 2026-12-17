import {
  compilerVersion,
  isAppTestSuite,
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
  actionBindings,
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
import { sha256Hex, sha256HexOfBytes, toHex } from "@grasp-os/shared/encoding";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalText, deepFreeze } from "@grasp-os/shared/json";
import { lazyPromise } from "@grasp-os/shared/lazy";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  isPackageAssetType,
  packageFileOf,
  packageFileTypes,
} from "@grasp-os/shared/packages";
import type {
  LoadedPackageFile,
  PackageAssetType,
} from "@grasp-os/shared/packages";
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
  withPackagesKept,
} from "./app-inspection.ts";
import { appFor, versionFiles, versionTree } from "./apps.ts";
import { auditedBatch, outboxed } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { sealedWorkflowBindings } from "./bound-workflows.ts";
import { buildAppTests, pageArtifact, versionPages } from "./builds.ts";
import type { BuildProfile, BuiltPage } from "./builds.ts";
import { checkEvidenceText, evidenceMatches } from "./check-evidence.ts";
import { appStoreFor, openStore } from "./data-stores.ts";
import {
  appReleaseStores,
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
import { forgetManifests } from "./packages/build.ts";
import { copyPackageFile, PackageFileGoneError } from "./packages/files.ts";
import {
  sealedChunkPath,
  sealedPagesPath,
  preloadAddresses,
} from "./page-frame.ts";
import type { PublishedPages, SealedPages } from "./page-frame.ts";
import {
  releaseRevocationRead,
  releaseRevocationSql,
  requireInForceIn,
} from "./release-in-force.ts";
import { targetKindOf } from "./resource-adapter.ts";
import { declarationHash, declaredContract } from "./resource-declarations.ts";
import {
  artifactKey,
  generationsOf,
  newSeal,
  referencedArtifactKeys,
  releaseSealQuietly,
  sealReferencedSql,
  storeArtifacts,
  verifiedArtifactBytes,
} from "./sealed-artifacts.ts";
import { packageFilesReader, readEachAtOnce } from "./server-packages.ts";
import type { PackageReader, ServerPackage } from "./server-packages.ts";
import { liveStoreSql } from "./store-deletion.ts";
import { readAppVersion, storedDefinition } from "./versions.ts";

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
//   (`app_release_stores`), only while `app_default_stores` still names the
//   store for the App and it is live; loading requires both to agree. A
//   store ID enters that table only as it is minted, so a store serves
//   one App for good.
// - A release vouches for itself: its trust is never the manifest's;
//   revocation is the host's record (`sdk_release_manifests`).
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
// - A release's packages held whole, or broken by what keeps the
//   builder's files: the files of its approved packages are artifacts of
//   their own (`packages/<graph>/<address>.js` for its server code,
//   `page-packages/<graph>/<address>.js` for its pages), copied into them
//   by stream as it is sealed (`copyPackages`), never read whole there,
//   so the sweep of the builder's files (packages/files.ts) never reaches
//   a release. A load keeps none of their text (`verified`): its server
//   code's are read and checked before a call, where the core isolate
//   doesn't hold them already (server-packages.ts), its pages' served by
//   stream from their artifacts as a frame asks for them (`sealedPages`).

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

/** Bindings needed to verify a sealed release for a read. */
export type ReleaseReaderEnv = Pick<Env, "DB" | "FILES" | "RELEASE_READ_MS">;

/** The live generation of each of `manifest`'s artifacts that has one, by its SHA-256: one read of D1 for all of them. */
const artifactGenerations = async (
  env: ReleaseReaderEnv,
  manifest: ReleaseManifest
): Promise<Map<string, string>> =>
  await generationsOf(
    env,
    manifest.artifacts.map(({ sha256 }) => sha256)
  );

/** The stored object of artifact `sha256` under its generation in `generations`; null for none. */
const artifactObject = async (
  env: ReleaseReaderEnv,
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
  (
    env: ReleaseReaderEnv,
    generations: ReadonlyMap<string, string>
  ): ArtifactReader =>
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
  env: ReleaseReaderEnv,
  manifest: ReleaseManifest
): Promise<ArtifactReader> =>
  artifactsAt(env, await artifactGenerations(env, manifest));

/**
 * The SHA-256 of `manifest`'s artifacts as stored (`storedArtifacts`),
 * each streamed through the hash, never held whole: empty for one
 * missing or of another size, never read.
 */
const storedDigests = async (
  env: Env,
  manifest: ReleaseManifest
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
const storedPackages = (
  env: ReleaseReaderEnv,
  manifest: ReleaseManifest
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
type PackageKind = "packages" | "page-packages" | "test-packages";

/** The artifact path of the file of an approved package of `graph` named `name` (`<address>.<type>`), for `kind`. */
const packageArtifactPath = (
  kind: PackageKind,
  graph: string,
  name: string
): string => `${kind}/${graph}/${name}`;

/**
 * Of `manifest`, the files of its approved packages its server code
 * loads, those only its tests load, and the graph they are of (the
 * pages' or the tests' where its server code has none).
 */
const packagesOfManifest = (
  manifest: ReleaseManifest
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
const releaseReadMs = (
  env: ReleaseReaderEnv,
  manifest: ReleaseManifest
): number => {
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
 * Where a release's sealed pages are among its artifacts (page-frame.ts
 * `sealedPagesPath`): one build of them all, named by its artifact
 * (`pageArtifact`, what an admin approves and its frame's scope), each of
 * its App modules, bundled, an artifact of its own (`sealedChunkPath`),
 * served from there as its frame asks for it.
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
 * (page-frame.ts `publishedFrameResponse`).
 */
const kitArtifactPath = (file: string): string => `kit/${file}.js`;

/**
 * Where releases sealed before kept their pages, in a format this release
 * doesn't run, refused as such (`version.outdated`): every
 * module in one artifact, unbundled (`addressed-pages/<artifact>.json`),
 * and older ones still. The App's builders publish it again, which seals
 * its pages as they are now. Its server code still runs.
 */
const olderPagesPattern =
  /^(?:pages\.json|pages\/[0-9a-f]{64}\.json|addressed-pages\/[0-9a-f]{64}\.json)$/u;

/** Whether `path` is of a release's sealed pages: their build, its modules, or its kit files. */
const isPagesPath = (path: string): boolean =>
  sealedPagesPattern.test(path) ||
  olderPagesPattern.test(path) ||
  path.startsWith(sealedChunksDir) ||
  path.startsWith("kit/");

const kitFileSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * Sealed pages, as their artifact holds them (page-frame.ts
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
const sdkArtifactDir = "sdk/";

/**
 * Where a release keeps its tests as its seal built them (`sealedTests`):
 * read only when they run, and by a read-back.
 */
const testsPath = "tests.json";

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
  manifest: ReleaseManifest,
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
  // pages' from the release's own (page-frame.ts).
  const wanted = manifest.artifacts.filter(
    ({ path }) =>
      !packagePattern.test(path) &&
      (pages || !(isPagesPath(path) || path === testsPath))
  );
  // Each path in the manifest's order, whichever read ends first: a
  // path's text set later keeps its place.
  const texts = new Map(wanted.map(({ path }): [string, string] => [path, ""]));
  // As a package load reads its files: a failure stops the rest.
  await readEachAtOnce(wanted, async (entry) => {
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
    throw versionErrors.create("version.outdated");
  }
  let manifest: ReleaseManifest;
  try {
    manifest = releaseManifestSchema.parse(parsed);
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
  manifest: ReleaseManifest,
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
        manifest: sdkReleaseManifests.manifest,
        hash: sdkReleaseManifests.manifestHash,
        revocation: releaseRevocationSql(sql`${sdkReleaseManifests}`),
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
): Promise<{ manifest: ReleaseManifest; hash: string }> => {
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
  env: ReleaseReaderEnv,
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
 * (call-admission.ts `rolesAtStart`).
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
  env: ReleaseReaderEnv,
  key: { app: AppId; version: number },
  rows: ManifestRows,
  pinned?: string
): Promise<Release> => {
  // Out of force (an admin's revocation, or one of its package graphs
  // revoked as malware since), nothing of it loads.
  requireInForceIn(rows[0]);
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
  env: ReleaseReaderEnv,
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
 * The sealed pages of `app`'s `version`, not read yet (page-frame.ts
 * `PublishedPages`): the build they are (`artifact`), as the release's
 * manifest names them, how to read that build (`read`), each kit file it
 * loads (`kitFile`), and where the release keeps each of its modules and
 * package files (`generation`): the very bytes its release sealed, read
 * back and checked against the manifest's hash of them, the build against
 * its name too, never built; `version.artifact_corrupt` when their bytes
 * are missing or changed. Undefined when the release seals no pages;
 * `version.outdated` for pages sealed in an older format
 * (`olderPagesPattern`), and the refusals of a release that can't load or
 * is out of force (`requireInForceIn`), read now. A page's open reads
 * this, and its frame's document reads the build
 * (`publishedFrameResponse`).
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
  if (manifest.artifacts.some(({ path }) => olderPagesPattern.test(path))) {
    throw versionErrors.create("version.outdated");
  }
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

/** A draft release as its sealed entry keeps it (draft-seals.ts). */
interface StoredDraft {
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

/** The App needs a store: its schema has tables. */
const needsStore = (app: AppManifest): boolean =>
  Object.keys(app.schema.tables).length > 0;

/** The SHA-256 of the canonical text of the App's functions. */
const functionManifestHash = async (app: AppManifest): Promise<string> =>
  await sha256Hex(canonicalText(app.functions));

/**
 * What `manifestReads` reads of `app`'s `version` now (`manifestRowsOf`),
 * or undefined for a version never sealed: whether it is sealed and what
 * its sealed manifest is checked from, in one read.
 */
const sealedRowsOf = async (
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
  const rows = await sealedRowsOf(env, app, version);
  if (rows === undefined) {
    return undefined;
  }
  const { manifest } = await manifestFrom({ app, version }, rows);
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

/** What sealing makes of an App's files, before the host binds or stores any of it. */
interface InspectedRelease {
  /** The registration, as the inspection read it. */
  readonly manifest: AppManifest;
  /** The paths of the functions its code exports, as the inspection's build found them. */
  readonly exported: readonly string[];
  /** The modules generated from it, with the release's identity. */
  readonly generated: Readonly<Record<string, string>>;
  /** The App's code, built with the generated modules. */
  readonly final: Readonly<Record<string, string>>;
  /** The files of its approved packages `final` loads, by name, and their graph. */
  readonly packages: readonly ServerPackage[];
  readonly packageGraph: string | null;
  /** The key of the manifest that names them, as `final`'s build read it (builds.ts `WithManifest`). */
  readonly packagesManifest: string | null;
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
 * What a sealed release's type check of its server code answered
 * (`inspectForSeal`, `checkedCode`), with the modules generated for it
 * and the workflows it binds: passed, with nothing to say, as nothing
 * that doesn't check is sealed. What a draft's server check takes for its
 * own once the draft sealed (save-builds.ts `checkedDraftCode`), rather
 * than check the same code again.
 */
export const sealedCheck = { ok: true } as const;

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
): Promise<InspectedRelease> =>
  // A file of its packages gone from the builder's as it ran: their
  // manifest forgotten, and the packages unchecked for now.
  await withPackagesKept(env, async () => {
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
    const inspection = await inspected(env, symbolic, sdk.modules, key.app);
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
    const checked = await checkedCode(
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
      manifest: { resourceId: key.app },
      app: manifest,
      modules: checked.modules,
      sdk: sdk.modules,
      packages: checked.packages,
      // As it is sealed, its packages' files are the builder's
      // (packages/files.ts); the release copies them (`copyPackages`).
      readPackages: packageFilesReader(env, checked.packagesManifest),
    });
    return {
      manifest,
      exported: symbolic.functions,
      generated,
      final: checked.modules,
      packages: checked.packages,
      packageGraph: checked.packageGraph,
      packagesManifest: checked.packagesManifest,
      sdk,
      schema,
      evidence,
      inspection,
    };
  });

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
    "production",
    { typesRequired: true }
  );
};

/**
 * The artifacts of `pages`, as a release seals them (page-frame.ts
 * `SealedPages`): their build, named by its artifact (`sealedPagesPath`),
 * each of its App modules apart (`sealedChunkPath`), named in it by the
 * SHA-256 of its bytes, and each kit file it loads apart
 * (`kitArtifactPath`).
 */
const pagesArtifacts = async (pages: BuiltPage): Promise<Artifact[]> => {
  const { kitCode, modules, ...own } = pages.code;
  const chunks = await Promise.all(
    Object.entries(modules).map(async ([name, code]) => {
      const address = own.addresses[name];
      if (address === undefined) {
        throw new Error(`Bundled page module ${name} is missing its address.`);
      }
      return [name, await artifactOf(sealedChunkPath(address), code)] as const;
    })
  );
  const sealed: SealedPages = {
    ...own,
    modules: Object.fromEntries(
      chunks.map(([name, { entry }]) => [name, entry.sha256])
    ),
    preload: preloadAddresses({ ...own, modules }, own.packages),
  };
  const kit = await Promise.all(
    Object.entries(kitCode).map(async ([file, text]) => {
      const kept = await artifactOf(kitArtifactPath(file), text);
      if (kept.entry.sha256 !== file) {
        throw new Error(`The kit's file ${file} holds other bytes.`);
      }
      return kept;
    })
  );
  return [
    await artifactOf(sealedPagesPath(pages.artifact), canonicalText(sealed)),
    ...chunks.map(([, chunk]) => chunk),
    ...kit,
  ];
};

/**
 * A file of an approved package a release seals, as its manifest names
 * it: copied into its artifact by stream from the builder's files as the
 * release is stored (`copyPackages`), never held; the key of the
 * manifest its build read it by (`manifest`), forgotten should it be gone
 * there.
 */
interface PackageCopy {
  readonly entry: ReleaseArtifact;
  readonly manifest: string | null;
}

/** `packages` (a build's, by address, read by manifest `manifest`) as copies of `kind`'s, of graph `graph`. */
const copiesOf = (
  kind: PackageKind,
  graph: string | null | undefined,
  packages: Readonly<Record<string, LoadedPackageFile>>,
  manifest: string | null
): PackageCopy[] =>
  graph === null || graph === undefined
    ? []
    : Object.entries(packages).map(([address, { sha256, size, type }]) => ({
        entry: {
          path: packageArtifactPath(kind, graph, `${address}.${type ?? "js"}`),
          sha256,
          bytes: size,
        },
        manifest,
      }));

/** A version's tests as its seal builds them (`testsForSeal`). */
interface TestsForSeal {
  /** Their artifact's text (`sealedTestsSchema`). */
  readonly text: string;
  /** The files of the approved packages only they load. */
  readonly copies: readonly PackageCopy[];
  /** The approved graph those are of. */
  readonly graph: string | null;
}

/**
 * The tests of `files` (of `key.version` of an App), built with the
 * modules generated for it (`built.generated`) and of the same packages
 * as its server code (`built`): what its tests run as it is published,
 * never built again (app-tests.ts). Their modules but for its server
 * code's, which the release holds already, and the files of the packages
 * only they load; or why they don't build. Null for a version with no
 * suite. Built with the server code's own manifest of packages, or
 * `dependency.unchecked` should the builder have answered another
 * meanwhile, so what they import by name is what the release holds.
 */
const testsForSeal = async (
  env: Env,
  key: { app: AppId; version: number },
  files: Readonly<Record<string, string>>,
  built: InspectedRelease
): Promise<TestsForSeal | null> => {
  if (!Object.keys(files).some((path) => isAppTestSuite(path))) {
    return null;
  }
  const tests = await buildAppTests(
    env,
    { ...files, ...built.generated },
    key.app
  );
  if (!tests.ok) {
    return {
      text: canonicalText({
        diagnostics: tests.diagnostics.map(({ file, line, message }) => ({
          ...(file === undefined ? {} : { file }),
          ...(line === undefined ? {} : { line }),
          message,
        })),
      }),
      copies: [],
      graph: null,
    };
  }
  if (
    tests.packagesManifest !== built.packagesManifest &&
    tests.packagesManifest !== null &&
    built.packagesManifest !== null
  ) {
    throw dependencyErrors.create("dependency.unchecked");
  }
  const own = new Set(built.packages.map(({ name }) => name));
  return {
    text: canonicalText({
      modules: Object.fromEntries(
        Object.entries(tests.modules).filter(
          ([name]) => !Object.hasOwn(built.final, name)
        )
      ),
    }),
    copies: copiesOf(
      "test-packages",
      tests.packageGraph,
      Object.fromEntries(
        Object.entries(tests.packages).filter(
          ([address]) => !own.has(packageFileOf(address))
        )
      ),
      tests.packagesManifest
    ),
    graph: tests.packageGraph ?? null,
  };
};

/** A release as sealed: its artifacts, and its canonical manifest and hash. */
interface PackagedRelease {
  readonly artifacts: readonly Artifact[];
  /** The files of its approved packages, which it names but holds none of. */
  readonly copies: readonly PackageCopy[];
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
const packageRelease = async (
  env: Env,
  key: { app: AppId; version: number },
  built: InspectedRelease,
  {
    tree,
    definition,
    store,
    pages = null,
    tests = null,
  }: {
    tree: string;
    definition: string;
    store: DataStoreBinding | null;
    /** The pages, built, sealed beside the code (`builtPages`). */
    pages?: BuiltPage | null;
    /** The tests, built, sealed beside the code (`testsForSeal`). */
    tests?: TestsForSeal | null;
  }
): Promise<PackagedRelease> => {
  const {
    manifest,
    generated,
    final,
    packages,
    packageGraph,
    sdk,
    schema,
    evidence,
    inspection,
  } = built;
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
    dataStoreBindings: store === null ? [] : [store],
    migrationEvidence: evidence,
  } as const;
  const report = await checkEvidenceText(
    identity,
    { manifest, modules: final, sdk: sdk.modules },
    inspection
  );
  const [own, pageArtifacts] = await Promise.all([
    Promise.all([
      ...Object.entries(final).map(
        async ([name, code]) => await artifactOf(`modules/${name}`, code)
      ),
      ...Object.entries(generated).map(
        async ([path, text]) => await artifactOf(path, text)
      ),
      ...Object.entries(sdk.modules).map(
        async ([name, code]) =>
          await artifactOf(`${sdkArtifactDir}${name}`, code)
      ),
      ...(tests === null ? [] : [artifactOf(testsPath, tests.text)]),
      artifactOf(checkEvidencePath, report),
    ]),
    pages === null ? [] : pagesArtifacts(pages),
  ]);
  const artifacts = [...own, ...pageArtifacts];
  const copies = [
    ...copiesOf(
      "packages",
      packageGraph,
      Object.fromEntries(
        packages.map(({ name, sha256, bytes }) => [
          name.slice(0, -".js".length),
          { sha256, size: bytes },
        ])
      ),
      built.packagesManifest
    ),
    ...(pages === null
      ? []
      : copiesOf(
          "page-packages",
          pages.code.packageGraph,
          pages.code.packages,
          pages.packagesManifest
        )),
    ...(tests?.copies ?? []),
  ];
  const named = [
    ...artifacts.map(({ entry }) => entry),
    ...copies.map(({ entry }) => entry),
  ].toSorted((a, b) => (a.path < b.path ? -1 : 1));
  const reportEntry = artifacts.find(
    ({ entry }) => entry.path === checkEvidencePath
  );

  const releaseManifest: ReleaseManifest = releaseManifestSchema.parse({
    ...identity,
    artifacts: named,
    pages: pages === null ? [] : [...pages.pages],
    verificationReportHash: reportEntry?.entry.sha256,
  });
  const text = canonicalText(releaseManifest);
  return {
    artifacts,
    copies,
    releaseManifest,
    text,
    hash: await sha256Hex(text),
  };
};

/** How many package files one seal copies at once. */
const copiesAtOnce = 4;

/**
 * Copies `copies`, the files of a release's approved packages, from the
 * builder's files into the artifacts seal `seal` references (sealed-
 * artifacts.ts `referencedArtifactKeys`), each by stream, storage to
 * storage, checked against its SHA-256 as it is put (packages/files.ts
 * `copyPackageFile`), a few at a time; every copy settles before a
 * failure is thrown. One gone there forgets every manifest that names it,
 * the pages' and the server code's alike (packages/build.ts
 * `forgetManifests`), and the packages are unchecked for now: the next
 * seal builds them again.
 */
const copyPackages = async (
  env: Env,
  seal: string,
  copies: readonly PackageCopy[]
): Promise<void> => {
  const unique = new Map(copies.map((copy) => [copy.entry.sha256, copy]));
  if (unique.size === 0) {
    return;
  }
  // A file both builds load is copied once, and named by both manifests.
  const manifestsOf = new Map<string, Set<string | null>>();
  for (const { entry, manifest } of copies) {
    const named = manifestsOf.get(entry.sha256) ?? new Set();
    named.add(manifest);
    manifestsOf.set(entry.sha256, named);
  }
  const keys = await referencedArtifactKeys(env, seal, [...unique.keys()]);
  const each = [...unique.values()];
  const gone = new Set<string | null>();
  const failures: PromiseRejectedResult[] = [];
  for (let start = 0; start < each.length; start += copiesAtOnce) {
    // oxlint-disable-next-line no-await-in-loop -- a bounded group at a time
    const copied = await Promise.allSettled(
      each
        .slice(start, start + copiesAtOnce)
        .map(async ({ entry: { sha256, bytes } }) => {
          const key = keys.get(sha256);
          if (key === undefined) {
            throw new Error(`Artifact ${sha256} has no row`);
          }
          try {
            await copyPackageFile(env, { sha256, size: bytes }, key);
          } catch (error) {
            if (error instanceof PackageFileGoneError) {
              for (const manifest of manifestsOf.get(sha256) ?? []) {
                gone.add(manifest);
              }
            }
            throw error;
          }
        })
    );
    for (const result of copied) {
      if (result.status === "rejected") {
        failures.push(result);
      }
    }
  }
  if (gone.size > 0) {
    await forgetManifests(env, [...gone]);
    throw dependencyErrors.create("dependency.unchecked");
  }
  const [failure] = failures;
  if (failure !== undefined) {
    throw failure.reason;
  }
};

/** A draft release, sealed: its manifest, and every artifact's bytes by hash. */
interface SealedDraft extends StoredDraft {
  readonly artifacts: readonly { sha256: string; bytes: Uint8Array }[];
  /** The key of the manifest of its server code's packages, as its build read it (builds.ts `WithManifest`): null for none. */
  readonly packagesManifest: string | null;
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
  const { artifacts, text, hash } = await packageRelease(env, key, built, {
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
    packagesManifest: built.packagesManifest,
  };
};

/**
 * Refuses sealing a version whose definition gives no ID to a query or
 * mutation its code exports (`exported`), as the seal's inspection built
 * it with the symbolic references (`inspectForSeal`), as a commit's build
 * does (apps.ts `exportedPaths`): one committed while its build
 * didn't finish in time gave none (apps.ts, `storedVersion`), and the
 * next commit does. So every query and mutation the compiler finds in a
 * sealed version (`export const name = query(…)` or `mutation(…)`) has
 * one; one exported another way gets none, and can't be granted.
 */
const requireFunctionIds = (
  definition: AppDefinition,
  exported: readonly string[]
): void => {
  const given = new Set(definition.functions.map(({ path }) => path));
  const missing = exported.filter(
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
  const rows = await sealedRowsOf(env, app, version);
  if (rows !== undefined) {
    // Read back, every byte checked. Its store's definition was recorded
    // with its seal, in the same write.
    return await readBackRelease(env, app, version, rows);
  }
  // Checked against its hash, and refused for a version with none: its
  // release names the definition its schema is applied by (app-schema.ts).
  const {
    row,
    definition: { hash: definitionHash, definition: defined },
  } = await readAppVersion(env, app, version);
  const files = sealedSource(await versionFiles(env, app, version), defined);
  const built = await inspectForSeal(
    env,
    { app, version },
    files,
    defined,
    "production"
  );
  requireFunctionIds(defined, built.exported);
  const store = await boundStore(env, request, built.manifest, built.schema);
  // Every page built and sealed with the release, so none is compiled
  // when it opens.
  const pages = await builtPages(env, { app, version }, files, built.generated);
  // Its tests built and sealed with it too, so what they run as it is
  // published is what it was sealed with, whatever is approved or built
  // since.
  const tests = await testsForSeal(env, { app, version }, files, built);
  const { artifacts, copies, releaseManifest, text, hash } =
    await packageRelease(env, { app, version }, built, {
      tree: row.tree,
      definition: definitionHash,
      store,
      pages,
      tests,
    });
  const { manifest, final, sdk, schema } = built;
  // Each binding the version declares that an admin binds (a model, a
  // connector, the Brain), by the contract it asks for and its
  // declaration's hash, as a workflow version's are recorded: what a
  // query finds an App's waiting bindings by.
  const declared = await Promise.all(
    actionBindings(manifest).map(async (declaration) => ({
      alias: declaration.alias,
      kind: targetKindOf(declaration),
      contractId: declaredContract(declaration),
      fingerprint: await declarationHash(declaration),
    }))
  );

  // Referenced and uploaded first, so a manifest never names a missing
  // artifact; then the row, only while every reference stands
  // (sealed-artifacts.ts).
  const sealId = newSeal();
  const db = drizzle(env.DB);
  try {
    await storeArtifacts(
      env,
      sealId,
      artifacts.map(({ entry, bytes }) => [entry.sha256, bytes] as const)
    );
    await copyPackages(env, sealId, copies);
    await auditedBatch(env, db, [
      db.insert(sdkReleaseManifests).values({
        appId: app,
        version,
        // Every approved graph it bundles, its pages' and its tests' too:
        // what keeps a replaced approval in force (packages/approvals.ts).
        packageGraphs: [
          ...new Set(
            [
              built.packageGraph,
              pages?.code.packageGraph ?? null,
              tests?.graph ?? null,
            ].filter((graph): graph is string => graph !== null)
          ),
        ],
        // The hash only while the seal references every artifact the
        // manifest names: otherwise NULL, which the column refuses, and
        // the whole seal with it.
        manifestHash: sql`(SELECT ${hash} WHERE ${sealReferencedSql(sealId, text, "$.artifacts")})`,
        manifest: text,
        sealedAt: new Date(),
        sealId,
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
            db.insert(appReleaseStores).values({
              appId: app,
              version,
              storeId: sql`(SELECT ${store.storeId} WHERE EXISTS (SELECT 1 FROM app_default_stores
                WHERE store_id = ${store.storeId} AND app_id = ${app})
                AND ${liveStoreSql(sql`${store.storeId}`, Date.now())})`,
              schemaHash: store.schemaHash,
              manifestHash: hash,
              storeVersion: sql`(SELECT version FROM business_store_versions
                WHERE store_id = ${store.storeId} AND schema_hash = ${store.schemaHash}
                  AND function_manifest_hash = ${store.functionManifestHash})`,
            }),
          ]),
      ...declared.map(({ alias, kind, contractId, fingerprint }) =>
        db.insert(sdkResourceBindings).values({
          resourceId: app,
          resourceVersion: version,
          alias,
          kind,
          // A contract, by its key: what serves it is an approval's
          // (resource-bindings.ts), never this row's.
          targetId: contractId,
          contractId,
          schemaHash: fingerprint,
          manifestHash: hash,
        })
      ),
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
    await releaseSealQuietly(env, sealId);
    if (notNullFailed(error, "app_release_stores.store_id")) {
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
    ...packagesOfManifest(releaseManifest),
    // As the next load reads them: from the artifacts just stored.
    readPackages: storedPackages(env, releaseManifest),
    sdk: { ...sdk.modules },
    store,
    // As the next load reads them back from the contracts just sealed.
    workflows: sealedWorkflowsOf(
      built.generated[generatedPaths.contracts] ?? ""
    ),
  });
};

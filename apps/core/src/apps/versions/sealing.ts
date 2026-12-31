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
  generatedPaths,
  generateModules,
  ownFiles,
  readSealedWorkflows,
  manifestVersion,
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
  appVersionManifestSchema,
  versionErrors,
} from "@grasp-os/shared/app-releases";
import type {
  DataStoreBinding,
  ReleaseArtifact,
  AppVersionManifest,
} from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { sha256Hex, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalText, deepFreeze } from "@grasp-os/shared/json";
import { packageFileOf } from "@grasp-os/shared/packages";
import type { LoadedPackageFile } from "@grasp-os/shared/packages";
import { dataErrors } from "@grasp-os/shared/stores";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxed } from "../../audit/outbox.ts";
import type { Acting } from "../../auth/identity.ts";
import { sealedWorkflowBindings } from "../../bindings/bound-workflows.ts";
import { targetKindOf } from "../../bindings/resource-adapter.ts";
import {
  declarationHash,
  declaredContract,
} from "../../bindings/resource-declarations.ts";
import { appStoreFor, openStore } from "../../data-stores/data-stores.ts";
import { liveStoreSql } from "../../data-stores/deletion.ts";
import {
  appReleaseStores,
  releaseManifests,
  resourceBindings,
} from "../../db/core/schema.ts";
import { isUniqueViolation, notNullFailed } from "../../db/d1.ts";
import { forgetManifests } from "../../packages/build.ts";
import { copyPackageFile, PackageFileGoneError } from "../../packages/files.ts";
import { readAppVersion, storedDefinition } from "../../versions/versions.ts";
import { appFor, versionFiles, versionTree } from "../apps.ts";
import { pageModulesOf, withReferencesText } from "../drafts/references.ts";
import {
  sealedChunkPath,
  sealedPagesPath,
  preloadAddresses,
} from "../pages/frame/builds.ts";
import type { SealedPages } from "../pages/frame/builds.ts";
import { buildAppTests, versionPages } from "./builds.ts";
import type { BuildProfile, BuiltPage } from "./builds.ts";
import { checkEvidenceText } from "./check-evidence.ts";
import { hostModules } from "./host-modules.ts";
import {
  builtCode,
  checkedCode,
  inspected,
  readManifest,
  withPackagesKept,
} from "./inspection.ts";
import { migrationEvidence, requireMigrationsTarget } from "./migration-run.ts";
import type { Release, PackageKind, StoredDraft } from "./releases.ts";
import {
  contractsSchema,
  storedPackages,
  packageArtifactPath,
  packagesOfManifest,
  kitArtifactPath,
  sdkArtifactDir,
  testsPath,
  loadRelease,
  readBackRelease,
  sealedRowsOf,
} from "./releases.ts";
import {
  newSeal,
  referencedArtifactKeys,
  releaseSealQuietly,
  sealReferencedSql,
  storeArtifacts,
} from "./sealed-artifacts.ts";
import { packageFilesReader } from "./server-packages.ts";
import type { ServerPackage } from "./server-packages.ts";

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
//   a call may do from the registration read here (apps/functions/host.ts),
//   never from what the code would register, so code that registered otherwise
//   with the real modules gains nothing. Nothing symbolic is sealed.
// - A release is changed after it was sealed: its manifest is canonical
//   text stored once with its SHA-256 (a second seal of the version with
//   another manifest is refused), and every artifact is stored under the
//   SHA-256 of its bytes, the SDK modules it was inspected with among them,
//   so it runs the SDK it was sealed with whatever SDK the host serves
//   later. Loading reads it all back and checks every hash, the manifest's,
//   each artifact's and the contracts' (releases.ts, `loadRelease`), and
//   the evidence of the seal's checks against the identities and artifacts
//   it names (check-evidence.ts). A new version is a new manifest; a sealed
//   one never changes.
// - Bytes a release names are deleted: its seal references every artifact
//   it names before uploading them, its manifest's row is written only
//   while every reference stands, and an artifact is collected only once
//   nothing references it (sealed-artifacts.ts).
// - A release reaches a store it shouldn't: no App code, request or
//   manifest field names a store. The seal binds its App's own store, the
//   one `app_default_stores` keys by the App (data-stores/data-stores.ts,
//   `appStoreFor`), and records the binding apart from the manifest
//   (`app_release_stores`), only while `app_default_stores` still names the
//   store for the App and it is live; loading requires both to agree. A
//   store ID enters that table only as it is minted, so a store serves
//   one App for good.
// - Someone seals an App they don't build: `sealRelease` checks itself
//   that `by` builds the App before anything else, its store's creation
//   included.
// - A release's packages held whole, or broken by what keeps the
//   builder's files: the files of its approved packages are artifacts of
//   their own (`packages/<graph>/<address>.js` for its server code,
//   `page-packages/<graph>/<address>.js` for its pages), copied into them
//   by stream as it is sealed (`copyPackages`), never read whole there,
//   so the sweep of the builder's files (packages/files.ts) never reaches
//   a release.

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

/** What `contracts` (a release's `contracts.json`) seal of its workflows. */
const sealedWorkflowsOf = (contracts: string): WorkflowBindingExtras[] =>
  readSealedWorkflows(contractsSchema.parse(JSON.parse(contracts)).workflows);

/** The App needs a store: its schema has tables. */
const needsStore = (app: AppManifest): boolean =>
  Object.keys(app.schema.tables).length > 0;

/** The SHA-256 of the canonical text of the App's functions. */
const functionManifestHash = async (app: AppManifest): Promise<string> =>
  await sha256Hex(canonicalText(app.functions));

/**
 * The store release `request` binds, its App's own (`appStoreFor`, created
 * now if the App has none that lives), with the App's schema (`schema`,
 * its hash); or null for an App without tables. Sealing
 * changes nothing in the store: its schema is applied as the version is
 * published (schema.ts).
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
  readonly evidence: AppVersionManifest["migrationEvidence"];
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
 * own once the draft sealed (apps/drafts/check-builds.ts `checkedDraftCode`),
 * rather than check the same code again.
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
 * The artifacts of `pages`, as a release seals them
 * (apps/pages/frame/builds.ts `SealedPages`): their build, named by its
 * artifact (`sealedPagesPath`), each of its App modules apart
 * (`sealedChunkPath`), named in it by the SHA-256 of its bytes, and each kit
 * file it loads apart (`kitArtifactPath`).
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
 * never built again (tests.ts). Their modules but for its server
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
  readonly releaseManifest: AppVersionManifest;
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

  const releaseManifest: AppVersionManifest = appVersionManifestSchema.parse({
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
 * builder's files into the artifacts seal `seal` references
 * (sealed-artifacts.ts `referencedArtifactKeys`), each by stream, storage to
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
 * and stored nowhere: its keeper (apps/drafts/seals.ts) keeps what this
 * answers, and loads it back through `loadDraftRelease`. Stored nowhere a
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
 * does (apps/versions/commit.ts `exportedPaths`): one committed while its
 * build didn't finish in time gave none (apps/versions/commit.ts,
 * `storedVersion`), and the next commit does. So every query and mutation the
 * compiler finds in a sealed version (`export const name = query(…)` or
 * `mutation(…)`) has one; one exported another way gets none, and can't be
 * granted.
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
 * already answers its release as sealed; a seal racing another with a
 * different manifest is refused (`version.seal_conflict`).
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
  // release names the definition its schema is applied by (schema.ts).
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
      db.insert(releaseManifests).values({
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
            db.insert(appReleaseStores).values({
              appId: app,
              version,
              storeId: sql`(SELECT ${store.storeId} WHERE EXISTS (SELECT 1 FROM app_default_stores
                WHERE store_id = ${store.storeId} AND app_id = ${app})
                AND ${liveStoreSql(sql`${store.storeId}`, Date.now())})`,
              schemaHash: store.schemaHash,
              manifestHash: hash,
            }),
          ]),
      ...declared.map(({ alias, kind, contractId, fingerprint }) =>
        db.insert(resourceBindings).values({
          resourceId: app,
          resourceVersion: version,
          alias,
          kind,
          // A contract, by its key: what serves it is an approval's
          // (bindings/resource-bindings.ts), never this row's.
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
    if (notNullFailed(error, "release_manifests.manifest_hash")) {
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

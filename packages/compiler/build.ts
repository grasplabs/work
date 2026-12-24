/**
 * Builds the App compiler into dist/, once per release at core's build
 * time: the kit's modules (build-kit.ts), what the compiler needs to know
 * of the kit (build-kit-types.ts, build-surface-report.ts), and the
 * compiler that runs in its own isolate (build-isolates.ts), put in place
 * as one release (build-release.ts). Core imports the result through
 * `#isolate`.
 */
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { connectorCatalogSource } from "@grasp-os/runtime/host";

import { buildBundler, esbuildWasm } from "./build-bundler.ts";
import {
  buildCompiler,
  buildUltracite,
  buildSpecReader,
  buildChecker,
  buildCallRuntime,
  buildHardening,
} from "./build-isolates.ts";
import {
  collectTypes,
  typeChunks,
  rollUpTypes,
  tsrsBytes,
  tsrsNotice,
} from "./build-kit-types.ts";
import {
  reactFamilyId,
  reactServerId,
  iconFactoryId,
  buildKitModules,
  collectStylesheets,
  lucideIcons,
  candidatesByEntry,
  componentVariants,
  buildSdkModules,
} from "./build-kit.ts";
import { withBuildLock } from "./build-lock.ts";
import {
  filesOf,
  modulesOf,
  writeRelease,
  kitChunkFiles,
  versionIn,
  pruneReleases,
  releaseVersionModule,
} from "./build-release.ts";
import {
  appKitEntries,
  reactSpecifiers,
  reactServer,
  realPath,
  chartsEntry,
  sdkEntries,
  reactImports,
  chartsSpecifier,
  ownModuleOf,
  catalogFile,
  path,
  posixPath,
  dist,
  readText,
} from "./build-sources.ts";
import { surfaceReportFile, surfaceReport } from "./build-surface-report.ts";
import { oxcWasmModule, oxcWasm } from "./oxc-wasm/wasm.ts";
import { serverSdkImports, testExpect } from "./src/app-code.ts";
import { withBrotliTwins } from "./src/brotli.ts";
import { sdkEntries as connectorSdkEntries } from "./src/connector-imports.ts";
import { generatedWorkflowSdkImports, sdkImports } from "./src/imports.ts";
import {
  routerSpecifier,
  iconFactory,
  previewRefresh,
  previewRuntime,
  pageSdk,
  appSdk,
  testingSdk,
  compilerAssets,
  compilerLock,
} from "./src/kit.ts";
import type { Kit } from "./src/kit.ts";
import { startOxc } from "./src/oxc.ts";
import { kitTypesOf } from "./src/type-check.ts";
import type { KitTypesIndex } from "./src/type-check.ts";

/**
 * Builds the kit, then the compiler: its files into `assets`, and the
 * version that names them into `versionModule`.
 *
 * Core has the version in its code and reads the files by it, so the two
 * are one identity and must change together. Each assets directory
 * therefore has a version module of its own: core's build writes the one
 * core ships, and core's tests write theirs (test/global-setup.ts). One
 * module for both would let a test run point a running dev server, which
 * reloads on it, at a release its own assets don't have.
 *
 * Everything it reads, it reads here, after the caller took the build's
 * lock (build-lock.ts).
 */
const buildAppCompiler = async (
  assets: string,
  versionModule: string,
  /** Own sources whose declarations are emitted from this text instead. */
  replaced: Readonly<Record<string, string>>
): Promise<void> => {
  // The kit's sources compile on oxc.wasm, as App code does.
  startOxc(await oxcWasmModule());
  const components = appKitEntries();
  const react = [
    ...reactSpecifiers.map((specifier) => ({
      specifier,
      id: reactFamilyId,
    })),
    { specifier: reactServer, id: reactServerId },
  ];
  const router = {
    specifier: routerSpecifier,
    // Its ES module build, as the kit bundles every entry: its exports named.
    id: realPath(fileURLToPath(import.meta.resolve(routerSpecifier))),
  };
  const charts = chartsEntry();
  const iconEntry = { specifier: iconFactory, id: iconFactoryId };
  const kitBuild = await buildKitModules([
    ...react,
    router,
    charts,
    ...components,
    iconEntry,
    ...sdkEntries(),
  ]);
  // The preview kit (spec 19.2.1): the same entries, React's development
  // builds, and React Fast Refresh, which the production kit never has.
  const previewKitBuild = await buildKitModules(
    [
      ...react,
      router,
      charts,
      ...components,
      iconEntry,
      ...sdkEntries([previewRefresh, previewRuntime]),
    ],
    "preview"
  );
  const imports = [
    ...reactImports,
    routerSpecifier,
    chartsSpecifier,
    ...components.map(({ specifier }) => specifier),
    pageSdk,
    appSdk,
  ];
  const stylesheets = collectStylesheets();
  // A page is type-checked against its imports and lucide-react's icons;
  // generated workflow code against its SDK entries too, and an App's
  // server code against the SDK's server side.
  const pageTyped = [...imports, "lucide-react"];
  const typed = [
    ...pageTyped,
    ...generatedWorkflowSdkImports,
    // An App's server code is type-checked against what it and its
    // generated modules import (app-code.ts).
    ...serverSdkImports,
    // And its tests, against the SDK's testing module and vitest's
    // `expect`, which they import as `vitest` (app-code.ts).
    testingSdk,
    testExpect.module,
    // A connector's source, against the SDK's connector entries alone
    // (type-check.ts `connectorTarget`).
    ...connectorSdkEntries,
  ];
  const typeSources = collectTypes(typed);
  const kit: Kit = {
    imports,
    ...(await lucideIcons()),
    stylesheets,
    moduleCandidates: candidatesByEntry(kitBuild.reaches),
    moduleImports: kitBuild.imports,
    previewModuleImports: previewKitBuild.imports,
    components: componentVariants(components),
  };
  const kitJson = JSON.stringify(kit);
  const chunks = await typeChunks(typeSources, typed, replaced);
  // The kit's surface report: a page's imports rolled up on their own, so
  // a change to the server's types alone leaves it as it is, and with no
  // connector in the catalog, which is the release's (and core's tests'
  // own), never the kit's.
  writeFileSync(
    surfaceReportFile,
    surfaceReport(
      await rollUpTypes(
        pageTyped.filter((specifier) => ownModuleOf(specifier) !== undefined),
        { [catalogFile]: connectorCatalogSource(new Map()) }
      ),
      pageTyped,
      typeSources
    )
  );
  const encoder = new TextEncoder();
  const { blob: typesBlob, ...types } = kitTypesOf(
    Object.fromEntries(
      Object.entries(chunks.files).map(([file, text]) => [
        file,
        encoder.encode(text),
      ])
    ),
    chunks.resolved
  );
  const typesIndex = JSON.stringify(types satisfies KitTypesIndex);
  const compiler = await buildCompiler();
  const ultracite = await buildUltracite();
  const bundler = await buildBundler();
  const specReader = await buildSpecReader();
  const checker = await buildChecker();
  // The WebAssembly the builder's esbuild runs, as the package ships it.
  const esbuild = esbuildWasm();
  // oxc's transform and parser, which the compiler's isolate runs, and
  // oxlint's and oxfmt's, which Ultracite's does, as pinned.
  const oxc = await oxcWasm();
  const kitFiles = filesOf(kitBuild);
  const kitPreviewFiles = filesOf(previewKitBuild);
  // The run hosts', App tests' and JSON workflows' isolates share one set:
  // each imports only its own entry of it (imports.ts).
  const workflowSdkModules = modulesOf(
    // Generated code imports one of the App workflows' entries: each once.
    await buildSdkModules([
      ...new Set([...sdkImports, ...generatedWorkflowSdkImports]),
    ])
  );
  const serverSdkModules = modulesOf(await buildSdkModules(serverSdkImports));
  const callRuntime = await buildCallRuntime();
  const hardening = await buildHardening();
  // Everything a build depends on: the compiler, what it knows of the kit,
  // and the kit's and the SDK's modules the App's modules import.
  const version = createHash("sha256")
    .update(compiler)
    .update(kitJson)
    .update(kitFiles.version)
    .update(kitPreviewFiles.version)
    .update(workflowSdkModules.version)
    .update(serverSdkModules.version)
    .update(callRuntime)
    .update(hardening)
    .update(ultracite)
    .update(oxc)
    .update(bundler)
    .update(specReader)
    .update(esbuild)
    .update(checker)
    .update(typesBlob)
    .update(typesIndex)
    .update(tsrsBytes)
    .update(tsrsNotice)
    .digest("hex")
    .slice(0, 16);
  writeRelease(assets, version, {
    [compilerAssets.source]: compiler,
    [compilerAssets.ultracite]: ultracite,
    [compilerAssets.oxcWasm]: oxc,
    [compilerAssets.kit]: kitJson,
    [compilerAssets.kitFiles]: JSON.stringify(kitFiles),
    [compilerAssets.kitPreviewFiles]: JSON.stringify(kitPreviewFiles),
    ...(await withBrotliTwins(kitChunkFiles(kitBuild, previewKitBuild))),
    [compilerAssets.workflowSdkModules]: JSON.stringify(workflowSdkModules),
    [compilerAssets.serverSdkModules]: JSON.stringify(serverSdkModules),
    [compilerAssets.callRuntime]: callRuntime,
    [compilerAssets.hardening]: hardening,
    [compilerAssets.bundler]: bundler,
    [compilerAssets.specReader]: specReader,
    [compilerAssets.esbuildWasm]: esbuild,
    [compilerAssets.checker]: checker,
    [compilerAssets.types]: typesBlob,
    [compilerAssets.typesIndex]: typesIndex,
    [compilerAssets.tsrsWasm]: tsrsBytes,
    [compilerAssets.tsrsNotice]: tsrsNotice,
  });
  // Core imports only the version; the rest it reads from its static
  // assets when it starts a build, so it never loads them otherwise. The
  // version goes last, once its release is in place, and in one step: a
  // dev server that reloads on it finds the whole release. A module that
  // names this version already is left alone, so a build that changes
  // nothing (a test among the kit's sources was edited) reloads nothing.
  if (versionIn(versionModule) !== version) {
    mkdirSync(path.dirname(versionModule), { recursive: true });
    const written = `${versionModule}.${process.pid}.tmp`;
    writeFileSync(written, `export const version = "${version}";\n`);
    renameSync(written, versionModule);
  }
  pruneReleases(assets);
  const kitSize = Object.values(kitBuild.code).join("").length;
  console.info(
    `App compiler ${version}: ${(compiler.length / 1e6).toFixed(1)} MB, Ultracite's lint ${(ultracite.length / 1e6).toFixed(1)} MB, and ${(kitJson.length / 1e6).toFixed(1)} MB of what it knows of the kit; kit ${kitFiles.version}: ${Object.keys(kitBuild.code).length} files, ${(kitSize / 1e6).toFixed(1)} MB`
  );
};

// `node build.ts [assets] [version module] [connector catalog]`: core's
// build runs this with its own static assets directory, core's tests with
// theirs, a version module of their own and a connector catalog of their
// own (test/global-setup.ts), and the dev watcher (watch.ts) as core's
// build does. The catalog is a file of `connector-catalog.gen.ts`'s
// source, whose declarations App code is then checked against in place of
// the runtime's: a release's are always the runtime's own.
// One at a time per assets directory: the lock is taken before any source
// is read and held until the version is written and old releases are gone.
export const assets = posixPath(process.argv[2] ?? path.join(dist, "assets"));
const versionModule = posixPath(process.argv[3] ?? releaseVersionModule);
const testCatalog = process.argv.at(4);
await withBuildLock(compilerLock(assets), "the App compiler", async () => {
  const replaced =
    testCatalog === undefined
      ? {}
      : {
          [catalogFile]: readText(testCatalog),
        };
  await buildAppCompiler(assets, versionModule, replaced);
});

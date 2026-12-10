/**
 * App compiler: builds an App's pages into ES modules and CSS, in a
 * Dynamic Worker of its own. The modules import each other and the kit's
 * modules by flat name (see kit.ts); a page maps those names to the code
 * with an import map.
 *
 * The compiler's code and what it knows of the kit are many times core's
 * size, and most requests never build. They are core's static assets
 * (`compilerAssets`), read when a build starts an isolate; core itself
 * imports only the version.
 */
import { platformLimits } from "@grasp-os/shared/platform-limits";
import type { QuietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase, withNode } from "@grasp-os/shared/runtime";
import { inTurn, sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun, Turns } from "@grasp-os/shared/shared-runs";
import reactDomManifest from "react-dom/package.json" with { type: "json" };
import reactManifest from "react/package.json" with { type: "json" };

import { version } from "#version";

import { brotliTwinPath } from "./brotli.ts";
import type TypeChecker from "./checker.ts";
import type ConnectorBuilder from "./connector-builder.ts";
import { compilerAssets, kitFilePath, kitModule, typesModule } from "./kit.ts";
import type { KitFiles, KitModules } from "./kit.ts";
import type SpecReader from "./spec-reader.ts";
import type UltraciteLinter from "./ultracite-worker.ts";
import type AppCompiler from "./worker.ts";

export { unbrotli } from "./brotli.ts";
export { isDesignRule } from "./diagnostic.ts";
export type { Diagnostic } from "./diagnostic.ts";
export { withTypeCheck } from "./checked-build.ts";
export type { TypeCheckPlan, Unchecked } from "./checked-build.ts";
export { connectorCheckRequest } from "./type-check.ts";
export type {
  PackageTypes,
  PackageTypesRequest,
  TypeCheckRequest,
} from "./type-check.ts";
export type { KitFiles, KitModules } from "./kit.ts";
export { expressionTypeCheck } from "./expression-types.ts";
export type {
  ExpressionScopeTypes,
  ExpressionTypeCheck,
  ExpressionTypeError,
  TypedExpression,
} from "./expression-types.ts";
export type { IndexRead } from "./index-uses.ts";
export type {
  AppCodeBuild,
  CompileTarget,
  IncrementalTarget,
  InspectTarget,
  GeneratedWorkflowBuild,
  PageBuild,
  TargetBuilds,
  TargetInspections,
} from "./worker.ts";
export {
  appCodeFiles,
  appCodeKind,
  appTestFiles,
  generatedModules,
  isAppLayout,
  isAppTestSuite,
  isUnderAppTests,
  serverEntryPath,
  serverEntrySource,
  strayTestFileMessage,
  strayTestFiles,
} from "./app-code.ts";
export {
  appCodeLimitErrors,
  buildFiles,
  importsGenerated,
  isGeneratedPath,
  isLintedCode,
  isPageFile,
  limitErrors,
  sourceCode,
  generatedWorkflowEntry,
  generatedWorkflowErrors,
} from "./inputs.ts";
export {
  appModuleName,
  kitModuleName,
  packageModuleName,
  packageModulePrefix,
  packageModulesFile,
  pageIcons,
  previewRuntime,
  pageRuntime,
  serverRunner,
} from "./kit.ts";
export {
  incrementSchema,
  lintKey,
  lintRecordOf,
  moduleRecordOf,
  pageIncrementKeys,
  pageSources,
} from "./increments.ts";
export type {
  BuildMetrics,
  FreshRecords,
  IncrementalBuild,
  LintRecord,
  ModuleRecord,
} from "./increments.ts";
export { pageRefusals } from "./refusals.ts";
/** Part of every build's cache key: a new compiler or kit builds again. */
export { version as compilerVersion } from "#version";

/** The exact version of each package the kit provides to App pages (`kitPeerPackages`). */
export const kitPeerVersions: Readonly<Record<string, string>> = {
  react: reactManifest.version,
  "react-dom": reactDomManifest.version,
};

/**
 * One of this release's compiler files, from core's static assets. The
 * assets answer unknown paths with the frontend's index.html, so anything
 * but the file's own type means it is missing.
 */
const readCompilerFile = async (
  assets: Fetcher,
  file: string,
  type: string
): Promise<string> => {
  const url = `https://assets${compilerAssets.directory(version)}/${file}`;
  const response = await assets.fetch(url);
  const contentType = response.headers.get("content-type") ?? "";
  if (!(response.ok && contentType.includes(type))) {
    throw new Error(
      `The App compiler's ${file} is not among the static assets: build the compiler into them (packages/compiler/build.ts).`
    );
  }
  return await response.text();
};

/** One of this release's compiler files as bytes, as `readCompilerFile` reads text. */
const readCompilerBytes = async (
  assets: Fetcher,
  file: string,
  type: string
): Promise<ArrayBuffer> => {
  const url = `https://assets${compilerAssets.directory(version)}/${file}`;
  const response = await assets.fetch(url);
  const contentType = response.headers.get("content-type") ?? "";
  if (!(response.ok && contentType.includes(type))) {
    throw new Error(
      `The App compiler's ${file} is not among the static assets: build the compiler into them (packages/compiler/build.ts).`
    );
  }
  return await response.arrayBuffer();
};

const isKitModules = (value: unknown): value is KitModules =>
  typeof value === "object" &&
  value !== null &&
  "version" in value &&
  "modules" in value;

const parseModules = async (
  assets: Fetcher,
  file: string
): Promise<KitModules> => {
  const parsed: unknown = JSON.parse(
    await readCompilerFile(assets, file, "json")
  );
  if (!isKitModules(parsed)) {
    throw new Error(`${file} is not in the expected shape.`);
  }
  return parsed;
};

/** The longest a read of platform code from the assets may take. */
export const platformCodeReadMs = 10_000;

/**
 * A read of platform code from the assets, shared by the builds that ask
 * for it while it runs, by assets binding and then by what is read and
 * its release's version, so builds that start together hold one copy,
 * for as long as a read may take (`sharedRun`), which keeps it past a
 * request cancelled under it. With `keep`, what was read stays for the
 * isolate's life (only a read that worked); without, it goes once read.
 * With `turns`, it runs in turn with the other reads of those (`inTurn`).
 */
const reader = <T>(keep: boolean, turns?: Turns) => {
  const done = new WeakMap<Fetcher, Map<string, T>>();
  const running = new WeakMap<Fetcher, Map<string, SharedRun<T>>>();
  return async (
    assets: Fetcher,
    key: string,
    read: () => Promise<T>
  ): Promise<T> => {
    const reads = done.get(assets) ?? new Map<string, T>();
    const kept = reads.get(key);
    if (kept !== undefined) {
      return kept;
    }
    const reading = running.get(assets) ?? new Map<string, SharedRun<T>>();
    running.set(assets, reading);
    const code = await sharedRun(
      reading,
      key,
      platformCodeReadMs,
      turns === undefined
        ? read
        : async () => await inTurn(turns, platformCodeReadMs, read)
    );
    if (keep) {
      reads.set(key, code);
      done.set(assets, reads);
    }
    return code;
  };
};

/**
 * Loader isolates' code, never kept (`reader`): each is mostly
 * WebAssembly, oxc's 12 MB for the compiler and again for Ultracite,
 * tsrs's 10 MB with 3 MB of the kit's types for the type checker, and
 * esbuild's 13 MB for the connector builder (December 2026), while core's
 * isolate has 128 MB for everything it does, the chat's agent and the
 * connections of the people on it included. Kept for good in every
 * isolate that ever built, they left too little for the rest, and core
 * ran out of memory (staging, November 2026). Only the Loader needs them,
 * to start an isolate: the compiler's stays warm under its App's and
 * release's name (`startAppCompiler`), and the Loader asks for its code
 * only when it isn't, so a warm build reads none of it.
 *
 * A cold check starts the compiler's, the type checker's and Ultracite's
 * isolates together: their reads at once would hold about 40 MB of the
 * 128. So the reads of platform code run one at a time
 * (`platformCodeTurns`): each holds its copy only until the Loader has
 * it, and then the next reads.
 */
const platformCodeTurns: Turns = {};

const workerCodeRead = reader<WorkerLoaderWorkerCode>(false, platformCodeTurns);

/** esbuild's WebAssembly, never kept (`workerCodeRead`). */
const wasmRead = reader<ArrayBuffer>(false);

/**
 * esbuild's WebAssembly, as the connector builder loads it: one read shared
 * by the builds that start at once, as it is the largest file it reads.
 */
const esbuildWasmOf = async (assets: Fetcher): Promise<ArrayBuffer> =>
  await wasmRead(
    assets,
    compilerAssets.esbuildWasm,
    async () =>
      await readCompilerBytes(assets, compilerAssets.esbuildWasm, "wasm")
  );

/**
 * The module sets every App imports, kept (`reader`): every page build
 * picks its closure from them, and they are a few MB each.
 */
const modulesRead = reader<KitModules>(true);

/**
 * A set of modules from the static assets: each is read once per isolate,
 * as every App imports the same set (`reader`); a failed read isn't kept.
 */
const readModules = async (
  assets: Fetcher,
  file: string
): Promise<KitModules> =>
  await modulesRead(assets, file, async () => await parseModules(assets, file));

const isKitFiles = (value: unknown): value is KitFiles =>
  typeof value === "object" &&
  value !== null &&
  "version" in value &&
  "files" in value &&
  "lazy" in value;

/** The kit's files (`KitFiles`), kept (`reader`), as every page build names some. */
const filesRead = reader<KitFiles>(true);

/** A kit's files from the static assets, read once per isolate (`reader`). */
const readFiles = async (assets: Fetcher, file: string): Promise<KitFiles> =>
  await filesRead(assets, file, async () => {
    const parsed: unknown = JSON.parse(
      await readCompilerFile(assets, file, "json")
    );
    if (!isKitFiles(parsed)) {
      throw new Error(`${file} is not in the expected shape.`);
    }
    return parsed;
  });

/** The kit's files, which every App's modules import: one set per release. */
export const kitFiles = async (assets: Fetcher): Promise<KitFiles> =>
  await readFiles(assets, compilerAssets.kitFiles);

/**
 * The preview kit's files (spec 19.2.1), which a chat's preview of a
 * draft loads in place of the kit's: React's development builds and
 * React Fast Refresh. One set per release.
 */
export const kitPreviewFiles = async (assets: Fetcher): Promise<KitFiles> =>
  await readFiles(assets, compilerAssets.kitPreviewFiles);

/** This release's compiler file at `path`, as its static assets answer. */
const releaseFile = async (assets: Fetcher, path: string): Promise<Response> =>
  await assets.fetch(
    `https://assets${compilerAssets.directory(version)}/${path}`
  );

/**
 * The code of the kit's file `file` (`KitFiles`), either kit's, as this
 * release has it among the static assets; undefined when it has no such
 * file (another release's).
 */
export const kitFileCode = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | undefined> => {
  const response = await releaseFile(assets, kitFilePath(file));
  const contentType = response.headers.get("content-type") ?? "";
  if (!(response.ok && contentType.includes("javascript"))) {
    await response.body?.cancel();
    return undefined;
  }
  return await response.arrayBuffer();
};

/**
 * The kit's file `file` as the release compressed it with Brotli
 * (brotli.ts), beside its code: null when the release has none, which the
 * static assets answer with the frontend's page, as HTML, or a 404;
 * undefined when they failed to answer. Its extension names no type, so
 * it is served with none (Wrangler's) or as `application/octet-stream`
 * (the admin's upload, on-prem's assets Worker): core checks its bytes
 * before it serves them.
 */
export const kitFileBrotli = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | null | undefined> => {
  const response = await releaseFile(assets, brotliTwinPath(kitFilePath(file)));
  const contentType = response.headers.get("content-type") ?? "";
  if (response.ok && !contentType.startsWith("text/html")) {
    return await response.arrayBuffer();
  }
  await response.body?.cancel();
  return response.ok || response.status === 404 ? null : undefined;
};

/**
 * The SDK's modules the isolates core runs outside the pages load (a
 * sealed run's, a JSON workflow's generated module's, an App's tests'):
 * one set per release.
 */
export const workflowSdkModules = async (
  assets: Fetcher
): Promise<KitModules> =>
  await readModules(assets, compilerAssets.workflowSdkModules);

/**
 * The SDK modules an App's server isolate loads (`serverSdkImports`),
 * which a sealed release carries: one set per release.
 */
export const serverSdkModules = async (assets: Fetcher): Promise<KitModules> =>
  await readModules(assets, compilerAssets.serverSdkModules);

/** The call runtime's and the hardening's modules, kept (`reader`): read by every cold App isolate. */
const textRead = reader<string>(true);

/**
 * The call runtime (`compilerAssets.callRuntime`), one module's source:
 * what core adds to every isolate of an App's server functions, its
 * reading of what App code answers included. It is of this release, so
 * `compilerVersion` names it.
 */
export const callRuntimeSource = async (assets: Fetcher): Promise<string> =>
  await textRead(
    assets,
    compilerAssets.callRuntime,
    async () =>
      await readCompilerFile(assets, compilerAssets.callRuntime, "javascript")
  );

/**
 * The hardening module (`compilerAssets.hardening`), one module's source:
 * what every isolate of an App's server functions loads first, to freeze
 * JavaScript's built-ins once the App has loaded. Of this release, as the
 * call runtime is.
 */
export const hardeningSource = async (assets: Fetcher): Promise<string> =>
  await textRead(
    assets,
    compilerAssets.hardening,
    async () =>
      await readCompilerFile(assets, compilerAssets.hardening, "javascript")
  );

/**
 * How the compiler's isolate runs: no bindings, no importable env, no
 * network (`globalOutbound: null` and no subrequests), and at most one
 * build task's CPU per call (spec 18.1, `compilerTaskCpuMs`: 60 s), many
 * times what a large App takes. `nodejs_compat` is for TanStack's route
 * generator, which crawls the pages in `node:fs` (route-tree.ts).
 */
export const isolateSettings = {
  ...isolateBase,
  compatibilityFlags: withNode(isolateBase.compatibilityFlags),
  env: {},
  globalOutbound: null,
  limits: { cpuMs: platformLimits.compilerTaskCpuMs, subRequests: 0 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/**
 * The Loader a warm program is kept in: core's `LOADER` through
 * `quietLoader`, whose `kept` names each isolate by these names, which
 * carry the release's content hash (`version`), and by a digest of the
 * settings and the wrapper it hands the Loader.
 */
export type KeptLoader = Pick<
  QuietLoader<WorkerLoaderWorkerCode, WorkerStub>,
  "kept"
>;

/** The compiler's isolate as a Loader takes it, its code read from the assets. */
const compilerWorker = async (
  assets: Fetcher
): Promise<WorkerLoaderWorkerCode> =>
  await workerCodeRead(assets, `compiler:${version}`, async () => {
    const [source, kitJson, wasm] = await Promise.all([
      readCompilerFile(assets, compilerAssets.source, "javascript"),
      readCompilerFile(assets, compilerAssets.kit, "json"),
      readCompilerBytes(assets, compilerAssets.oxcWasm, "wasm"),
    ]);
    const kit: unknown = JSON.parse(kitJson);
    return {
      ...isolateSettings,
      mainModule: "compiler.js",
      modules: {
        "compiler.js": source,
        [kitModule]: { json: kit },
        // Compiled as the isolate loads; the isolate itself can't.
        [compilerAssets.oxcWasm]: { wasm },
      },
    };
  });

/**
 * The name of `whose` warm compiler isolate: the App's (or independent
 * workflow's) ID and the release's compiler version, never anything of its
 * code; with no `whose`, the release's one isolate every App's builds
 * share. Each unique name is a Dynamic Worker billed per day, and workerd
 * keeps a named isolate for as long as the process runs: a name per build,
 * or per version of an App's code, would start and keep one compiler for
 * every build ever made.
 */
export const appCompilerName = (whose?: string): string =>
  whose === undefined ? `compiler:${version}` : `compiler:${version}:${whose}`;

/**
 * The compiler, warm in a named isolate with its code read from core's
 * static assets: a build doesn't load the compiler and the kit again, so a
 * change to an App shows at once. With `whose` (on Cloudflare), there is
 * one isolate per App and release, which keeps Apps apart: the isolate's
 * limits, and a recycle or a kill at them, are that App's builds' alone,
 * never another App's. Without it (off Cloudflare), every App's builds
 * share one: workerd never unloads a named isolate while the process
 * runs, so one per App would keep a compiler for every App ever built.
 * The compiler parses and transforms App code but never runs it, and the
 * isolate has no bindings, no network and no subrequests
 * (`isolateSettings`). Shared by several builds, its limits are theirs
 * together: a stop at them may be another build's doing
 * (`loadAppCompiler`).
 */
export const startAppCompiler = (
  loader: KeptLoader,
  assets: Fetcher,
  /**
   * Whose builds it runs alone: the App's, or an independent workflow's,
   * ID. Omitted, every App's builds share it.
   */
  whose?: string
): Service<AppCompiler> =>
  loader
    .kept(
      appCompilerName(whose),
      version,
      isolateSettings,
      async () => await compilerWorker(assets)
    )
    .getEntrypoint<AppCompiler>();

/**
 * The compiler in a fresh isolate of its own, for one build: what a stop
 * at its limits says is that build's alone, as it is in the shared one
 * only when nothing else compiled beside it.
 */
export const loadAppCompiler = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<AppCompiler>> =>
  loader.load(await compilerWorker(assets)).getEntrypoint<AppCompiler>();

/**
 * The App compiler's or the connector builder's code as bytes, for the
 * on-prem sandbox host, which loads it in a process of its own
 * (apps/core/src/platform-sandbox.ts): its modules, whether it needs
 * `nodejs_compat`, and the CPU time a call may use, as `isolateSettings`
 * and `connectorBuilderSettings` give them a Loader isolate.
 */
export interface PlatformCode {
  mainModule: string;
  modules: Record<
    string,
    { type: "js" | "json" | "wasm" | "data"; bytes: Uint8Array }
  >;
  nodejsCompat: boolean;
  cpuMs: number;
}

/**
 * The sandbox host's platform code, read once per isolate (`reader`):
 * on-prem, where core hands a program to each sandbox process that keeps
 * it loaded, on that process's first call of it.
 */
const platformCodeRead = reader<PlatformCode>(true, platformCodeTurns);

/**
 * The App compiler's code, read from core's static assets once per
 * isolate (`platformCodeRead`): a sandbox host loads it once per process
 * it keeps for the compiler. The kit goes as its JSON text, which core
 * never parses.
 */
export const appCompilerCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCodeRead(assets, `compiler:${version}`, async () => {
    const [source, kit, wasm] = await Promise.all([
      readCompilerBytes(assets, compilerAssets.source, "javascript"),
      readCompilerBytes(assets, compilerAssets.kit, "json"),
      readCompilerBytes(assets, compilerAssets.oxcWasm, "wasm"),
    ]);
    return {
      mainModule: "compiler.js",
      modules: {
        "compiler.js": { type: "js", bytes: new Uint8Array(source) },
        [kitModule]: { type: "json", bytes: new Uint8Array(kit) },
        [compilerAssets.oxcWasm]: { type: "wasm", bytes: new Uint8Array(wasm) },
      },
      nodejsCompat: true,
      cpuMs: isolateSettings.limits.cpuMs,
    };
  });

/**
 * How the type checker's isolate runs: no bindings, no importable env, no
 * network, no Node.js compatibility, and at most one build task's CPU per
 * call (spec 18.1, `compilerTaskCpuMs`), as the compiler's.
 */
export const checkerSettings = {
  ...isolateBase,
  env: {},
  globalOutbound: null,
  limits: { cpuMs: platformLimits.compilerTaskCpuMs, subRequests: 0 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/**
 * The name the type checker's isolate has in the Loader: its release's
 * version and nothing else, never an App's ID or code, so every App's
 * checks share one isolate (a Dynamic Worker is billed per name a day,
 * and an unnamed one is a new name each time). It is safe to share: tsrs
 * keeps nothing between checks (checker.ts), and the isolate has no
 * bindings and no network.
 */
export const typeCheckerName = `check:${version}`;

/** The type checker's code as a Loader takes it, read from the assets. */
const typeCheckerWorker = async (
  assets: Fetcher
): Promise<WorkerLoaderWorkerCode> =>
  await workerCodeRead(assets, typeCheckerName, async () => {
    const [source, types, typesIndex, wasm] = await Promise.all([
      readCompilerFile(assets, compilerAssets.checker, "javascript"),
      readCompilerBytes(assets, compilerAssets.types, "octet-stream"),
      readCompilerFile(assets, compilerAssets.typesIndex, "json"),
      readCompilerBytes(assets, compilerAssets.tsrsWasm, "wasm"),
    ]);
    const index: unknown = JSON.parse(typesIndex);
    return {
      ...checkerSettings,
      mainModule: compilerAssets.checker,
      modules: {
        [compilerAssets.checker]: source,
        // Its bytes as they are: the isolate reads each kit file from them.
        [compilerAssets.types]: { data: types },
        [typesModule]: { json: index },
        // Compiled as the isolate loads; the isolate itself can't.
        [compilerAssets.tsrsWasm]: { wasm },
      },
    };
  });

/**
 * The type checker (src/checker.ts), in the one isolate of its release
 * (`typeCheckerName`), its code read from core's static assets only when
 * the Loader has no isolate of that name warm.
 */
export const startTypeChecker = (
  loader: KeptLoader,
  assets: Fetcher
): Service<TypeChecker> =>
  loader
    .kept(
      typeCheckerName,
      version,
      checkerSettings,
      async () => await typeCheckerWorker(assets)
    )
    .getEntrypoint<TypeChecker>();

/**
 * The type checker in a fresh, unnamed isolate of its own, for one check
 * stopped in the shared one (`startTypeChecker`): what a stop there says
 * is that check's alone, never another App's beside it. Only ever after
 * a stop, as an unnamed isolate is a new Dynamic Worker each time.
 */
export const loadTypeChecker = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<TypeChecker>> =>
  loader.load(await typeCheckerWorker(assets)).getEntrypoint<TypeChecker>();

/**
 * The type checker's code, for the on-prem sandbox host, as
 * `appCompilerCode` gives the compiler's.
 */
export const typeCheckerCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCodeRead(assets, typeCheckerName, async () => {
    const [source, types, typesIndex, wasm] = await Promise.all([
      readCompilerBytes(assets, compilerAssets.checker, "javascript"),
      readCompilerBytes(assets, compilerAssets.types, "octet-stream"),
      readCompilerBytes(assets, compilerAssets.typesIndex, "json"),
      readCompilerBytes(assets, compilerAssets.tsrsWasm, "wasm"),
    ]);
    return {
      mainModule: compilerAssets.checker,
      modules: {
        [compilerAssets.checker]: { type: "js", bytes: new Uint8Array(source) },
        [compilerAssets.types]: { type: "data", bytes: new Uint8Array(types) },
        [typesModule]: { type: "json", bytes: new Uint8Array(typesIndex) },
        [compilerAssets.tsrsWasm]: {
          type: "wasm",
          bytes: new Uint8Array(wasm),
        },
      },
      nodejsCompat: false,
      cpuMs: checkerSettings.limits.cpuMs,
    };
  });

/**
 * How the connector builder's isolate runs: no bindings, no importable
 * env, no network (`globalOutbound: null` and no subrequests), no Node.js
 * compatibility (`isolateBase`), and at most one build task's CPU per call
 * (spec 18.1, `compilerTaskCpuMs`: 60 s), as the compiler's.
 */
export const connectorBuilderSettings = {
  ...isolateBase,
  env: {},
  globalOutbound: null,
  limits: { cpuMs: platformLimits.compilerTaskCpuMs, subRequests: 0 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/**
 * The connector builder (src/connector-builder.ts) in a fresh isolate of
 * its own, with its code read from core's static assets: one per build,
 * so nothing one connector's files leave in memory is there for the next.
 * It builds the files it is handed and runs none of them.
 */
export const startConnectorBuilder = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<ConnectorBuilder>> => {
  const code = await workerCodeRead(
    assets,
    `connector-builder:${version}`,
    async () => {
      const [source, wasm] = await Promise.all([
        readCompilerFile(assets, compilerAssets.connectorBuilder, "javascript"),
        esbuildWasmOf(assets),
      ]);
      return {
        ...connectorBuilderSettings,
        mainModule: compilerAssets.connectorBuilder,
        modules: {
          [compilerAssets.connectorBuilder]: source,
          // Compiled as the isolate loads; the isolate itself can't.
          "esbuild.wasm": { wasm },
        },
      };
    }
  );
  return loader.load(code).getEntrypoint<ConnectorBuilder>();
};

/**
 * The connector builder's code, for the on-prem sandbox host as
 * `appCompilerCode` gives the compiler's: esbuild's WebAssembly goes
 * as its bytes, which the sandbox host compiles as it loads the isolate.
 */
export const connectorBuilderCode = async (
  assets: Fetcher
): Promise<PlatformCode> =>
  await platformCodeRead(assets, `connector-builder:${version}`, async () => {
    const [source, wasm] = await Promise.all([
      readCompilerBytes(assets, compilerAssets.connectorBuilder, "javascript"),
      esbuildWasmOf(assets),
    ]);
    return {
      mainModule: compilerAssets.connectorBuilder,
      modules: {
        [compilerAssets.connectorBuilder]: {
          type: "js",
          bytes: new Uint8Array(source),
        },
        "esbuild.wasm": { type: "wasm", bytes: new Uint8Array(wasm) },
      },
      nodejsCompat: false,
      cpuMs: connectorBuilderSettings.limits.cpuMs,
    };
  });

/**
 * The spec reader (src/spec-reader.ts) in a fresh isolate of its own, as
 * the connector builder's runs (`connectorBuilderSettings`), with its code
 * read from core's static assets: one per read, so nothing one
 * vendor's spec leaves in memory is there for the next. It reads the
 * spec it is handed and runs nothing of it.
 */
export const startSpecReader = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<SpecReader>> => {
  const code = await workerCodeRead(
    assets,
    `spec-reader:${version}`,
    async () => ({
      ...connectorBuilderSettings,
      mainModule: compilerAssets.specReader,
      modules: {
        [compilerAssets.specReader]: await readCompilerFile(
          assets,
          compilerAssets.specReader,
          "javascript"
        ),
      },
    })
  );
  return loader.load(code).getEntrypoint<SpecReader>();
};

/**
 * The spec reader's code, for the on-prem sandbox host as
 * `appCompilerCode` gives the compiler's.
 */
export const specReaderCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCodeRead(assets, `spec-reader:${version}`, async () => {
    const source = await readCompilerBytes(
      assets,
      compilerAssets.specReader,
      "javascript"
    );
    return {
      mainModule: compilerAssets.specReader,
      modules: {
        [compilerAssets.specReader]: {
          type: "js",
          bytes: new Uint8Array(source),
        },
      },
      nodejsCompat: false,
      cpuMs: connectorBuilderSettings.limits.cpuMs,
    };
  });

/**
 * Ultracite's lint and format (src/ultracite-worker.ts) in an isolate as
 * the compiler's runs (`isolateSettings`), its code read from the assets
 * only to start the isolate and never kept (`workerCodeRead`): a build,
 * or a core isolate that never lints, reads none of it.
 */
const ultraciteWorker = async (
  assets: Fetcher
): Promise<WorkerLoaderWorkerCode> =>
  await workerCodeRead(assets, `ultracite:${version}`, async () => {
    const [source, wasm] = await Promise.all([
      readCompilerFile(assets, compilerAssets.ultracite, "javascript"),
      readCompilerBytes(assets, compilerAssets.oxcWasm, "wasm"),
    ]);
    return {
      ...isolateSettings,
      mainModule: compilerAssets.ultracite,
      modules: {
        [compilerAssets.ultracite]: source,
        // Compiled as the isolate loads; the isolate itself can't.
        [compilerAssets.oxcWasm]: { wasm },
      },
    };
  });

/**
 * Ultracite's lint, in one isolate per release that every App's writes
 * and checks share, kept warm as the compiler's is (`startAppCompiler`),
 * and as safe to share: it parses App code and never runs it. Apart from
 * the compiler's, so a lint never shares a build's limits.
 */
export const startUltracite = (
  loader: KeptLoader,
  assets: Fetcher
): Service<UltraciteLinter> =>
  loader
    .kept(
      `ultracite:${version}`,
      version,
      isolateSettings,
      async () => await ultraciteWorker(assets)
    )
    .getEntrypoint<UltraciteLinter>();

/** Ultracite's lint in a fresh isolate of its own, as `loadAppCompiler` the compiler. */
export const loadUltracite = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<UltraciteLinter>> =>
  loader.load(await ultraciteWorker(assets)).getEntrypoint<UltraciteLinter>();

/** Ultracite's lint's code, for the on-prem sandbox host, as `appCompilerCode` gives the compiler's. */
export const ultraciteCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCodeRead(assets, `ultracite:${version}`, async () => {
    const [source, wasm] = await Promise.all([
      readCompilerBytes(assets, compilerAssets.ultracite, "javascript"),
      readCompilerBytes(assets, compilerAssets.oxcWasm, "wasm"),
    ]);
    return {
      mainModule: compilerAssets.ultracite,
      modules: {
        [compilerAssets.ultracite]: {
          type: "js",
          bytes: new Uint8Array(source),
        },
        [compilerAssets.oxcWasm]: { type: "wasm", bytes: new Uint8Array(wasm) },
      },
      nodejsCompat: true,
      cpuMs: isolateSettings.limits.cpuMs,
    };
  });

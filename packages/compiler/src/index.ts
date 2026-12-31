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
import { hasNodeModules } from "@grasp-os/shared/quiet-isolate";
import type { QuietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase, withNode } from "@grasp-os/shared/runtime";
import { inTurn, sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun, Turns } from "@grasp-os/shared/shared-runs";
import reactDomManifest from "react-dom/package.json" with { type: "json" };
import reactManifest from "react/package.json" with { type: "json" };

import { version } from "#version";

import { brotliTwinPath } from "./brotli.ts";
import type Bundler from "./bundler.ts";
import type TypeChecker from "./checker.ts";
import { compilerAssets, kitFilePath, kitModule, typesModule } from "./kit.ts";
import type { KitFiles, KitModules } from "./kit.ts";
import type SpecReader from "./spec-reader.ts";
import type UltraciteLinter from "./ultracite-worker.ts";
import type AppCompiler from "./worker.ts";

export { unbrotli } from "./brotli.ts";
export { isDesignRule } from "./page-rules.ts";
export type { Diagnostic } from "./diagnostic.ts";
export { withTypeCheck } from "./checked-build.ts";
export type { Unchecked } from "./checked-build.ts";
export { connectorCheckRequest } from "./type-check.ts";
export type { PackageTypesRequest, TypeCheckRequest } from "./type-check.ts";
export type { KitFiles, KitModules } from "./kit.ts";
export { expressionTypeCheck } from "./expression-types.ts";
export type {
  ExpressionScopeTypes,
  ExpressionTypeCheck,
  TypedExpression,
} from "./expression-types.ts";
export type { IndexRead } from "./server-reads.ts";
export type {
  AppCodeBuild,
  CompileTarget,
  InspectTarget,
  GeneratedWorkflowBuild,
  PageBuild,
} from "./worker.ts";
export {
  appCodeFiles,
  appCodeKind,
  appTestFiles,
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
  packageModulesFile,
  pageIcons,
  previewRuntime,
  pageRuntime,
  serverRunner,
} from "./kit.ts";
export {
  lintKey,
  lintRecordOf,
  moduleRecordOf,
  pageIncrementKeys,
} from "./increments.ts";
export type { BuildMetrics, IncrementalBuild } from "./increments.ts";
/** Part of every build's cache key: a new compiler or kit builds again. */
export { version as compilerVersion } from "#version";

/** The exact version of each package the kit provides to App pages (`kitPeerPackages`). */
export const kitPeerVersions: Readonly<Record<string, string>> = {
  react: reactManifest.version,
  "react-dom": reactDomManifest.version,
};

/** Where this release's compiler file `file` is among core's static assets. */
const assetUrl = (file: string): string =>
  `https://assets${compilerAssets.directory(version)}/${file}`;

/**
 * One of this release's compiler files, from core's static assets. The
 * assets answer unknown paths with the frontend's index.html, so anything
 * but the file's own type means it is missing.
 */
const fetchCompilerFile = async (
  assets: Fetcher,
  file: string,
  type: string
): Promise<Response> => {
  const response = await assets.fetch(assetUrl(file));
  const contentType = response.headers.get("content-type") ?? "";
  if (!(response.ok && contentType.includes(type))) {
    throw new Error(
      `The App compiler's ${file} is not among the static assets: build the compiler into them (packages/compiler/build.ts).`
    );
  }
  return response;
};

/** One of this release's compiler files as text (`fetchCompilerFile`). */
const readText = async (
  assets: Fetcher,
  file: string,
  type: string
): Promise<string> => {
  const response = await fetchCompilerFile(assets, file, type);
  return await response.text();
};

/** One of this release's compiler files as bytes (`fetchCompilerFile`). */
const readBytes = async (
  assets: Fetcher,
  file: string,
  type: string
): Promise<ArrayBuffer> => {
  const response = await fetchCompilerFile(assets, file, type);
  return await response.arrayBuffer();
};

/** One of this release's compiler files that is JSON, checked to have `keys`. */
const readJsonFile = async <T extends object>(
  assets: Fetcher,
  file: string,
  keys: readonly (keyof T & string)[]
): Promise<T> => {
  const parsed: unknown = JSON.parse(await readText(assets, file, "json"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !keys.every((key) => key in parsed)
  ) {
    throw new Error(`${file} is not in the expected shape.`);
  }
  // SAFETY: an object with every key `T` is read by, checked just above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return parsed as T;
};

/** The longest a read of platform code from the assets may take. */
export const platformCodeReadMs = 10_000;

/**
 * A read of platform code from the assets, shared by the builds that ask
 * for it while it runs, by assets binding and then by what is read and
 * its release's version, so builds that start together hold one copy,
 * for as long as a read may take (`sharedRun`), which keeps it past a
 * request cancelled under it. With `cache`, what was read stays for the
 * isolate's life (only a read that worked); without, it goes once read.
 * With `turns`, it runs in turn with the other reads of those (`inTurn`).
 */
const reader = <T>(cache: boolean, turns?: Turns) => {
  const cached = new WeakMap<Fetcher, Map<string, T>>();
  const running = new WeakMap<Fetcher, Map<string, SharedRun<T>>>();
  return async (
    assets: Fetcher,
    key: string,
    read: () => Promise<T>
  ): Promise<T> => {
    const reads = cached.get(assets) ?? new Map<string, T>();
    const hit = reads.get(key);
    if (hit !== undefined) {
      return hit;
    }
    const inFlight = running.get(assets) ?? new Map<string, SharedRun<T>>();
    running.set(assets, inFlight);
    const code = await sharedRun(
      inFlight,
      key,
      platformCodeReadMs,
      turns === undefined
        ? read
        : async () => await inTurn(turns, platformCodeReadMs, read)
    );
    if (cache) {
      reads.set(key, code);
      cached.set(assets, reads);
    }
    return code;
  };
};

/**
 * Loader isolates' code, never cached (`reader`): each is mostly
 * WebAssembly, oxc's 12 MB for the compiler and again for Ultracite,
 * tsrs's 10 MB with 3 MB of the kit's types for the type checker, and
 * esbuild's 13 MB for the bundler (December 2026), while core's
 * isolate has 128 MB for everything it does, the chat's agent and the
 * connections of the people on it included. Kept for good in every
 * isolate that ever built, they left too little for the rest, and core
 * ran out of memory (staging, November 2026). Only the Loader needs them,
 * to start an isolate: the compiler's stays warm under its release's name
 * (`startAppCompiler`), and the Loader asks for its code only when it
 * isn't, so a warm build reads none of it.
 *
 * A cold check starts the compiler's, the type checker's and Ultracite's
 * isolates together: their reads at once would hold about 40 MB of the
 * 128. So the reads of platform code run one at a time
 * (`platformCodeTurns`): each holds its copy only until the Loader has
 * it, and then the next reads.
 */
const platformCodeTurns: Turns = {};

const workerCodeRead = reader<WorkerLoaderWorkerCode>(false, platformCodeTurns);

/** esbuild's WebAssembly, never cached (`workerCodeRead`). */
const wasmRead = reader<ArrayBuffer>(false);

/**
 * esbuild's WebAssembly, as the bundler loads it: one read shared
 * by the builds that start at once, as it is the largest file it reads.
 */
const esbuildWasmOf = async (assets: Fetcher): Promise<ArrayBuffer> =>
  await wasmRead(
    assets,
    compilerAssets.esbuildWasm,
    async () => await readBytes(assets, compilerAssets.esbuildWasm, "wasm")
  );

/**
 * The module sets every App imports, cached (`reader`): every page build
 * picks its closure from them, and they are a few MB each.
 */
const modulesRead = reader<KitModules>(true);

/**
 * A set of modules from the static assets: each is read once per isolate,
 * as every App imports the same set (`reader`); a failed read isn't cached.
 */
const readModules = async (
  assets: Fetcher,
  file: string
): Promise<KitModules> =>
  await modulesRead(
    assets,
    file,
    async () =>
      await readJsonFile<KitModules>(assets, file, ["version", "modules"])
  );

/** The kit's files (`KitFiles`), cached (`reader`), as every page build names some. */
const filesRead = reader<KitFiles>(true);

/** A kit's files from the static assets, read once per isolate (`reader`). */
const readFiles = async (assets: Fetcher, file: string): Promise<KitFiles> =>
  await filesRead(
    assets,
    file,
    async () =>
      await readJsonFile<KitFiles>(assets, file, ["version", "files", "lazy"])
  );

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

/**
 * The code of the kit's file `file` (`KitFiles`), either kit's, as this
 * release has it among the static assets; undefined when it has no such
 * file (another release's).
 */
export const kitFileCode = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | undefined> => {
  const response = await assets.fetch(assetUrl(kitFilePath(file)));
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
  const response = await assets.fetch(
    assetUrl(brotliTwinPath(kitFilePath(file)))
  );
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

/** The call runtime's and the hardening's modules, cached (`reader`): read by every cold App isolate. */
const textRead = reader<string>(true);

/** One of this release's compiler files that is a module's source, cached (`textRead`). */
const readModuleSource = async (
  assets: Fetcher,
  file: string
): Promise<string> =>
  await textRead(
    assets,
    file,
    async () => await readText(assets, file, "javascript")
  );

/**
 * The call runtime (`compilerAssets.callRuntime`), one module's source:
 * what core adds to every isolate of an App's server functions, its
 * reading of what App code answers included. It is of this release, so
 * `compilerVersion` names it.
 */
export const callRuntimeSource = async (assets: Fetcher): Promise<string> =>
  await readModuleSource(assets, compilerAssets.callRuntime);

/**
 * The hardening module (`compilerAssets.hardening`), one module's source:
 * what every isolate of an App's server functions loads first, to freeze
 * JavaScript's built-ins once the App has loaded. Of this release, as the
 * call runtime is.
 */
export const hardeningSource = async (assets: Fetcher): Promise<string> =>
  await readModuleSource(assets, compilerAssets.hardening);

/**
 * How the type checker's isolate runs: no bindings, no importable env, no
 * network (`globalOutbound: null` and no subrequests), no Node.js
 * compatibility (`isolateBase`), and at most one build task's CPU per call
 * (spec 18.1, `compilerTaskCpuMs`: 60 s), many times what a large App
 * takes.
 */
export const checkerSettings = {
  ...isolateBase,
  env: {},
  globalOutbound: null,
  limits: { cpuMs: platformLimits.compilerTaskCpuMs, subRequests: 0 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/** How the bundler's and the spec reader's isolates run: as the type checker's. */
export const bundlerSettings = checkerSettings;

/**
 * How the compiler's and Ultracite's isolates run: as the type checker's,
 * with `nodejs_compat` for TanStack's route generator, which crawls the
 * pages in `node:fs` (route-tree.ts).
 */
export const isolateSettings = {
  ...checkerSettings,
  compatibilityFlags: withNode(isolateBase.compatibilityFlags),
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

/**
 * The name the compiler's isolate has in the Loader: its release's
 * version and nothing else, never an App's ID or code, so every App's
 * builds share one isolate, as the type checker's checks do
 * (`typeCheckerName`). Each unique name is a Dynamic Worker billed per
 * day, and workerd keeps a named isolate for as long as the process runs:
 * a name per App, per build or per version of an App's code would start
 * and keep a compiler for each.
 */
export const appCompilerName = `compiler:${version}`;

/**
 * The name the type checker's isolate has in the Loader: its release's
 * version and nothing else, never an App's ID or code, so every App's
 * checks share one isolate (a Dynamic Worker is billed per name a day,
 * and an unnamed one is a new name each time). It is safe to share: tsrs
 * keeps nothing between checks (checker.ts), and the isolate has no
 * bindings and no network.
 */
export const typeCheckerName = `check:${version}`;

/**
 * The App compiler's or the bundler's code as bytes, for the
 * on-prem sandbox host, which loads it in a process of its own
 * (apps/core/src/sandbox/platform-sandbox.ts): its modules, whether it needs
 * `nodejs_compat`, and the CPU time a call may use, as `isolateSettings`
 * and `bundlerSettings` give them a Loader isolate.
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

type ModuleType = PlatformCode["modules"][string]["type"];

/** A module of a platform program: the compiler file it is read from. */
interface ProgramModule {
  /** Its name in the isolate. */
  name: string;
  file: string;
  type: ModuleType;
  /** What the static assets serve `file` as. */
  contentType: string;
}

/** A platform program: its name, settings, and modules, the first its main module. */
interface Program {
  name: string;
  settings: typeof isolateSettings | typeof checkerSettings;
  modules: readonly [ProgramModule, ...ProgramModule[]];
}

const jsModule = (file: string): ProgramModule => ({
  name: file,
  file,
  type: "js",
  contentType: "javascript",
});

const wasmModule = (file: string): ProgramModule => ({
  name: file,
  file,
  type: "wasm",
  contentType: "wasm",
});

/**
 * Each platform program core starts, and what it is read from. Every
 * WebAssembly module is compiled as the isolate loads, as the isolate
 * itself can't compile one.
 */
const programs = {
  /** The App compiler (src/worker.ts). */
  compiler: {
    name: appCompilerName,
    settings: isolateSettings,
    modules: [
      { ...jsModule(compilerAssets.source), name: "compiler.js" },
      {
        name: kitModule,
        file: compilerAssets.kit,
        type: "json",
        contentType: "json",
      },
      wasmModule(compilerAssets.oxcWasm),
    ],
  },
  /** The type checker (src/checker.ts). */
  typeChecker: {
    name: typeCheckerName,
    settings: checkerSettings,
    modules: [
      jsModule(compilerAssets.checker),
      // Its bytes as they are: the isolate reads each kit file from them.
      {
        name: compilerAssets.types,
        file: compilerAssets.types,
        type: "data",
        contentType: "octet-stream",
      },
      {
        name: typesModule,
        file: compilerAssets.typesIndex,
        type: "json",
        contentType: "json",
      },
      wasmModule(compilerAssets.tsrsWasm),
    ],
  },
  /** The bundler (src/bundler.ts). */
  bundler: {
    name: `bundler:${version}`,
    settings: bundlerSettings,
    modules: [
      jsModule(compilerAssets.bundler),
      wasmModule(compilerAssets.esbuildWasm),
    ],
  },
  /** The spec reader (src/spec-reader.ts). */
  specReader: {
    name: `spec-reader:${version}`,
    settings: bundlerSettings,
    modules: [jsModule(compilerAssets.specReader)],
  },
  /** Ultracite's lint and format (src/ultracite-worker.ts). */
  ultracite: {
    name: `ultracite:${version}`,
    settings: isolateSettings,
    modules: [
      jsModule(compilerAssets.ultracite),
      wasmModule(compilerAssets.oxcWasm),
    ],
  },
} as const satisfies Record<string, Program>;

/** A program module's bytes: esbuild's through its shared read (`esbuildWasmOf`). */
const moduleBytes = async (
  assets: Fetcher,
  { file, contentType }: ProgramModule
): Promise<ArrayBuffer> =>
  file === compilerAssets.esbuildWasm
    ? await esbuildWasmOf(assets)
    : await readBytes(assets, file, contentType);

/** A program module as a Loader takes it. */
const loaderModule = async (
  assets: Fetcher,
  module: ProgramModule
): Promise<WorkerLoaderModule | string> => {
  switch (module.type) {
    case "js": {
      return await readText(assets, module.file, module.contentType);
    }
    case "json": {
      const json: unknown = JSON.parse(
        await readText(assets, module.file, module.contentType)
      );
      return { json };
    }
    case "wasm": {
      return { wasm: await moduleBytes(assets, module) };
    }
    case "data": {
      return { data: await moduleBytes(assets, module) };
    }
    default: {
      throw new Error(`No module type ${JSON.stringify(module.type)}.`);
    }
  }
};

/** A program's code as a Loader takes it, read from the assets (`workerCodeRead`). */
const workerCode = async (
  assets: Fetcher,
  { name, settings, modules }: Program
): Promise<WorkerLoaderWorkerCode> =>
  await workerCodeRead(assets, name, async () => ({
    ...settings,
    mainModule: modules[0].name,
    modules: Object.fromEntries(
      await Promise.all(
        modules.map(
          async (module) =>
            [module.name, await loaderModule(assets, module)] as const
        )
      )
    ),
  }));

/**
 * The sandbox host's platform code, read once per isolate (`reader`):
 * on-prem, where core hands a program to each sandbox process that keeps
 * it loaded, on that process's first call of it.
 */
const platformCodeRead = reader<PlatformCode>(true, platformCodeTurns);

/**
 * A program's code as bytes, for the on-prem sandbox host, read from
 * core's static assets once per isolate (`platformCodeRead`): a sandbox
 * host loads it once per process it keeps for the program. JSON goes as
 * its text, which core never parses.
 */
const platformCode = async (
  assets: Fetcher,
  { name, settings, modules }: Program
): Promise<PlatformCode> =>
  await platformCodeRead(assets, name, async () => ({
    mainModule: modules[0].name,
    modules: Object.fromEntries(
      await Promise.all(
        modules.map(
          async (module) =>
            [
              module.name,
              {
                type: module.type,
                bytes: new Uint8Array(await moduleBytes(assets, module)),
              },
            ] as const
        )
      )
    ),
    nodejsCompat: hasNodeModules(settings),
    cpuMs: settings.limits.cpuMs,
  }));

/**
 * The compiler, warm in the one isolate of its release
 * (`appCompilerName`) with its code read from core's static assets: a
 * build doesn't load the compiler and the kit again, so a change to an
 * App shows at once. It is safe to share: the compiler parses and
 * transforms App code but never runs it; the isolate has no bindings, no
 * network and no subrequests (`isolateSettings`); and what its module
 * state keeps between builds is the release's own or keyed by content
 * alone (oxc's instance; Tailwind's readings of class names, classes.ts;
 * the CSS of a set of classes, worker.ts), so a build's answer is the same
 * whatever another App built before it. Shared by every App's builds, its
 * limits are theirs together: a stop at them may be another build's doing
 * (`loadAppCompiler`).
 */
export const startAppCompiler = (
  loader: KeptLoader,
  assets: Fetcher
): Service<AppCompiler> =>
  loader
    .kept(
      appCompilerName,
      version,
      isolateSettings,
      async () => await workerCode(assets, programs.compiler)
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
  loader
    .load(await workerCode(assets, programs.compiler))
    .getEntrypoint<AppCompiler>();

/** The App compiler's code, for the on-prem sandbox host (`platformCode`). */
export const appCompilerCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCode(assets, programs.compiler);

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
      async () => await workerCode(assets, programs.typeChecker)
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
  loader
    .load(await workerCode(assets, programs.typeChecker))
    .getEntrypoint<TypeChecker>();

/** The type checker's code, for the on-prem sandbox host (`platformCode`). */
export const typeCheckerCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCode(assets, programs.typeChecker);

/**
 * The bundler (src/bundler.ts) in a fresh isolate of its own, with its
 * code read from core's static assets: one per runner, so nothing one
 * build's input leaves in memory is there for another's. It builds the
 * files it is handed (a connector's, or an App's published pages) and
 * runs none of them.
 */
export const startBundler = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<Bundler>> =>
  loader
    .load(await workerCode(assets, programs.bundler))
    .getEntrypoint<Bundler>();

/**
 * The bundler's code, for the on-prem sandbox host (`platformCode`):
 * esbuild's WebAssembly goes as its bytes, which the sandbox host
 * compiles as it loads the isolate.
 */
export const bundlerCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCode(assets, programs.bundler);

/**
 * The spec reader (src/spec-reader.ts) in a fresh isolate of its own, as
 * the bundler's runs (`bundlerSettings`), with its code read from core's
 * static assets: one per read, so nothing one vendor's spec leaves in
 * memory is there for the next. It reads the spec it is handed and runs
 * nothing of it.
 */
export const startSpecReader = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<SpecReader>> =>
  loader
    .load(await workerCode(assets, programs.specReader))
    .getEntrypoint<SpecReader>();

/** The spec reader's code, for the on-prem sandbox host (`platformCode`). */
export const specReaderCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCode(assets, programs.specReader);

/**
 * Ultracite's lint, in one isolate per release that every App's writes
 * and checks share, kept warm as the compiler's is (`startAppCompiler`),
 * and as safe to share: it parses App code and never runs it. Apart from
 * the compiler's, so a lint never shares a build's limits. Its code is
 * read from the assets only to start the isolate (`workerCodeRead`): a
 * build, or a core isolate that never lints, reads none of it.
 */
export const startUltracite = (
  loader: KeptLoader,
  assets: Fetcher
): Service<UltraciteLinter> =>
  loader
    .kept(
      programs.ultracite.name,
      version,
      isolateSettings,
      async () => await workerCode(assets, programs.ultracite)
    )
    .getEntrypoint<UltraciteLinter>();

/** Ultracite's lint in a fresh isolate of its own, as `loadAppCompiler` the compiler. */
export const loadUltracite = async (
  loader: WorkerLoader,
  assets: Fetcher
): Promise<Service<UltraciteLinter>> =>
  loader
    .load(await workerCode(assets, programs.ultracite))
    .getEntrypoint<UltraciteLinter>();

/** Ultracite's lint's code, for the on-prem sandbox host (`platformCode`). */
export const ultraciteCode = async (assets: Fetcher): Promise<PlatformCode> =>
  await platformCode(assets, programs.ultracite);

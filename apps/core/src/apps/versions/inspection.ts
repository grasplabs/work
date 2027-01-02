import {
  appCodeFiles,
  appModuleName,
  kitModuleName,
  serverRunner,
  serverEntryPath,
  serverSdkModules,
} from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import { readAppManifest, symbolicModules } from "@grasp-os/runtime/host";
import type { AppManifest } from "@grasp-os/runtime/host";
import { appManifestMaxBytes } from "@grasp-os/shared/app-limits";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { diagnosticCategory } from "@grasp-os/shared/diagnostics";
import { fromBase64 } from "@grasp-os/shared/encoding";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";

import { currentApproval, forgetManifests } from "../../packages/build.ts";
import { PackageFileGoneError } from "../../packages/files.ts";
import {
  callSandboxed,
  SandboxUnavailableError,
} from "../../sandbox/host-client.ts";
import type { SandboxedEnv } from "../../sandbox/host-client.ts";
import { callModule, callModules } from "../functions/call-modules.ts";
import { cacheKeyOf, inOrder, readCache, throughCache } from "./build-cache.ts";
import { inspectAppCode, buildAppCode } from "./builds.ts";
import type { BuildOptions, BuildProfile } from "./builds.ts";
import { hostModules } from "./host-modules.ts";
import {
  packageFilesOf,
  packageFilesReader,
  serverPackagesOf,
} from "./server-packages.ts";
import type { ServerPackage } from "./server-packages.ts";

// Inspecting an App's code of spec 8's layout (spec 8, 16): building it
// and reading its registration in an isolate of its own, never in core.
// Sealing a release does it twice (sealing.ts); an unsealed
// version's manifest (`versionManifest`) and a draft's check read the
// manifest of what they build through it. It reaches nothing of an App's
// records, so it can serve both without depending on either.

/**
 * The most characters an inspection may answer: an App manifest's bound
 * in bytes, never fewer characters (the host checks the bytes on reading).
 */
const inspectionMaxLength = appManifestMaxBytes;

// Sealing, the sidebar and a draft's check take an inspected manifest as
// what the App registers (its permissions, server methods, pages), so
// only one core inspected is read back: its MAC must hold (build-cache.ts).
// Whoever can write to R2 but doesn't hold core's secret can't have a
// manifest of theirs taken as core's, nor move one core kept to another
// key.

/** The module that inspects the App in its isolate. */
const inspectModule = "grasp-inspect.js";

/**
 * The inspection isolate's main module: the App's registration as JSON
 * text, through the SDK's runner. The call module first, before any App
 * module, and the built-ins frozen once every module has loaded, as in
 * the isolate the App's functions run in (apps/functions/call-modules.ts): the
 * App's modules load here as they will there, so one that fails there
 * (assigning the clock or randomness the call runtime locked, or leaving
 * a built-in the freezing refuses) fails here, and the App is refused.
 * Everything in the isolate is untrusted, this module too; it only bounds
 * what it hands back.
 */
const inspectMain = `import { hardenBuiltIns } from ${JSON.stringify(callModule)};
import { WorkerEntrypoint } from "cloudflare:workers";
import { manifestOfApp } from ${JSON.stringify(kitModuleName(serverRunner))};
import registered from ${JSON.stringify(appModuleName(serverEntryPath))};

hardenBuiltIns();

export class Inspect extends WorkerEntrypoint {
  manifest() {
    const text = manifestOfApp(registered);
    if (typeof text !== "string" || text.length > ${inspectionMaxLength}) {
      throw new Error("The App's manifest is too large.");
    }
    return text;
  }
}
`;

/** The most of why App code failed that a refusal keeps. */
const maxFailure = 500;

/** A line of a stack trace, as workerd writes one. */
const stackLine = /^\s+at\s/u;

/**
 * What App code threw, without its stack: the lines in the SDK's bundled
 * modules (`sdk~known-error-….js:1:5746`) name nothing of the App's to fix,
 * and would crowd out why it failed.
 */
const withoutStack = (message: string): string =>
  message
    .split("\n")
    .filter((line) => !stackLine.test(line))
    .join("\n");

/** A frame of a stack trace in one of the App's modules: `app~app.js:12:5`. */
const appFrame = /\b(?<module>app~[^\s:()]+\.js):(?<line>\d+):(?<column>\d+)/u;

/** A source map as the compiler keeps it beside a module (its worker.ts `AppCodeBuild.maps`). */
const mapUrl =
  /^data:application\/json;charset=utf-8;base64,(?<map>[A-Za-z0-9+/=]+)$/u;

/**
 * The line of the App's file that `line` and `column` (1-based) of its
 * compiled module stand for, read through the module's source map
 * `url`; undefined when it has none, maps nothing there, or doesn't read
 * as one: the refusal then names the module's own line, never fails in
 * its place.
 */
const sourceLine = (
  url: string | undefined,
  line: number,
  column: number
): number | undefined => {
  const map = mapUrl.exec(url ?? "")?.groups?.map;
  if (map === undefined) {
    return undefined;
  }
  try {
    const json = new TextDecoder().decode(fromBase64(map));
    const found = originalPositionFor(new TraceMap(json), {
      line,
      column: column - 1,
    });
    return found.line ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * Where in the App's own files `error` was thrown, by the first frame of
 * its stack (or of its message, which carries the stack when it crossed
 * from the sandbox host) in one of `code`'s modules: its place in the
 * module, read back to the file's line through the module's source map;
 * the module's line should it have none. Nothing when no frame names one
 * of them.
 */
const thrownAt = (
  error: unknown,
  { modules, maps }: Pick<BuiltCode, "modules" | "maps">
): { file: string; line: number } | Record<string, never> => {
  const text = [
    error instanceof Error ? error.message : "",
    error instanceof Error ? (error.stack ?? "") : "",
  ].join("\n");
  for (const candidate of text.split("\n")) {
    const frame = appFrame.exec(candidate)?.groups;
    if (frame?.module !== undefined && Object.hasOwn(modules, frame.module)) {
      // Server code is TypeScript (`.ts`), each folder a `~` in its name.
      const file = `${frame.module.slice("app~".length, -".js".length).replaceAll("~", "/")}.ts`;
      const line = Number(frame.line);
      return {
        file,
        line:
          sourceLine(maps[frame.module], line, Number(frame.column)) ?? line,
      };
    }
  }
  return {};
};

/** The details of a refused build: where and why, as diagnostics say. */
const buildDetails = (diagnostics: readonly Diagnostic[]) => ({
  diagnostics: diagnostics
    .slice(0, 50)
    .map(({ file, line, rule, message }) => ({
      file: file ?? null,
      line: line ?? null,
      category: diagnosticCategory(rule),
      message: message.slice(0, maxFailure),
    })),
});

/**
 * App code built: its modules by flat name, and their source maps beside
 * them; the paths of the functions it exports, as the compiler finds them
 * from their syntax; the files of its approved packages its modules load,
 * by name (server-packages.ts), never their code, and the graph they are
 * of.
 */
export interface BuiltCode {
  modules: Record<string, string>;
  maps: Readonly<Record<string, string>>;
  functions: readonly string[];
  packages: readonly ServerPackage[];
  packageGraph: string | null;
  /** The key of the manifest of its packages, as its build read it (builds.ts `WithManifest`): null for none. */
  packagesManifest: string | null;
}

/**
 * The App's code in `files` built with the host's generated modules;
 * `version.build_failed` with diagnostics if it doesn't build.
 */
export const builtCode = async (
  env: Env,
  files: Readonly<Record<string, string>>,
  /** Whose code it is: the App's ID. */
  app: string,
  options: BuildOptions = {}
): Promise<BuiltCode> => {
  const build = await inspectAppCode(env, { ...files }, app, options);
  if (!build.ok) {
    throw versionErrors.create(
      "version.build_failed",
      buildDetails(build.diagnostics)
    );
  }
  return {
    modules: build.modules,
    maps: build.maps,
    functions: build.functions ?? [],
    packages: serverPackagesOf(build.packages),
    packageGraph: build.packageGraph ?? null,
    packagesManifest: build.packagesManifest,
  };
};

/**
 * The App's code in `files`, with the host's real generated modules,
 * built and type-checked against the SDK's server side (`buildAppCode`),
 * as modules by flat name; `version.build_failed` with diagnostics if it
 * doesn't build or check. What a release is sealed from.
 */
export const checkedCode = async (
  env: Env,
  files: Readonly<Record<string, string>>,
  /** Whose code it is: the App's ID. */
  app: string,
  profile: BuildProfile
): Promise<Omit<BuiltCode, "maps" | "functions">> => {
  // A release's seal: checked with the App's package types, or not at
  // all. A draft's preview's may go without them for now.
  const build = await buildAppCode(env, { ...files }, app, {
    profile,
    ...(profile === "production" ? { typesRequired: true as const } : {}),
  });
  if (!build.ok) {
    throw versionErrors.create(
      "version.build_failed",
      buildDetails(build.diagnostics)
    );
  }
  return {
    modules: build.modules,
    packages: serverPackagesOf(build.packages),
    packageGraph: build.packageGraph ?? null,
    packagesManifest: build.packagesManifest,
  };
};

/**
 * What the App's registration answers when `code`'s modules load in an
 * isolate of their own, with the SDK's: its manifest's text, or
 * `version.inspection_failed` with what the App's code threw, and where
 * (`thrownAt`), or for running past the sandbox's deadline.
 */
export const inspected = async (
  env: SandboxedEnv & Pick<Env, "ASSETS"> & { FILES: Pick<R2Bucket, "get"> },
  code: Omit<BuiltCode, "functions">,
  sdk: Readonly<Record<string, string>>,
  /** Whose code it is: the App's ID, whose one slot its packages load in. */
  app: string
): Promise<string> => {
  // Read before the sandbox is asked: a failed read is no failure of the App's.
  const platform = await callModules(env.ASSETS);
  let text: unknown;
  try {
    // In the sandbox, which bounds its time on either profile
    // (sandbox/host-client.ts), its packages' files loaded as it starts,
    // checked, and let go of once they are where it runs (server-packages.ts).
    // The platform's modules last: no App module takes one's name.
    text = await callSandboxed(
      env,
      {
        mainModule: inspectModule,
        modules: {
          ...code.modules,
          ...sdk,
          ...platform,
          [inspectModule]: inspectMain,
        },
        // The call runtime's `AsyncLocalStorage`, as the App's functions get it.
        asyncContext: true,
        packages: packageFilesOf(
          packageFilesReader(env, code.packagesManifest),
          code.packages,
          app
        ),
      },
      "Inspect",
      "manifest"
    );
  } catch (error) {
    // A package file gone or changed isn't the App's failure either:
    // whoever built with it forgets its manifest (`withPackagesKept`).
    if (
      error instanceof PackageFileGoneError ||
      versionErrors.codeOf(error) === "version.artifact_corrupt"
    ) {
      throw error;
    }
    // The sandbox host down isn't the App's failure.
    if (error instanceof SandboxUnavailableError) {
      throw error;
    }
    throw versionErrors.create("version.inspection_failed", {
      message: withoutStack(error instanceof Error ? error.message : "").slice(
        0,
        maxFailure
      ),
      ...thrownAt(error, code),
    });
  }
  if (typeof text !== "string") {
    throw versionErrors.create("version.inspection_failed", {
      message: "The inspection answered something that isn't text.",
    });
  }
  return text;
};

/**
 * The App manifest in `text`, as the host reads it (`readAppManifest`):
 * `version.invalid_manifest` with the SDK's reason for anything else.
 */
export const readManifest = (text: string): AppManifest => {
  try {
    return readAppManifest(text);
  } catch (error) {
    throw versionErrors.create("version.invalid_manifest", {
      message: (error instanceof Error ? error.message : "").slice(
        0,
        maxFailure
      ),
    });
  }
};

/**
 * What a first inspection of `files` reads: the App's code, with the
 * symbolic references the host lends it in place of generated modules.
 * What any build of the App's code that reads no real generated modules
 * builds, so its relative imports of them resolve and it shares the
 * inspection's cached build.
 */
export const symbolicCode = (
  files: Readonly<Record<string, string>>
): Record<string, string> => ({
  ...appCodeFiles(files),
  ...symbolicModules(),
  ...hostModules,
});

/**
 * Where the manifest inspected from `code` with SDK `sdkVersion` for
 * `profile` is cached: by what decides it, as builds are, so the same
 * code, compiler and SDK register the same. With App `app`'s approved
 * packages as they are now (packages/build.ts `currentApproval`), which
 * its code is built with: the same code with other packages, or none, or
 * after a revocation, is inspected again, never answered another's.
 */
const inspectionKey = async (
  env: Env,
  app: string,
  profile: BuildProfile,
  code: Record<string, string>,
  sdkVersion: string
): Promise<string> =>
  await cacheKeyOf("inspection", [
    profile,
    sdkVersion,
    inOrder(code),
    await currentApproval(env, app),
  ]);

/**
 * The manifest `filesManifest` keeps for `files`, if it kept one: undefined
 * otherwise, never inspecting the code itself. For reads that may only
 * show what core has already worked out (the sidebar, of versions:
 * production's).
 */
export const cachedFilesManifest = async (
  env: Env,
  files: Readonly<Record<string, string>>,
  /** Whose code it is: the App's ID. */
  app: string
): Promise<AppManifest | undefined> => {
  const sdk = await serverSdkModules(env.ASSETS);
  const kept = await readCache(
    env,
    await inspectionKey(
      env,
      app,
      "production",
      symbolicCode(files),
      sdk.version
    )
  );
  return kept === undefined ? undefined : readManifest(kept);
};

/**
 * What `work` answers; where a file of an App's approved packages was gone
 * as it read them (`PackageFileGoneError`), the very manifests that named
 * it forgotten (packages/build.ts `forgetManifests`), so the next build
 * asks the builder again, and the packages unchecked for now.
 */
export const withPackagesKept = async <T>(
  env: Pick<Env, "FILES">,
  work: () => Promise<T>
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof PackageFileGoneError)) {
      throw error;
    }
    await forgetManifests(env, error.manifests);
    throw dependencyErrors.create("dependency.unchecked");
  }
};

/**
 * The manifest of the App whose code `files` holds, inspected with the
 * symbolic references the host lends a first inspection: what it
 * registers, for files no release sealed (a draft, a version not yet
 * made current). Refused as sealing would refuse it.
 */
export const filesManifest = async (
  env: Env,
  files: Readonly<Record<string, string>>,
  /** Whose code it is: the App's ID. */
  app: string,
  { profile = "production" }: BuildOptions = {}
): Promise<AppManifest> => {
  const sdk = await serverSdkModules(env.ASSETS);
  const code = symbolicCode(files);
  // Inspected once, its manifest kept through the cache, as builds are
  // (build-cache.ts), so saving or checking the same server code again
  // runs nothing in the sandbox. Only a manifest that reads is kept; a
  // failure inspects again next time.
  const { text } = await throughCache(
    env,
    await inspectionKey(env, app, profile, code, sdk.version),
    async () => {
      const symbolic = await builtCode(env, code, app, { profile });
      const inspection = await withPackagesKept(
        env,
        async () => await inspected(env, symbolic, sdk.modules, app)
      );
      readManifest(inspection);
      return { text: inspection, cache: true };
    }
  );
  return readManifest(text);
};

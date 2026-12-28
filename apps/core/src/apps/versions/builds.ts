import {
  appCodeFiles,
  appCodeLimitErrors,
  appTestFiles,
  isPageFile,
  buildFiles,
  kitModuleName,
  kitFileCode,
  kitFiles,
  kitPreviewFiles,
  previewRuntime,
  pageRuntime,
  limitErrors,
  packageModulesFile,
  expressionTypeCheck,
  generatedWorkflowErrors,
  pageIncrementKeys,
  withTypeCheck,
} from "@grasp-os/compiler";
import type {
  AppCodeBuild,
  BuildMetrics,
  CompileTarget,
  Diagnostic,
  InspectTarget,
  ExpressionScopeTypes,
  ExpressionTypeCheck,
  IncrementalBuild,
  GeneratedWorkflowBuild,
  KitFiles,
  TypedExpression,
  PageBuild,
  PackageTypesRequest,
  TypeCheckRequest,
  Unchecked,
} from "@grasp-os/compiler";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { diagnosticCategory } from "@grasp-os/shared/diagnostics";
import { sha256Hex, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import type { ErrorPayload } from "@grasp-os/shared/errors";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { pageErrors } from "@grasp-os/shared/pages";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { z } from "zod";

import type { Swept } from "../../clock/cleanup.ts";
import { appPackageModules, packageTypesOf } from "../../packages/build.ts";
import type {
  PackageBuildEnv,
  PackageTypesHanded,
  PackageTypesNow,
} from "../../packages/build.ts";
import type { PackageTarget } from "../../packages/builder.ts";
import {
  packageFilesKeepMs,
  packageFilesPrefix,
} from "../../packages/files.ts";
import { sessionHost } from "../../sandbox/host-client.ts";
import {
  PlatformBoundError,
  platformRunner,
} from "../../sandbox/platform-sandbox.ts";
import type {
  PlatformEnv,
  PlatformRunner,
} from "../../sandbox/platform-sandbox.ts";
import type { ArtifactCode, FrameCode } from "../pages/frame/builds.ts";
import {
  buildCachePrefix,
  cacheKeyOf,
  inOrder,
  isHeld,
  throughCache,
} from "./build-cache.ts";
import type { CacheEnv, CacheOutcome } from "./build-cache.ts";
import { noteStages, timedStage } from "./build-stages.ts";

/**
 * The longest anything waits for one build. A warm build takes
 * milliseconds to a few hundred; a first one after a deploy starts the
 * compiler, about a second. The compiler bounds a build's CPU, not how
 * long it takes, so this is what keeps a build that never answers from
 * holding a save, an open, a review or a preview. A chat's check builds
 * this way too (apps/drafts/check.ts), in a code run that has 30 seconds and
 * runs the tests after the builds, so the wait leaves it room.
 */
const buildWaitMs = 15_000;

/** The build wait: {@link buildWaitMs}, or less where tests set `BUILD_WAIT_MS`. */
const buildWaitOf = (env: Env): number => {
  const set = Number(env.BUILD_WAIT_MS);
  return Number.isInteger(set) && set > 0 && set < buildWaitMs
    ? set
    : buildWaitMs;
};

/**
 * What `run` (a build) answers within the build wait, or `late`: every
 * build anything waits on goes through this. A late build runs on, and
 * caches what it builds for the next to ask. The wait ends with the
 * answer: no timer outlives it to keep the object that asked busy.
 */
export const withinBuildWait = async <T>(
  env: Env,
  run: () => Promise<T>
): Promise<T | "late"> => {
  const late = Promise.withResolvers<"late">();
  const timer = setTimeout(() => {
    late.resolve("late");
  }, buildWaitOf(env));
  try {
    return await Promise.race([run(), late.promise]);
  } finally {
    clearTimeout(timer);
  }
};

/** An App's files at one version, by path. */
type AppFiles = Record<string, string>;

/** What a build of `kind` takes, as its errors past it. */
const limitsOf = (kind: BuildKind): ((files: AppFiles) => Diagnostic[]) => {
  // An App's server code carries the host's generated modules, held to
  // their own allowance, so they never count against the App's limits;
  // so do its pages, which read them (and its server code) for types.
  if (kind === "app-inspect" || kind === "app" || kind === "page") {
    return appCodeLimitErrors;
  }
  // A JSON workflow's generated module: one file, held to its own bound.
  if (kind === "generated-workflow") {
    return generatedWorkflowErrors;
  }
  return limitErrors;
};

/** A build refused before it started, or one that failed. */
interface FailedBuild {
  ok: false;
  diagnostics: Diagnostic[];
  /**
   * The compiler was stopped at a bound before it finished (`runCompiler`):
   * the limit was reached this time, which says nothing of the files.
   */
  stopped?: true;
}

/**
 * The build the compiler was stopped on at a bound (`error`) before it
 * finished, with the key of the manifest of its packages, as it read it
 * (`WithManifest`): failed, `stopped`, and saying so.
 */
const stoppedBuild = (
  error: PlatformBoundError,
  manifest: string | null
): WithManifest<FailedBuild> => ({
  ok: false,
  stopped: true,
  packagesManifest: manifest,
  diagnostics: [
    {
      rule: "compile",
      severity: "error",
      message: `The compiler was stopped before it finished: ${error.message} It tries again at the next build; should it stop again, simplify the App's types (a type that recurses without end holds the type checker).`,
    },
  ],
});

/**
 * What building reads from core's env: the sandbox, the cache (in R2, in
 * the EU), and what bundles an App's approved packages (packages/build.ts).
 */
type BuildEnv = PackageBuildEnv & PlatformEnv;

/**
 * Which build profile a build is for (spec 19.2.1): `production`, what a
 * version's saves, reviews, seals and opens build; `preview`, what an
 * App's draft builds, checks and seals. Each profile has cache keys and
 * page artifact hashes of its own, so a preview build never stands in
 * for a production one, even of the same files.
 */
export type BuildProfile = "preview" | "production";

/** How a build is asked for. */
export interface BuildOptions {
  /** Its profile: `production` unless an App's draft asks. */
  readonly profile?: BuildProfile;
  /** The App's package types as its gate read them as it started (packages/build.ts `packageTypesNow`): what its checks are handed. */
  readonly packageTypes?: PackageTypesNow;
  /**
   * Its check must have the App's package types: a seal's. Without them
   * (not made yet, the builder or storage unavailable) it is
   * `dependency.unchecked`, never checked loosely.
   */
  readonly typesRequired?: true;
}

/**
 * What the compiler (`AppCompiler`) runs for each kind of build: its
 * method and the target. Only inspection (`app-inspect`, the server code
 * with stand-in generated modules) is `inspect`; the server code's build
 * (`app`, what a seal holds a release to) is `build("app")`, with every
 * gate.
 */
const compilerCalls = {
  page: ["build", "pages"],
  "app-inspect": ["inspect", "app"],
  app: ["build", "app"],
  "app-tests": ["build", "app-tests"],
  "generated-workflow": ["build", "generated-workflow"],
} as const satisfies Record<
  string,
  readonly ["build", CompileTarget] | readonly ["inspect", InspectTarget]
>;

/** The kinds of build, by the compiler call each runs. */
type BuildKind = keyof typeof compilerCalls;

/** What each kind's stages are called on the line of the build under way (build-stages.ts). */
const stageOf: Record<BuildKind, string> = {
  page: "pages",
  "app-inspect": "inspection",
  app: "server",
  "app-tests": "tests",
  "generated-workflow": "workflow",
};

/**
 * The compiler call a build of `kind` for `profile` runs: every build is
 * the same for both profiles but an App's draft's pages, which are built
 * instrumented for React Fast Refresh, on the preview kit (spec 19.2.1),
 * for a frame alone (the compiler's `preview-frame`: no class checks, no
 * type check). The draft as it is now is checked by its App's gate
 * (apps/drafts/gate.ts), which is what the preview shows and what publishing
 * looks up; what is built here is no verdict: a checkpoint or a version
 * opened read-only, shown as it was whatever today's checks say, the
 * version standing in for a refused draft (apps/drafts/preview.ts), and what
 * the draft's pages call, for its data model (apps/drafts/review.ts).
 */
const compilerCallOf = (
  kind: BuildKind,
  profile: BuildProfile
): (typeof compilerCalls)[BuildKind] | readonly ["build", "preview-frame"] =>
  kind === "page" && profile === "preview"
    ? ["build", "preview-frame"]
    : compilerCalls[kind];

/**
 * Whether the compiler's answer is shaped as a build: its code is core's
 * own, which reads the App's source and never runs it, so its answer is
 * trusted as the Loader's is; only a broken one is refused.
 */
const isBuildShaped = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  "ok" in value &&
  (value.ok === true ||
    (value.ok === false &&
      "diagnostics" in value &&
      Array.isArray(value.diagnostics)));

/** What a build through the cache answered, as the requests sharing it get it. */
type CachedAnswer = Awaited<ReturnType<typeof throughCache>>;

/**
 * The builds running now in this isolate, by whose build and its cache
 * key: a build asked for while the same one runs waits for it rather
 * than start the compiler again, so views of one App's page take one
 * place in the sandbox, not one each. A build runs on past the request
 * that started it, so a page that navigated away doesn't take it with
 * it: the next to ask gets its answer. One that dies without settling is
 * waited for only as long as a build may take (`sharedRun`).
 */
const buildsRunning = new Map<string, SharedRun<CachedAnswer>>();

/**
 * The entry `cacheKey` names through the cache, made by `make`, shared by
 * every request of this isolate that asks for it while it is made, for
 * as long as `makeMs` (the calls it makes) may take.
 */
const sharedThroughCache = async (
  env: CacheEnv,
  /** Whose it is: another App asking for the same entry makes its own. */
  whose: string,
  cacheKey: string,
  makeMs: number,
  make: () => Promise<{ text: string; cache: boolean }>
): Promise<CachedAnswer> =>
  await sharedRun(
    buildsRunning,
    `${whose}\n${cacheKey}`,
    makeMs,
    async () => await throughCache(env, cacheKey, make)
  );

/** The diagnostic of `diagnostics` that says the check couldn't finish, if one does. */
const stopOf = (diagnostics: readonly unknown[]): unknown =>
  diagnostics.find(
    (diagnostic: unknown) =>
      typeof diagnostic === "object" &&
      diagnostic !== null &&
      "rule" in diagnostic &&
      diagnostic.rule === "check"
  );

const megabyte = 1024 * 1024;

/** What the type checker answers (the compiler's checker.ts `TypeCheckAnswer`). */
const checkAnswerSchema = z.object({
  diagnostics: z.array(z.unknown()),
  files: z.number(),
  memoryBytes: z.number(),
  cold: z.boolean(),
});

/**
 * `request` as a part of its check's key: each file by its path and its
 * bytes' SHA-256, in the request's order, and its packages' types by the
 * SHA-256 of all of them (packages/build.ts `PackageTypesNow`): their
 * object's, which names their files, and their list, which entries are
 * typed loosely and which past the checker's ceiling with it. Hashing
 * copies a file's bytes,
 * so it goes one file at a time: at most one file's copy at once, never
 * a copy of the App's text. A file that isn't bytes is refused, never
 * hashed as another (an empty file).
 */
export const requestKeyPart = async ({
  files,
  packages,
  ...rest
}: Omit<TypeCheckRequest, "files"> & {
  // Its files as the compiler's answer carried them: checked here.
  readonly files: Readonly<Record<string, unknown>>;
}): Promise<
  Omit<TypeCheckRequest, "files" | "packages"> & {
    files: [string, string][];
    packages?: string;
  }
> => {
  const digests: [string, string][] = [];
  for (const [path, bytes] of Object.entries(files)) {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError(`The type check's ${path} isn't bytes.`);
    }
    // oxlint-disable-next-line no-await-in-loop -- one file's copy at a time
    digests.push([path, await sha256HexOfBytes(bytes)]);
  }
  // Its packages' types whole: their object's SHA-256 names their files,
  // and their list says which entries are typed loosely or past the
  // checker's ceiling, which two checks of the same object may differ in.
  return packages === undefined
    ? { ...rest, files: digests }
    : {
        ...rest,
        files: digests,
        packages: await sha256Hex(canonicalJson({ ...packages })),
      };
};

/** The SHA-256 of no bytes: a loose check's blob of package types (`withLoosePackages`). */
const emptySha256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Whether a check's `diagnostics` say it needed more memory than one may use (the checker's `tooHeavy`). */
const pastCeiling = (diagnostics: readonly Diagnostic[]): boolean =>
  diagnostics.some(({ rule }) => rule === "limits");

/**
 * `request` with the App's packages typed loosely, as modules of no
 * declared types: what a check that ran past the ceiling with their
 * types checks instead (`checkedWithPackages`); none where it had none.
 */
const withLoosePackages = (
  request: TypeCheckRequest
): TypeCheckRequest | undefined => {
  const { packages } = request;
  return packages === undefined || packages.files.length === 0
    ? undefined
    : {
        ...request,
        packages: {
          ...packages,
          direct: {},
          edges: {},
          tooLarge: packages.packages.filter(
            (name) => !packages.loose.includes(name)
          ),
          files: [],
          size: 0,
          sha256: emptySha256,
        },
      };
};

/**
 * What `check` finds in `request`, or, where that ran past the ceiling
 * with the App's packages' types (the check's memory, the types past what
 * the checker holds, or its isolate's memory stopping it: the
 * compiler's checker.ts `checkTypesBytes`), what it finds with them typed loosely
 * (`withLoosePackages`), each kept by its own key: no App is refused for its
 * packages' types, the same on a write and at publishing, and one past
 * the ceiling without them is refused as before. Decided by the ceiling
 * itself, which a check of the same files reaches the same way every
 * time (the compiler's type-check.ts `tooHeavy`).
 */
const checkedWithPackages = async (
  check: (
    request: TypeCheckRequest,
    read?: PackageTypesHanded["read"]
  ) => Promise<Diagnostic[]>,
  request: TypeCheckRequest,
  /** The reader of the blob of `request`'s package types, which the checker reads it with. */
  read?: PackageTypesHanded["read"]
): Promise<Diagnostic[]> => {
  const instead = withLoosePackages(request);
  let found: Diagnostic[];
  try {
    found = await check(request, read);
  } catch (error) {
    // The checker's isolate past its memory with them: the same ceiling.
    if (
      instead === undefined ||
      !(error instanceof PlatformBoundError) ||
      error.verdict !== "memory"
    ) {
      throw error;
    }
    return await check(instead);
  }
  return instead !== undefined && pastCeiling(found)
    ? await check(instead)
    : found;
};

/**
 * What the checker's runs of a build's checks took, for the build's line
 * (`noteChecks`): how many ran, the files they read, the largest one's
 * memory, and whether any started the checker's isolate.
 */
interface CheckerRuns {
  ran: number;
  files: number;
  mb: number;
  cold: boolean;
}

const noRuns = (): CheckerRuns => ({ ran: 0, files: 0, mb: 0, cold: false });

/**
 * Notes a build's type check on its line (build-stages.ts): whether its
 * checks ran (`full`), were all kept from before (`cached`), or some of
 * each (`partial`, a pages check's parts an edit left as they were), how
 * many there were, how long they took, and what those that ran took.
 */
const noteChecks = (
  stage: string,
  checks: number,
  runs: CheckerRuns,
  ms: number
): void => {
  let outcome = "partial";
  if (runs.ran === 0) {
    outcome = "cached";
  } else if (runs.ran === checks) {
    outcome = "full";
  }
  noteStages({
    [`${stage}TypeCheck`]: outcome,
    [`${stage}TypeCheckParts`]: checks,
    [`${stage}TypeCheckMs`]: ms,
    ...(runs.ran === 0
      ? {}
      : {
          [`${stage}TypeCheckFiles`]: runs.files,
          [`${stage}TypeCheckMb`]: runs.mb,
          [`${stage}Checker`]: runs.cold ? "cold" : "warm",
        }),
  });
};

/**
 * What the type checker finds in `request`, run now in its isolate (the
 * compiler's checker.ts), counted in `runs` for the line of the build
 * under way (`noteChecks`) and on its own line (`build.type_check`),
 * unsampled, so every check run is counted. Kept nowhere: whoever asked
 * keeps it as it keeps the build (`cachedTypeCheck`, apps/drafts/gate.ts).
 */
const runTypeChecker = async (
  runner: PlatformRunner,
  request: TypeCheckRequest,
  /** Which check it is, on the line of the build under way. */
  stage: string,
  runs: CheckerRuns,
  /** The reader of the blob of `request`'s package types: the checker reads it a range at a time. */
  read?: PackageTypesHanded["read"]
): Promise<Diagnostic[]> => {
  const started = Date.now();
  const answer = checkAnswerSchema.safeParse(
    await runner.run(
      "type-checker",
      "check",
      read === undefined ? [request] : [request, read]
    )
  );
  if (!answer.success) {
    throw new TypeError(
      "The type checker answered something else than diagnostics."
    );
  }
  const { diagnostics, files, memoryBytes, cold } = answer.data;
  const mb = Math.round(memoryBytes / megabyte);
  runs.ran += 1;
  runs.files += files;
  runs.mb = Math.max(runs.mb, mb);
  runs.cold ||= cold;
  log.info("build.type_check", {
    stage,
    files,
    mb,
    checker: cold ? "cold" : "warm",
    ms: Date.now() - started,
  });
  // SAFETY: the checker's answer, an array of its diagnostics.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return diagnostics as Diagnostic[];
};

/**
 * The key a check of `request` is kept under, here and in the App's gate
 * (`compiledPreview`): all its result depends on (`cachedTypeCheck`).
 */
const checkKeyOf = async (request: TypeCheckRequest): Promise<string> =>
  await cacheKeyOf("type-check", [await requestKeyPart(request)]);

/**
 * What the type checker finds in `request`, through the cache: a check of
 * the same request with the same release finds the same, so each is run
 * once, whichever check asks (a write's turn, `tools.buildCheck`, the
 * publish button's, publishing's production build). Its key is all the
 * result depends on: the request whole (every file it reads, by path and
 * its bytes' SHA-256, the compiler options, the modules App files may
 * resolve, and the files whose diagnostics another check reports), as
 * JSON in its own order (`requestKeyPart`), under the toolchain's version
 * (`compilerVersion`, which hashes the type checker's code, the TypeScript
 * port's WebAssembly and the kit's and SDKs' types it reads). The checker
 * reads nothing else: it has no bindings, no network and no clock (the
 * compiler's checker.ts), so a kept pass is the pass a check now would
 * give, and like every entry it is core's own under its MAC
 * (build-cache.ts). A check that couldn't finish (`rule: "check"`: tsrs
 * stopped, or its answer unread) is no verdict on the request: answered,
 * never kept; one stopped at a bound throws (`PlatformBoundError`), kept
 * neither.
 */
const cachedTypeCheck = async (
  env: CacheEnv,
  runner: PlatformRunner,
  /** Whose check it is: another's of the same request runs its own beside it. */
  whose: string,
  request: TypeCheckRequest,
  /** Which check it is, on the line of the build under way (build-stages.ts). */
  stage: string,
  runs: CheckerRuns,
  /** The reader of the blob of `request`'s package types (`runTypeChecker`). */
  read?: PackageTypesHanded["read"]
): Promise<Diagnostic[]> => {
  const { text } = await sharedThroughCache(
    env,
    whose,
    await checkKeyOf(request),
    runner.callMs("type-checker"),
    async () => {
      const diagnostics = await runTypeChecker(
        runner,
        request,
        stage,
        runs,
        read
      );
      return {
        text: JSON.stringify(diagnostics),
        cache: stopOf(diagnostics) === undefined,
      };
    }
  );
  // SAFETY: the checker's answer, an array, as core kept it under its MAC.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return JSON.parse(text) as Diagnostic[];
};

/**
 * The compiler's answer to a build (`Unchecked`): the build, and the type
 * check it waits on, if any; refused unless it is shaped so.
 */
const uncheckedOf = (answer: unknown): Unchecked<{ ok: boolean }> => {
  if (
    typeof answer !== "object" ||
    answer === null ||
    !("built" in answer) ||
    !isBuildShaped(answer.built)
  ) {
    throw new TypeError("The compiler answered something else than a build.");
  }
  // SAFETY: shaped as a build, checked above; its plan is the compiler's
  // own, which core trusts as it trusts the build.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return answer as Unchecked<{ ok: boolean }>;
};

/**
 * The types of an App's approved packages, for its type check: read as a
 * check asks for them (packages/build.ts `PackageTypesNow`: kept or not,
 * from their small entry, their blob only should a check run); none for
 * an approval other than the graph bundled.
 */
type PackageTypesOf = () => Promise<PackageTypesNow | undefined>;

/**
 * The build the compiler answered (`Unchecked`), with its type check put
 * in: run in the type checker's isolate (the compiler's `checker.ts`),
 * once the compiler has answered, never inside its call, through the
 * cache (`cachedTypeCheck`), and put together with the build as the build
 * would have (`withTypeCheck`). A build that waits on no check (one that
 * failed before it) is as it came. Kept as a build is (`cache`) unless its
 * check couldn't finish (`stopOf`): then it is no verdict on the files,
 * which the next build checks again.
 */
const typeCheckBuild = async (
  env: CacheEnv,
  runner: PlatformRunner,
  whose: string,
  answer: unknown,
  stage: string,
  types: PackageTypesOf | undefined,
  /** Whether it must have the App's package types: a seal's, refused for now without them. */
  typesRequired: boolean
): Promise<{ built: unknown; cache: boolean }> => {
  const unchecked = uncheckedOf(answer);
  if (unchecked.typeCheck === undefined) {
    return { built: unchecked.built, cache: true };
  }
  const started = Date.now();
  const runs = noRuns();
  const found: Diagnostic[][] = [];
  const handle = await types?.();
  // A seal waits for them to be made; any other check runs without them.
  const packages = typesRequired
    ? await handle?.waited()
    : await handle?.types();
  if (typesRequired && handle !== undefined && packages === undefined) {
    // Never sealed unchecked: they couldn't be made now.
    throw dependencyErrors.create("dependency.unchecked");
  }
  for (const request of unchecked.typeCheck.requests) {
    found.push(
      // oxlint-disable-next-line no-await-in-loop -- one check at a time, as the checker's isolate runs them
      await checkedWithPackages(
        async (checked, read) =>
          await cachedTypeCheck(env, runner, whose, checked, stage, runs, read),
        packages === undefined
          ? request
          : { ...request, packages: packages.request },
        packages?.read
      )
    );
  }
  noteChecks(stage, found.length, runs, Date.now() - started);
  return {
    built: withTypeCheck(unchecked, found),
    // Nor one checked without its App's pinned package types, which it
    // has and which weren't ready.
    cache:
      found.every((diagnostics) => stopOf(diagnostics) === undefined) &&
      (types === undefined || packages !== undefined),
  };
};

/**
 * A build of `files` by the compiler, wherever the runner runs it, and
 * whether to cache it: the compiler's answer, or a failed build when it
 * was stopped at a bound (CPU time, memory, a deadline). A stop is never
 * cached: it says the limit was reached this time, not that these files
 * fail, so the next build tries again rather than serve the stop until the
 * files change.
 *
 * Code the host generated (a JSON workflow's module) is never stopped by
 * its author: the generator, not a builder, writes its types, so no stop
 * is a verdict on it. Any stop of its build is thrown as it is, never a
 * failed build and never cached, for its publication to be tried again
 * (`workflow.build_slow`, workflows/builds.ts).
 */
const runCompiler = async (
  env: CacheEnv,
  runner: PlatformRunner,
  /** Whose build it is (`cachedBuild`). */
  whose: string,
  kind: BuildKind,
  files: AppFiles,
  profile: BuildProfile,
  /** The types of the App's approved packages, for its type check (`withPackages`). */
  types: PackageTypesOf | undefined,
  /** Whether its check must have them (`BuildOptions.typesRequired`). */
  typesRequired: boolean,
  /** The key of the manifest of its packages, as it read them (`WithManifest`): null for none. */
  manifest: string | null,
  /** The compiler call, when not the kind's own: the build, and whether to keep it. */
  call: () => Promise<{ built: unknown; cache: boolean }> = async () => {
    const [method, target] = compilerCallOf(kind, profile);
    const started = Date.now();
    const answer = await timedStage(
      `${stageOf[kind]}CompileMs`,
      async () => await runner.run("compiler", method, [target, files])
    );
    if (kind === "page") {
      // Every compile of pages counted, as the gate's are (`compiledPreview`).
      log.info("build.compile", {
        kind,
        profile,
        executionMs: Date.now() - started,
      });
    }
    // Inspection checks no types: its build is as it came.
    return method === "build"
      ? await typeCheckBuild(
          env,
          runner,
          whose,
          answer,
          stageOf[kind],
          types,
          typesRequired
        )
      : { built: answer, cache: true };
  }
): Promise<{ built: unknown; cache: boolean }> => {
  try {
    return await call();
  } catch (error) {
    // A JSON workflow's generated module is never its author's to fix:
    // a stop of its build is thrown on, for the caller to answer as a
    // build to try again (`workflow.build_slow`).
    if (
      !(error instanceof PlatformBoundError) ||
      kind === "generated-workflow"
    ) {
      throw error;
    }
    return { built: stoppedBuild(error, manifest), cache: false };
  }
};

const day = 24 * 60 * 60 * 1000;

/**
 * How long a cache entry is kept after it was last written: the clock's sweep
 * deletes what is older (`sweepBuilds`). An entry is the toolchain's
 * output for files core keeps, under its version, so one swept is made
 * again, the same, the next time it is asked for: what runs never rests
 * on the cache. A release misses every entry of the one before, which go
 * once their time is up.
 */
export const buildKeepMs = 30 * day;

/** Where the cache's sweep left off: R2's cursor. */
const buildSweepKey = "build-cache-sweep.json";

/** The most entries one run of the sweep reads. */
const buildSweepBatch = 500;

/**
 * Where the sweep left off: in the cache, or in the package builder's
 * files (packages/files.ts), which it sweeps in turn, each from the top
 * once the other's listing ended.
 */
const buildSweepSchema = z.strictObject({
  prefix: z.enum([buildCachePrefix, packageFilesPrefix]),
  cursor: z.string().optional(),
});

/**
 * Whether `kept`, listed under `prefix`, is old enough to go at `now`: a
 * cache entry written more than `buildKeepMs` before, but one a build of
 * an App's preview holds (`heldMark`); a package file put more than
 * `packageFilesKeepMs` before, which no manifest in use names
 * (packages/files.ts `packageManifestMaxAgeMs`).
 */
const isExpired = (prefix: string, kept: R2Object, now: Date): boolean =>
  prefix === packageFilesPrefix
    ? now.getTime() - kept.uploaded.getTime() > packageFilesKeepMs
    : now.getTime() - kept.uploaded.getTime() > buildKeepMs && !isHeld(kept);

/**
 * The keys of `listed`, package files the sweep found old, that weren't
 * put again since it listed them: the builder answers a file each time it
 * makes it, its age reset, and a manifest made since names it, so one put
 * again stays. Looked at just before they go.
 */
const notPutSince = async (
  env: Pick<Env, "FILES">,
  listed: readonly R2Object[]
): Promise<string[]> => {
  const keys: string[] = [];
  for (const { key, uploaded } of listed) {
    // oxlint-disable-next-line no-await-in-loop -- one look at a time, as few as it found old
    const now = await env.FILES.head(key);
    if (now !== null && now.uploaded.getTime() <= uploaded.getTime()) {
      keys.push(key);
    }
  }
  return keys;
};

/**
 * Deletes cache entries written more than `buildKeepMs` before `now`,
 * but those a build of an App's preview holds (`heldMark`), and package
 * files put more than `packageFilesKeepMs` before it, from the clock: in
 * code, not a bucket rule, so it runs wherever core does. An entry in
 * use is written again as it is read, once a week at most
 * (build-cache.ts), and a package file each time the builder answers it,
 * so only those nothing read go. A release never rests on either: its
 * code is its artifacts. One page of a prefix a run, at most
 * `buildSweepBatch` entries, from where the last run stopped.
 */
export const sweepBuilds = async (env: Env, now: Date): Promise<Swept> => {
  const stored = await env.FILES.get(buildSweepKey);
  const parsed = buildSweepSchema.safeParse(
    stored === null ? undefined : await stored.json()
  );
  // A state of another shape (an earlier sweep's) starts at the top.
  const { prefix, cursor } = parsed.success
    ? parsed.data
    : { prefix: buildCachePrefix, cursor: undefined };
  const listed = await env.FILES.list({
    prefix,
    limit: buildSweepBatch,
    include: ["customMetadata"],
    ...(cursor === undefined ? {} : { cursor }),
  });
  const listedOld = listed.objects.filter((kept) =>
    isExpired(prefix, kept, now)
  );
  const old =
    prefix === packageFilesPrefix
      ? await notPutSince(env, listedOld)
      : listedOld.map(({ key }) => key);
  if (old.length > 0) {
    await env.FILES.delete(old);
  }
  await env.FILES.put(
    buildSweepKey,
    JSON.stringify(
      listed.truncated
        ? { prefix, cursor: listed.cursor }
        : {
            prefix:
              prefix === buildCachePrefix
                ? packageFilesPrefix
                : buildCachePrefix,
          }
    )
  );
  return { done: listed.objects.length, full: listed.truncated };
};

/** How long the compiler's and the type checker's calls may take, one after the other. */
const buildMs = (runner: PlatformRunner): number =>
  runner.callMs("compiler") + runner.callMs("type-checker");

/** `files` as a build is handed them: the App's packages' text in place of their key (`Selected.packages`). */
const handedFiles = async (
  files: AppFiles,
  packages: (() => Promise<string>) | undefined
): Promise<AppFiles> =>
  packages === undefined
    ? files
    : { ...files, [packageModulesFile]: await packages() };

/**
 * A build of the files `select` picks, the only ones it reads: limited
 * first, so the limits bound the hashing and sending too. From the cache
 * (build-cache.ts), or built by the compiler and kept there. A failed
 * build is kept too, where the files alone failed it (`runCompiler`): the
 * same files fail the same way with the same compiler, so an App that
 * doesn't build can't start the compiler on every request. A build that
 * throws isn't kept. Two requests in one isolate share one compile
 * (`buildsRunning`).
 */
const cachedBuild = async <Build>(
  env: BuildEnv,
  kind: BuildKind,
  appFiles: AppFiles,
  { select, packages, types, manifest }: Selected,
  /** Whose build it is: the App's ID, or an independent workflow's. */
  whose: string,
  { profile = "production", typesRequired }: BuildOptions = {}
): Promise<WithManifest<Build | FailedBuild>> => {
  const files = select(appFiles);
  const tooMuch = limitsOf(kind)(files);
  if (tooMuch.length > 0) {
    return { ok: false, diagnostics: tooMuch, packagesManifest: manifest };
  }
  // The compiler parses, transforms and type-checks App source, and
  // TypeScript's checker alone can be held for good by a type built to
  // recurse, whatever the source's size: it runs only where it is bounded
  // (sandbox/platform-sandbox.ts). Where nothing bounds it, refused before the
  // cache is read: a deployment where nothing compiles has nothing cached
  // to serve.
  const runner = platformRunner(env, whose);
  // Under the call the build is, as well as its kind: a change to which
  // compiler call a kind makes (`compilerCalls`) builds again. Under its
  // profile too: a preview's build is never served as production's.
  const [callMethod, callTarget] = compilerCallOf(kind, profile);
  // A seal's apart: a build checked without the App's package types is
  // never kept, and a seal's never shares the run of one that may be.
  const cacheKey = await cacheKeyOf(`${kind}-build`, [
    callMethod,
    callTarget,
    profile,
    inOrder(files),
    ...(typesRequired === true ? ["types-required"] : []),
  ]);
  // Its predicate names `Build`, this function's type parameter, which the
  // rule doesn't count as captured (oxc-project/oxc#24336).
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const isBuild = (value: unknown): value is Build | FailedBuild =>
    isBuildShaped(value);
  const started = Date.now();
  const { text, outcome } = await sharedThroughCache(
    env,
    // One sub-owner's: another App building the same files builds them in
    // its own part of the builder's share, never on this one's (or with
    // its refusal). The cache itself is by content alone.
    whose,
    cacheKey,
    buildMs(runner),
    async () => {
      const answer = await runCompiler(
        env,
        runner,
        whose,
        kind,
        await handedFiles(files, packages),
        profile,
        types,
        typesRequired === true,
        manifest
      );
      if (!isBuild(answer.built)) {
        throw new TypeError(
          "The compiler answered something else than a build."
        );
      }
      return { text: JSON.stringify(answer.built), cache: answer.cache };
    }
  );
  // Assembly, transforms and execution are the compiler's own; this is
  // the cache's part: how a build came about, and how long it took.
  log.info("build.cache", {
    kind,
    profile,
    outcome: outcome satisfies CacheOutcome,
    ms: Date.now() - started,
  });
  noteStages({ [`${stageOf[kind]}Build`]: outcome });
  const built: unknown = JSON.parse(text);
  if (!isBuild(built)) {
    throw new TypeError("The compiler answered something else than a build.");
  }
  return { ...built, packagesManifest: manifest };
};

/**
 * A build of an App's code, with the key of the manifest of its approved
 * packages it was handed, as it was read (packages/build.ts
 * `appPackageModules`): null for none. Whoever finds one of its files
 * gone forgets that very manifest (build.ts `forgetManifests`), so the
 * next build asks the builder again.
 */
type WithManifest<Build> = Build & {
  readonly packagesManifest: string | null;
};

/**
 * What a build takes of an App's files (`select`), and the types of its
 * approved packages (`types`): none for an App with no approved packages,
 * or for code the host generated.
 */
interface Selected {
  /** Its files, the App's packages among them by their key alone (`packages`). */
  select: (files: AppFiles) => AppFiles;
  /** The key of the manifest of the App's packages it is handed, as read: null for none. */
  manifest: string | null;
  /** The text of the App's packages for it, only once it is built: what replaces their key in its files. */
  packages?: () => Promise<string>;
  types?: PackageTypesOf;
}

/**
 * `select`, handing the build of `appFiles` the App's approved packages
 * too, bundled for `target` down to what the files `scanned` picks take
 * of them, by default those it builds (packages/build.ts
 * `appPackageModules`): what its code may import of npm, and nothing
 * else.
 */
const withPackages = async (
  env: BuildEnv,
  app: string,
  target: PackageTarget,
  select: (files: AppFiles) => AppFiles,
  appFiles: AppFiles,
  scanned: (files: AppFiles) => AppFiles = select,
  /** The App's package types as its gate read them as it started (`BuildOptions.packageTypes`). */
  now?: PackageTypesNow
): Promise<Selected> => {
  // Refused where nothing bounds a build, before anything is read: as
  // the build itself would be.
  sessionHost(env);
  const bundled = await appPackageModules(env, app, target, scanned(appFiles));
  if (bundled === undefined) {
    return { select, manifest: null };
  }
  // Read only should a check run: a kept build needs none. Of the graph
  // bundled, never chosen again; as the gate read them, where one did,
  // and none where its approval was another.
  const typesOf = async (): Promise<PackageTypesNow | undefined> => {
    if (now === undefined) {
      return await packageTypesOf(env, app, bundled.graphHash);
    }
    return now.graphHash === bundled.graphHash ? now : undefined;
  };
  let types: Promise<PackageTypesNow | undefined> | undefined;
  return {
    // Keyed by what stands for the packages, so a build kept in the build
    // cache is found with no call of the App's object.
    select: (files) => ({
      ...select(files),
      [packageModulesFile]: bundled.key,
    }),
    packages: bundled.text,
    types: async () => await (types ??= typesOf()),
    manifest: bundled.manifestKey,
  };
};

/**
 * Builds an App's pages into ES modules and their CSS, in the compiler's
 * isolate. The modules import the release's kit modules (`kitFiles(env.ASSETS)`);
 * `pages` in the result names the ones each page needs. A build is
 * cached in R2.
 */
export const buildPages = async (
  env: BuildEnv,
  appFiles: AppFiles,
  /** Whose build it is: the App's ID. */
  whose: string,
  options?: BuildOptions
): Promise<WithManifest<PageBuild>> =>
  await cachedBuild<PageBuild>(
    env,
    "page",
    appFiles,
    await withPackages(env, whose, "browser", buildFiles, appFiles),
    whose,
    options
  );

/**
 * An App's server code with its tests: what `buildAppCode` reads, and
 * with `inspectAppCode`'s (a part of it) all a seal compiles and inspects.
 */
export const appCodeAndTestFiles = (files: AppFiles): AppFiles => ({
  ...appTestFiles(files),
  ...appCodeFiles(files),
});

/**
 * Builds an App's server code of spec 8's layout (its schema, values,
 * registration and functions, with the modules the host generated for it
 * under `.grasp/`) into ES modules, in the compiler's isolate, each file
 * held to what its kind may import. Cached in R2 like the others: the
 * generated modules are among the files the key hashes.
 */
export const inspectAppCode = async (
  env: BuildEnv,
  appFiles: AppFiles,
  /** Whose build it is: the App's ID. */
  whose: string,
  options?: BuildOptions
): Promise<WithManifest<AppCodeBuild>> =>
  await cachedBuild<AppCodeBuild>(
    env,
    "app-inspect",
    appFiles,
    // Its packages taken by what its tests import too, as its check's
    // and its seal's are (`appCodeAndTestFiles`): one manifest for all
    // three, so a change asks the builder once.
    await withPackages(
      env,
      whose,
      "worker",
      appCodeFiles,
      appFiles,
      appCodeAndTestFiles
    ),
    whose,
    options
  );

/**
 * Builds an App's server code of spec 8's layout as `inspectAppCode` does,
 * then type-checks it against the SDK's server side, with the host's
 * generated modules among its files and no DOM (the compiler's
 * `buildAppCode`): its modules, or why it fails, type errors included.
 * What a seal holds a release to. Cached in R2 like the others.
 */
export const buildAppCode = async (
  env: BuildEnv,
  appFiles: AppFiles,
  /** Whose build it is: the App's ID. */
  whose: string,
  options?: BuildOptions
): Promise<WithManifest<AppCodeBuild>> =>
  await cachedBuild<AppCodeBuild>(
    env,
    "app",
    appFiles,
    await withPackages(
      env,
      whose,
      "worker",
      appCodeAndTestFiles,
      appFiles,
      appCodeAndTestFiles,
      options?.packageTypes
    ),
    whose,
    options
  );

/**
 * Builds an App's tests (`tests/**.ts`) into ES modules, in the
 * compiler's isolate, each held to what a test may import. Only the test
 * files become modules: what they import of the App comes from its
 * release (tests.ts). Cached in R2 like the others.
 */
export const buildAppTests = async (
  env: BuildEnv,
  appFiles: AppFiles,
  /** Whose build it is: the App's ID. */
  whose: string
): Promise<WithManifest<AppCodeBuild>> =>
  await cachedBuild<AppCodeBuild>(
    env,
    "app-tests",
    appFiles,
    // The packages its release was sealed with (`buildAppCode`): built
    // from what the same files take, so each module the tests load by
    // name is the one the release holds under it, byte for byte, one
    // copy shared with the App's code as a bundle has, and read from the
    // build cache.
    await withPackages(
      env,
      whose,
      "worker",
      appTestFiles,
      appFiles,
      appCodeAndTestFiles
    ),
    whose
  );

/**
 * Builds the module the host generated from a JSON workflow
 * (`.grasp/workflow.ts`, workflows/builds.ts) into one ES module, in the
 * compiler's isolate, type-checked against its SDK. Cached in R2 like the
 * others: the same generated module builds the same with the same
 * compiler, so identical definitions share one build.
 */
export const buildGeneratedWorkflow = async (
  env: BuildEnv,
  files: AppFiles,
  /** Whose build it is: the independent workflow's ID. */
  whose: string
): Promise<GeneratedWorkflowBuild> =>
  await cachedBuild<GeneratedWorkflowBuild>(
    env,
    "generated-workflow",
    files,
    { select: (all) => all, manifest: null },
    whose
  );

/**
 * Type-checks a JSON workflow's expressions against the types of what
 * they read (`scope`, which core writes from the workflow's schemas): one
 * run of the type checker's isolate (the compiler's `expressionTypeCheck`
 * builds it and reads its diagnostics), none when every expression failed
 * the subset already. Its diagnostics are cached in R2 like a build, by
 * the module checked: the same expressions in the same scope check the
 * same with the same release, so a draft's edit that changes none of them
 * checks nothing again.
 */
export const checkWorkflowExpressions = async (
  env: BuildEnv,
  scope: ExpressionScopeTypes,
  expressions: Record<string, TypedExpression>,
  /** Whose check it is: the independent workflow's ID. */
  whose: string
): Promise<ExpressionTypeCheck> => {
  const { request, checked } = expressionTypeCheck(scope, expressions);
  if (request === undefined) {
    return checked([]);
  }
  // The whole request, its compiler options too, which are core's
  // (expression-types.ts lives in core's bundle, not the compiler's).
  const started = Date.now();
  const runs = noRuns();
  const diagnostics = await cachedTypeCheck(
    env,
    platformRunner(env, whose),
    whose,
    request,
    "expressions",
    runs
  );
  noteChecks("expressions", 1, runs, Date.now() - started);
  // A check that couldn't run (tsrs failed, its answer unread) is no
  // verdict on the expressions: thrown (and never kept), for the
  // publication to be tried again (workflows/definition-checks.ts).
  const stop = stopOf(diagnostics);
  if (stop !== undefined) {
    throw new Error("The type checker couldn't check the expressions.", {
      cause: stop,
    });
  }
  return checked(diagnostics);
};

/** The details of a `*.build_failed` error: the version (null for a draft), and why. */
const buildFailureDetails = (
  version: number | null,
  { diagnostics }: FailedBuild
): NonNullable<ErrorPayload["details"]> => ({
  version,
  diagnostics: diagnostics.map(({ file, line, rule, message }) => ({
    file: file ?? null,
    line: line ?? null,
    category: diagnosticCategory(rule),
    message,
  })),
});

/** An App's pages, built: what a frame runs. */
export interface BuiltPage {
  code: FrameCode;
  /** Each page's address, as its route tree names it, `/` first (@grasp-os/compiler's route-tree.ts `RouteTree.pages`). */
  pages: string[];
  /** `code`'s hash under its profile (`pageArtifact`): what an admin approves. */
  artifact: string;
  /** The key of the manifest of its packages, as its build read it (`WithManifest`): null for none. */
  packagesManifest: string | null;
}

/**
 * These of `modules`, by name. A build names only modules it has or the
 * kit has, so one that is missing means the build and the kit are not of
 * one release: that fails here, not as an import the frame can't resolve.
 */
const pick = (
  modules: Record<string, string>,
  names: string[]
): Record<string, string> =>
  Object.fromEntries(
    names.map((name) => {
      const code = modules[name];
      if (code === undefined) {
        throw new Error(`The page's build names ${name}, which is missing.`);
      }
      return [name, code];
    })
  );

/**
 * The kit's files a page's kit modules (`names`, its closure's) are in
 * (`FrameCode.kit`), their code as this release has it, and which of them
 * its frame doesn't ask for as it opens (`lazyKit`). A published page's
 * frame names every name of each file it loads; a preview's names every
 * file of the kit, those its pages don't load yet left to load on demand:
 * an update that first imports one (the first chart, say) then comes in
 * through Refresh, as the frame's import map is fixed once it loaded,
 * rather than start the frame afresh.
 */
const kitOfClosure = async (
  assets: Fetcher,
  { files, lazy }: KitFiles,
  names: string[],
  profile: BuildProfile
): Promise<Pick<FrameCode, "kit" | "kitCode" | "lazyKit">> => {
  const loaded = [...new Set(Object.values(pick(files, names)))];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const kitCode = Object.fromEntries(
    await Promise.all(
      loaded.map(async (file) => {
        const code = await kitFileCode(assets, file);
        if (code === undefined) {
          throw new Error(
            `The kit's file ${file} is not among the static assets.`
          );
        }
        return [file, decoder.decode(code)] as const;
      })
    )
  );
  const kit =
    profile === "preview"
      ? files
      : Object.fromEntries(
          Object.entries(files).filter(([, file]) =>
            Object.hasOwn(kitCode, file)
          )
        );
  const unloaded = new Set(
    Object.values(kit).filter((file) => !Object.hasOwn(kitCode, file))
  );
  return {
    kit,
    kitCode,
    lazyKit: [
      ...lazy.filter((file) => Object.hasOwn(kitCode, file)),
      ...unloaded,
    ],
  };
};

/**
 * `modules`, a build's App modules, by the SHA-256 of their bytes, as a release
 * seals them (apps/pages/frame/builds.ts `SealedPages`).
 */
const moduleHashes = async (
  modules: Readonly<Record<string, string>>
): Promise<Record<string, string>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(modules).map(
        async ([name, code]) => [name, await sha256Hex(code)] as const
      )
    )
  );

/**
 * The hash of a page's code built for `profile`: what an admin
 * approves, and what its frame is kept under. The profile is part of
 * it, so a preview's artifact never passes for production's. Its App
 * modules are in it by the SHA-256 of their bytes (`moduleHashes`), as a
 * release seals them, and the kit's files by name, the hash of theirs
 * (`kitCode` is checked against it as it is archived).
 */
export const pageArtifact = async (
  profile: BuildProfile,
  {
    entry,
    runtime,
    modules,
    addresses,
    packages,
    packageGraph,
    kit,
    lazyKit,
    css,
  }: ArtifactCode
): Promise<string> =>
  await sha256Hex(
    canonicalJson({
      profile,
      code: {
        entry,
        runtime,
        modules,
        addresses,
        // Its packages' files by their bytes' SHA-256: what is approved is
        // what the frame loads, which checks those bytes
        // (apps/pages/frame/document.ts).
        packages,
        packageGraph: packageGraph ?? null,
        kit,
        lazyKit,
        css,
      },
    })
  );

/** Pages that built, with the key of their packages' manifest, if read. */
type SuccessfulPageBuild = PageBuild & {
  ok: true;
  packagesManifest?: string | null;
};

/**
 * What a frame runs of `build`, pages that built for `profile`: the App's
 * modules and the kit's files their closure reaches, in core's words,
 * with the artifact they are approved and staged by. A preview runs on
 * the preview kit (spec 19.2.1), which its build's closures name.
 */
export const framedPages = async (
  env: Env,
  build: SuccessfulPageBuild,
  profile: BuildProfile
): Promise<BuiltPage> => {
  const kit =
    profile === "preview"
      ? await kitPreviewFiles(env.ASSETS)
      : await kitFiles(env.ASSETS);
  const { entry, closure } = build;
  const code = {
    entry,
    runtime: kitModuleName(
      profile === "preview" ? previewRuntime : pageRuntime
    ),
    modules: pick(build.modules, closure.modules),
    addresses: pick(build.addresses, closure.modules),
    packages: closure.packages,
    ...(closure.packageGraph === undefined
      ? {}
      : { packageGraph: closure.packageGraph }),
    ...(await kitOfClosure(env.ASSETS, kit, closure.kitModules, profile)),
    css: build.css,
  };
  // Which code a frame runs, in core's words: what an admin approves,
  // what the frame's document runs and nothing else
  // (apps/pages/frame/document.ts), and what the page expects the frame to
  // say back once the pages have mounted (page-host.ts).
  return {
    code,
    pages: build.pages,
    artifact: await pageArtifact(profile, {
      ...code,
      modules: await moduleHashes(code.modules),
    }),
    packagesManifest: build.packagesManifest ?? null,
  };
};

/** What the bundler answers for a release's pages (@grasp-os/compiler's page-bundle.ts `PageBundle`). */
const bundledSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    modules: z.record(z.string(), z.string()),
    addresses: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/u)),
    entry: z.string(),
  }),
  z.strictObject({ ok: z.literal(false), refusals: z.array(z.string()) }),
]);

/**
 * `built`, App `app`'s pages built for a release (at `version`), bundled
 * as Vite builds for production (@grasp-os/compiler's page-bundle.ts):
 * the modules its frame loads, the entry's chunk, one per lazy route and
 * what they share, in place of one per file, so an open asks for a few
 * files rather than every one of the App's. A preview stays one module
 * per file, so a write loads only what it changed. Bundled in the
 * bundler's isolate, where the runner bounds it as it bounds a compile: a
 * stop at its own bounds fails the build (`page.build_failed`), any
 * other is `page.build_slow`, to try again. Pages esbuild fails fail the
 * build too, with its messages, which name the pages' modules by their
 * flat names.
 */
const bundledPages = async (
  env: Env,
  app: string,
  version: number | null,
  built: SuccessfulPageBuild
): Promise<SuccessfulPageBuild> => {
  const { closure } = built;
  let answer: unknown;
  try {
    answer = await platformRunner(env, app).run("bundler", "pages", [
      {
        modules: pick(built.modules, closure.modules),
        addresses: pick(built.addresses, closure.modules),
        entry: built.entry,
      },
    ]);
  } catch (error) {
    if (!(error instanceof PlatformBoundError)) {
      throw error;
    }
    if (!error.own) {
      throw pageErrors.create("page.build_slow");
    }
    throw pageErrors.create(
      "page.build_failed",
      buildFailureDetails(version, {
        ok: false,
        diagnostics: [
          {
            rule: "compile",
            severity: "error",
            message: `The pages couldn't be bundled within the bundler's bounds: ${error.message}`,
          },
        ],
      })
    );
  }
  const bundled = bundledSchema.parse(answer);
  if (!bundled.ok) {
    throw pageErrors.create(
      "page.build_failed",
      buildFailureDetails(version, {
        ok: false,
        diagnostics: bundled.refusals.map((message) => ({
          rule: "compile",
          severity: "error",
          message: `The pages couldn't be bundled: ${message}`,
        })),
      })
    );
  }
  if (bundled.entry !== built.entry) {
    throw new Error("The bundler answered pages of another entry.");
  }
  return {
    ...built,
    modules: bundled.modules,
    addresses: bundled.addresses,
    closure: { ...closure, modules: Object.keys(bundled.modules).toSorted() },
  };
};

/**
 * Builds the pages of an App's `files` (at `version`; null for a chat's
 * draft), within the build wait, the kit's modules too: whoever asked
 * hears `page.build_slow` rather than wait on a build that doesn't
 * answer, and `page.build_failed` when it doesn't build. A build the
 * compiler was stopped on at a bound (`runCompiler`) is one that didn't
 * finish, as a late one: `page.build_slow`, so whoever asked tries again
 * rather than take it for pages that don't build (a preview pinned on the
 * App's version in place of its draft, apps/drafts/preview.ts). They build
 * together, one single page app from their route tree, with what it
 * loads and nothing else: the App's and the kit's modules the routes
 * reach, a release's bundled within the same wait (`bundledPages`).
 * Files with no page build
 * nothing (the compiler would refuse them): `page.not_found`.
 */
export const versionPages = async (
  env: Env,
  files: Record<string, string>,
  version: number | null,
  /** Whose pages they are: the App's ID. */
  app: string,
  /** `preview` for an App's draft. */
  profile: BuildProfile,
  /** A seal's: checked with the App's package types, or not at all (`BuildOptions.typesRequired`). */
  options: Pick<BuildOptions, "typesRequired"> = {}
): Promise<BuiltPage> => {
  if (!Object.keys(files).some((path) => isPageFile(path))) {
    throw pageErrors.create("page.not_found");
  }
  const built = await withinBuildWait(env, async () => {
    const page = await buildPages(env, files, app, { profile, ...options });
    return profile === "production" && page.ok
      ? await bundledPages(env, app, version, page)
      : page;
  });
  if (built === "late" || (!built.ok && "stopped" in built)) {
    throw pageErrors.create("page.build_slow");
  }
  if (!built.ok) {
    throw pageErrors.create(
      "page.build_failed",
      buildFailureDetails(version, built)
    );
  }
  return await framedPages(env, built, profile);
};

/**
 * Where the App's gate keeps what a draft's pages builds made
 * (apps/drafts/gate.ts), of each module or each of its type check's parts: the
 * records it hands a build, by key, as their JSON text, of the keys the build
 * works out (`pageIncrementKeys`, `checkKeyOf`), and how it keeps what the
 * build made now and lets go of what it no longer uses.
 */
export interface PreviewRecords {
  reused: (keys: readonly string[]) => Record<string, string>;
  keep: (
    keys: readonly string[],
    fresh: Readonly<Record<string, string>>
  ) => void;
}

/** Whether `value` is what the compiler's `buildIncrementally` answers, its build aside. */
const isIncrementalBuild = (
  value: unknown
): value is IncrementalBuild<unknown> =>
  typeof value === "object" &&
  value !== null &&
  "built" in value &&
  "fresh" in value &&
  typeof value.fresh === "object" &&
  value.fresh !== null &&
  "metrics" in value &&
  typeof value.metrics === "object" &&
  value.metrics !== null;

/**
 * What a draft's pages in `appFiles` compile to for its preview, by its
 * App's gate (apps/drafts/gate.ts), as Vite's dev server compiles a module the
 * first time it is asked for and serves it from its cache after: it
 * reuses each module's transform the gate kept (`records`), which the
 * compiler checks against the key it works out itself, and transforms
 * the rest in the same call, with every gate but the type check, which
 * it answers how to run (`check`): in the type checker's isolate, once
 * the compiler has answered, so whoever asks stages the frame meanwhile.
 * Nothing of it is kept in R2: the gate keeps its records and its
 * verdict. A first build after a release transforms the whole App in one
 * call: an App at its limits (a million characters) takes 4.6–9.5 s and
 * 64–72 MB of heap on a laptop (GRA-1633), well within the call's CPU
 * time (`compilerTaskCpuMs`, 60 s) and the isolate's 128 MB. A build the
 * compiler was stopped on at a bound is one that didn't finish
 * (`stopped`), checked no further.
 */
export const compiledPreview = async (
  env: BuildEnv,
  /** Whose pages they are: the App's ID. */
  app: string,
  appFiles: AppFiles,
  records: PreviewRecords,
  /** What its type check's parts found before, by their keys (`checkKeyOf`). */
  checks: PreviewRecords,
  /** The App's package types as its gate read them as it started. */
  now?: PackageTypesNow
): Promise<{
  built: WithManifest<PageBuild | FailedBuild>;
  check: () => Promise<WithManifest<PageBuild | FailedBuild>>;
}> => {
  // The App's own files held to its limits first: one past them asks
  // nothing of its packages.
  const tooMuch = limitsOf("page")(buildFiles(appFiles));
  if (tooMuch.length > 0) {
    const refused = {
      ok: false as const,
      diagnostics: tooMuch,
      packagesManifest: null,
    };
    return {
      built: refused,
      check: async () => await Promise.resolve(refused),
    };
  }
  const {
    select,
    packages: packageText,
    types,
    manifest,
  } = await withPackages(
    env,
    app,
    "browser",
    buildFiles,
    appFiles,
    buildFiles,
    now
  );
  const files = await handedFiles(select(appFiles), packageText);
  const runner = platformRunner(env, app);
  // Hashed once: the records handed and kept are of these keys alone.
  const { modules: keyed } = await pageIncrementKeys(files, true);
  const keys = Object.values(keyed);
  // The records' text handed as an argument alone, never held in this
  // function's scope, which the type check's closure keeps alive: let go
  // of once the compiler answered, not held through the type check and
  // staging (at 2,000 files it is the warm gate's largest part, 14.5 MB).
  const compile = async (reuse: {
    modules: Record<string, string>;
  }): Promise<unknown> =>
    await timedStage(
      "pagesCompileMs",
      async () =>
        await runner.run("compiler", "buildIncrementally", [
          "preview-pages",
          files,
          reuse,
        ])
    );
  const started = Date.now();
  let answer: unknown;
  try {
    answer = await compile({ modules: records.reused(keys) });
  } catch (error) {
    if (!(error instanceof PlatformBoundError)) {
      throw error;
    }
    const stopped = stoppedBuild(error, manifest);
    return {
      built: stopped,
      check: async () => await Promise.resolve(stopped),
    };
  }
  if (!isIncrementalBuild(answer)) {
    throw new TypeError(
      "The compiler answered something else than an incremental build."
    );
  }
  const ran = Date.now();
  // Only a record of one of its own files under the key the build gives
  // that file is kept, so nothing is kept under a key it doesn't stand for.
  // Kept as the compiler answered it, its text: the compiler checks a
  // record again as it reuses it (`moduleRecordOf`).
  const { modules: fresh } = answer.fresh;
  records.keep(
    keys,
    Object.fromEntries(
      Object.entries(fresh).flatMap(([key, { path, text }]) =>
        keyed[path] === key ? [[key, text]] : []
      )
    )
  );
  const { metrics } = answer;
  noteStages({
    pagesCompiled: metrics.compiled,
    pagesReused: metrics.reused,
  });
  log.info("build.compile", {
    kind: "page",
    profile: "preview",
    // The compiler's run: transforms, checks and the CSS.
    executionMs: ran - started,
    ...(metrics satisfies BuildMetrics),
  });
  const unchecked = uncheckedOf(answer.built);
  const built = {
    // SAFETY: shaped as a build (`uncheckedOf`), of the target it was
    // asked for, whose code is core's own.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    ...(unchecked.built as PageBuild),
    packagesManifest: manifest,
  };
  return {
    built,
    check: async () => {
      const plan = unchecked.typeCheck;
      if (plan === undefined) {
        return built;
      }
      const checking = Date.now();
      const runs = noRuns();
      // Keyed by the types' head, their list and their object's hash:
      // their blob is read only should a part run, and a part run without
      // it is kept by no one.
      const handle = await types?.();
      const keyedBy: PackageTypesRequest | undefined =
        handle?.entry === undefined
          ? undefined
          : {
              ...handle.entry.list,
              size: handle.entry.size,
              sha256: handle.entry.sha256,
            };
      const requests = plan.requests.map((request) =>
        keyedBy === undefined ? request : { ...request, packages: keyedBy }
      );
      // Each part is kept by all its result depends on, so an edit runs
      // again only the parts whose files it changed; a check that couldn't
      // finish is kept by none. A part past the ceiling with its packages'
      // types is kept with what it finds without them (`checkedWithPackages`).
      const partKeys = await Promise.all(
        requests.map(async (request) => await checkKeyOf(request))
      );
      const kept = checks.reused(partKeys);
      const found: Diagnostic[][] = [];
      const made: Record<string, string> = {};
      // A part the checker was stopped on at a bound (`PlatformBoundError`)
      // ends the check unfinished; the parts checked before it are kept.
      let stop: PlatformBoundError | undefined;
      try {
        for (const [at, request] of requests.entries()) {
          const key = partKeys[at] ?? "";
          const text = kept[key];
          if (text !== undefined) {
            // SAFETY: a part's diagnostics, as this gate kept them.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            found.push(JSON.parse(text) as Diagnostic[]);
            continue;
          }
          // Its types whole, where it is keyed by them: none where their
          // blob can't be read now, which it then runs without, kept by no one.
          const packages =
            keyedBy === undefined
              ? undefined
              : // oxlint-disable-next-line no-await-in-loop -- one check at a time, as the checker's isolate runs them
                await handle?.types();
          const { packages: _keyed, ...loose } = request;
          // oxlint-disable-next-line no-await-in-loop -- as above
          const diagnostics = await checkedWithPackages(
            async (checked, read) =>
              await runTypeChecker(runner, checked, "pages", runs, read),
            packages === undefined
              ? loose
              : { ...request, packages: packages.request },
            packages?.read
          );
          found.push(diagnostics);
          if (
            stopOf(diagnostics) === undefined &&
            (keyedBy === undefined || packages !== undefined)
          ) {
            made[key] = JSON.stringify(diagnostics);
          }
        }
      } catch (error) {
        if (!(error instanceof PlatformBoundError)) {
          throw error;
        }
        stop = error;
      }
      checks.keep(partKeys, made);
      noteChecks("pages", found.length, runs, Date.now() - checking);
      if (stop !== undefined) {
        // What the compile and the parts checked found, as the check puts
        // them together (`withTypeCheck`), answered beside the stop.
        const { diagnostics: soFar = [] } = withTypeCheck<{
          ok: boolean;
          diagnostics?: Diagnostic[];
        }>(
          { built: { ok: true }, typeCheck: { ...plan, carries: true } },
          found
        );
        const stopped = stoppedBuild(stop, manifest);
        return {
          ...stopped,
          diagnostics: [...soFar, ...stopped.diagnostics],
        };
      }
      const checked = withTypeCheck(unchecked, found);
      // SAFETY: as `built` above, with its type check's diagnostics in.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      return { ...(checked as PageBuild), packagesManifest: manifest };
    },
  };
};

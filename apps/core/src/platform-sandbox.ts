import {
  loadAppCompiler,
  loadUltracite,
  connectorBuilderCode,
  platformCodeReadMs,
  appCompilerCode,
  specReaderCode,
  startConnectorBuilder,
  startAppCompiler,
  startSpecReader,
  loadTypeChecker,
  startTypeChecker,
  startUltracite,
  typeCheckerCode,
  ultraciteCode,
} from "@grasp-os/compiler";
import type { KeptLoader, PlatformCode } from "@grasp-os/compiler";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { quietLoader } from "@grasp-os/shared/quiet-loader";

import {
  functionCapability,
  noPlaceOf,
  runInSession,
  sandboxVerdictOf,
  sessionCallMs,
} from "./sandbox-session.ts";
import type { SessionArgument } from "./sandbox-session.ts";
import {
  callStub,
  SandboxUnavailableError,
  sandboxWaitMs,
  sessionHost,
} from "./sandboxed.ts";

// The release's platform code (the App compiler, Ultracite's lint, the
// connector builder, the file extractor), which reads hostile input (an
// App's source; a connector's files; uploads) without running it, run where it is bounded: on
// Cloudflare in a Dynamic Worker of core's own, whose CPU and memory the
// runtime bounds; on-prem in a session on the sandbox host
// (sandbox-session.ts), whose supervisor (scripts/workerd-sandbox.ts)
// kills the process past its CPU time, memory or wall-clock time. Plain
// workerd bounds nothing in core and runs a process's requests on one
// thread, so it never runs in core's own process there. Threat model, and
// how each is closed:
// - A type built to recurse holds TypeScript's checker for good, whatever
//   the source's size; a connector's files (a file that takes esbuild
//   over) hold the builder or fill its memory.
//   The runtime or the supervisor ends the call at its bound (its CPU
//   time, its wall-clock time, or `builderMemoryMib` of memory: more than
//   App code gets, as TypeScript needs it, and asked for by core alone),
//   and core reads why (`stopOf`, the one mapping of a stop to a verdict
//   wherever it ran) as a `PlatformBoundError`, and keeps serving
//   meanwhile, as nothing of it ran in core's process.
// - A stop the load caused is taken for the input's fault, and kept: a
//   page pinned as failed until the next release, a connector refused.
//   Only `cpu`, `memory` and `refused` are the input's own, whatever the
//   load (`PlatformBoundError.own`); a `deadline` (waits for the shared
//   machine count) or a `crashed` process (the kernel's OOM killer, which
//   a full cgroup sends to any process) is never kept as the input's
//   verdict. A process that ended itself (V8 at its heap limit) is
//   `memory`: the supervisor tells the two apart by how it died.
// - On Cloudflare an App's builds share one warm isolate (one per App and
//   release, so another App's builds never share its limits), and one of
//   its heavy builds could get another of its pages kept as failed. A
//   stop there is tried once more in a fresh isolate of the build's own,
//   and only that is kept.
// - The input is made to stop the same way on Cloudflare and on-prem but
//   is judged differently, so one path recompiles a page on every view
//   at 60 s of CPU, or refuses a connector the other accepts. Both run
//   through one runner (`platformRunner`), whose stops map to the same
//   verdicts.
// - One shared build multiplies under load: every request asking for it
//   starts its own. Requests share one build (`sharedRun`), which runs on
//   past a request cancelled under it; one that dies without settling
//   (an object reset) is replaced once, after as long as the call's own
//   bounds allow (`PlatformRunner.callMs`).
// - Builds take every sandbox process, starving App code (or App code
//   starves builds). Each kind runs as one owner of its own
//   (`platform:builder`, `platform:extractor`), held to the supervisor's
//   per-owner share of the pool like any App; past it, or with the pool
//   full, the call is refused as the sandbox unavailable, before it
//   started (`noPlaceOf`), never as the input's fault.
// - One App's builds take the whole builder's share (many distinct
//   pages, or builds that run to their deadline, which isn't cached),
//   so every other App's are refused as busy. Each build names whose it
//   is (`platformRunner`'s `whose`, the App or independent workflow, from
//   core's own record), sent as the session's sub-owner; the supervisor
//   holds one sub-owner to part of its owner's share, places and waiting
//   room both (`maxPerSubOwner`, half of it, at least one), leaving the
//   rest to other Apps. A build with no place asks again within the
//   build wait (`askingForPlace`), so a save's three compiles wait for
//   the App's part rather than be refused. The part is per App, not per
//   author: an App's builders share it (accepted, GRA-563). Only core
//   reaches the supervisor's socket, so no
//   App names another's sub-owner. Enforced there rather than in core,
//   where builds run in many isolates and objects, and with no queue of
//   its own: the supervisor holds the places already.
// - One owner's build reaches another's, or an App's code. A program is
//   kept loaded between calls only as hosted keeps it warm (`programKey`):
//   the compiler, the type checker and Ultracite once per release, the
//   connector builder and the spec reader never. Its process serves its program's
//   calls alone, one at a time, never another program's or App code, and
//   goes after a stop, after its most calls, past its memory once a call
//   ended, or when idle (scripts/workerd-sandbox.ts). What it keeps
//   between calls is the program's own module state, which keeps nothing
//   of an App's input (`programKey`). The isolate gets no env and no
//   network, as App code doesn't.
// - The platform code is far larger than a session's message (the compiler
//   and what it knows of the kit, about 15 MB; esbuild's WebAssembly, about
//   12 MB), and not all JavaScript. Core hands it over as its sizes and the
//   sandbox host reads it a chunk at a time, in order and once
//   (`inOrderReader`); it takes only so many modules, and only so much
//   (on-prem/sandbox-session.ts). The one flag a call may add is
//   `nodejs_compat`, which the compiler needs.
// Chosen over keeping the platform modules on the sandbox host itself:
// holding them there would put the compiler in every process of the pool
// (App code's too), and tie the supervisor to the release's build output.
// Core hands a program over on the first call of each process that keeps
// it (its key names its bytes: `keyOfCode`),
// and none of it on the calls after, as Cloudflare's Loader asks for a
// warm isolate's code only to start it (`startAppCompiler`).

/** What builds run as on the sandbox host: one owner of their own. */
export const builderOwner = "platform:builder";

/**
 * The resident memory a build's process may use, in MiB: what the
 * supervisor allows at most by default. TypeScript's checker, on plain
 * workerd with no heap limit to collect against, grows well past the
 * 128 MB Cloudflare's isolate holds it to: about 400 MB for one page.
 */
const builderMemoryMib = 1024;

/** The verdicts the input reaches whatever the load: no retry changes them. */
const ownVerdicts = new Set(["cpu", "memory", "refused"]);

/** The verdicts the load can make the input reach: tried again, never kept. */
const loadVerdicts = new Set(["deadline", "crashed"]);

/** The sandbox ended platform code for what it was handed: its own bound, and why. */
export class PlatformBoundError extends Error {
  override name = "PlatformBoundError";
  /**
   * Which bound: `cpu`, `memory` or `refused` (it answered or sent more
   * than a session takes), which the input reaches whatever the load; or
   * `deadline` (wall-clock time) or `crashed`, which the load can make it
   * reach.
   */
  readonly verdict: string;
  /** Whether the input reaches it whatever the load: a verdict to keep. */
  readonly own: boolean;

  constructor(message: string, options: ErrorOptions & { verdict: string }) {
    super(message, options);
    this.verdict = options.verdict;
    this.own = ownVerdicts.has(options.verdict);
  }
}

/**
 * The wall-clock time a call may take on the sandbox host: `defaultMs`,
 * or less where tests set `SANDBOX_DEADLINE_MS`.
 */
export const platformWallMs = (
  env: Pick<Env, "SANDBOX_DEADLINE_MS">,
  defaultMs: number
): number => {
  const set = Number(env.SANDBOX_DEADLINE_MS);
  return Number.isInteger(set) && set > 0 && set < defaultMs ? set : defaultMs;
};

/**
 * How the runtime says it stopped a Loader isolate over its limits, and
 * nothing else: exactly "Worker exceeded CPU time limit." or "Worker
 * exceeded memory limit.", never a message that only mentions them (a
 * file a hostile connector names, a path a compiler error quotes).
 */
const overLimit = /^Worker exceeded (?<limit>CPU time|memory) limit\.?$/u;

/** The verdict for each limit the runtime names. */
const limitVerdicts = new Map([
  ["CPU time", "cpu"],
  ["memory", "memory"],
]);

/**
 * What `error`, which ended a call of platform code, says of how it was
 * stopped: the {@link PlatformBoundError} or the place refused, or
 * `error` itself when it wasn't stopped (the code threw). `inCore` for a
 * call in core's own Loader, where only the runtime's message says it; a
 * message never counts on the sandbox host, where the supervisor's
 * verdict does and the code's own message could say anything.
 */
const stopOf = (error: unknown, inCore: boolean): unknown => {
  const message = error instanceof Error ? error.message : String(error);
  const limit = inCore ? overLimit.exec(message)?.groups?.limit : undefined;
  const verdict = limitVerdicts.get(limit ?? "") ?? sandboxVerdictOf(error);
  if (
    verdict !== undefined &&
    (ownVerdicts.has(verdict) || loadVerdicts.has(verdict))
  ) {
    return new PlatformBoundError(message, { cause: error, verdict });
  }
  if (verdict === "busy") {
    // Its owner holds as many sessions as it may: nothing the input did,
    // and refused before anything ran.
    return new SandboxUnavailableError(message, {
      cause: error,
      status: 429,
      started: false,
    });
  }
  return error;
};

/**
 * What `call` answers, a call of platform code in a Loader isolate of
 * core's own: a stop at the isolate's limits thrown as
 * {@link PlatformBoundError}, as the sandbox host's are.
 */
export const boundedInCore = async (
  call: () => Promise<unknown>
): Promise<unknown> => {
  try {
    return await call();
  } catch (error) {
    throw stopOf(error, true);
  }
};

/** Platform code as the sandbox host runs it, and as whom. */
export interface PlatformCall {
  readonly method: string;
  readonly args: readonly SessionArgument[];
  readonly wallMs: number;
  /** Who it runs as: an owner of the platform's own (`builderOwner`). */
  readonly owner: string;
  /** Whose build it is, within that owner's share (an App's ID). */
  readonly subOwner?: string;
  /** Its process's memory, where it needs more than App code gets. */
  readonly memoryMib?: number;
  /**
   * The key its program is kept loaded under between calls
   * (`programKey`), for a program kept so; none for one loaded fresh.
   */
  readonly program?: string;
}

/**
 * What `method` of `code`'s default entrypoint answers for `args`, run on
 * the sandbox host in a session of its own. Throws
 * {@link PlatformBoundError} when the sandbox ended it at a bound,
 * {@link SandboxUnavailableError} when it had no place for it (429,
 * `started: false`) or didn't answer, and whatever the platform code
 * threw otherwise.
 */
export const runPlatformCode = async (
  host: Fetcher,
  code: PlatformCode,
  { method, args, wallMs, owner, subOwner, memoryMib, program }: PlatformCall
): Promise<unknown> => {
  try {
    return await runInSession(host, {
      ...(program === undefined ? {} : { program }),
      mainModule: code.mainModule,
      modules: {},
      platformModules: code.modules,
      nodejsCompat: code.nodejsCompat,
      entrypoint: "default",
      method,
      args,
      cpuMs: code.cpuMs,
      wallMs,
      ...(memoryMib === undefined ? {} : { memoryMib }),
      owner,
      ...(subOwner === undefined ? {} : { subOwner }),
    });
  } catch (error) {
    throw stopOf(error, false);
  }
};

/** The platform programs a runner runs, by name. */
export type PlatformProgram =
  | "compiler"
  | "type-checker"
  | "ultracite"
  | "connector-builder"
  | "spec-reader";

/**
 * The wall-clock time a call of each program may take on the sandbox host,
 * loading it included: past its CPU time (`compilerTaskCpuMs`, 60 s, for
 * each), which bounds the work. The compiler's, the type checker's and
 * Ultracite's are past the build wait too (pages.ts), so a late build
 * still lands in the cache; the connector builder's and the spec
 * reader's take in loading a fresh program and the reads of their input.
 */
const programWallMs: Record<PlatformProgram, number> = {
  compiler: 75_000,
  "type-checker": 75_000,
  ultracite: 75_000,
  "connector-builder": 90_000,
  "spec-reader": 90_000,
};

/** What a runner reads from core's env. */
export type PlatformEnv = Pick<
  Env,
  | "ASSETS"
  | "LOADER"
  | "RUNTIME_PROFILE"
  | "SANDBOX_DEADLINE_MS"
  | "SANDBOX_HOST"
  | "SANDBOX_IN_PROCESS"
>;

/** The release's platform code, run where it is bounded. */
export interface PlatformRunner {
  /**
   * What `method` of `program` answers for `args`: values, and functions
   * the program may call back. Throws as {@link runPlatformCode} does,
   * wherever it runs. With `once`, a stop at the call's own CPU time is
   * thrown as it is, never tried again in a fresh isolate: for a caller
   * whose own retry it is (`callSplitting`). Any other stop in a warm
   * isolate is still tried once in a fresh one, as another call can cause
   * it.
   */
  readonly run: (
    program: PlatformProgram,
    method: string,
    args: readonly unknown[],
    options?: { readonly once?: boolean }
  ) => Promise<unknown>;
  /**
   * The longest one call of `program` may take here, from reading its code
   * to its end, every bound and wait included: how long something waiting
   * on another request's call waits before taking it for abandoned.
   */
  readonly callMs: (program: PlatformProgram) => number;
}

/**
 * What `method` of `entrypoint` answers for `args` in a Loader isolate,
 * a stop at the isolate's limits thrown as {@link PlatformBoundError}.
 */
const loaderCall = async (
  entrypoint: unknown,
  method: string,
  args: readonly unknown[]
): Promise<unknown> =>
  await boundedInCore(async () => await callStub(entrypoint, method, args));

/**
 * A program that runs warm in a named isolate (`startAppCompiler`), and
 * how it starts in a fresh one of a call's own. `whose` names the isolate
 * of one App's calls, for a program that keeps one per App.
 */
interface WarmProgram {
  readonly start: (
    loader: KeptLoader,
    assets: Fetcher,
    whose?: string
  ) => unknown;
  readonly load: (loader: WorkerLoader, assets: Fetcher) => Promise<unknown>;
}

/** The programs loaded fresh for each run, never kept warm. */
type FreshProgram = "connector-builder" | "spec-reader";

/** Whether `program` is loaded fresh for each run (`FreshProgram`). */
const isFresh = (program: PlatformProgram): program is FreshProgram =>
  program === "connector-builder" || program === "spec-reader";

/** The programs that run warm in core's own Loader, by name. */
const warmPrograms: Record<
  Exclude<PlatformProgram, FreshProgram>,
  WarmProgram
> = {
  compiler: { start: startAppCompiler, load: loadAppCompiler },
  "type-checker": { start: startTypeChecker, load: loadTypeChecker },
  ultracite: { start: startUltracite, load: loadUltracite },
};

/**
 * What a program kept warm answers (`warm`: a warm isolate in core's
 * Loader, or a process kept for it on the sandbox host), or, once that was
 * stopped at a bound, what a fresh one answers (`fresh`): a stop there may
 * be another call's doing (the memory it left, or shares), and only a
 * fresh one's is the call's alone. With `once`, a stop at the call's own
 * CPU time is thrown as it is: the runtime and the supervisor count each
 * call's CPU on its own, so that stop is the call's wherever it ran.
 */
const warmThenFresh = async (
  warm: () => Promise<unknown>,
  fresh: () => Promise<unknown>,
  once: boolean
): Promise<unknown> => {
  try {
    return await warm();
  } catch (error) {
    if (
      !(error instanceof PlatformBoundError) ||
      (once && error.verdict === "cpu")
    ) {
      throw error;
    }
    return await fresh();
  }
};

/** How many calls one of `program`'s may make: two for a program kept warm (`warmThenFresh`). */
const callsOf = (program: PlatformProgram): number =>
  isFresh(program) ? 1 : 2;

/**
 * The runner in core's own Loader. On Cloudflare the compiler runs warm in
 * an isolate named for `whose` builds (`startAppCompiler`), so no other
 * App's builds share its limits; the App's own builds do, and one heavy
 * build beside another can stop both. Cloudflare unloads an isolate left
 * idle, so one per App costs only the Apps that build. Plain workerd
 * (tests and local development; on-prem builds on the sandbox host)
 * unloads no named isolate while the process runs and enforces no limits
 * of an isolate's: one per App there is a compiler of over 100 MB kept
 * for every App ever built, until the process runs out of heap, so every
 * App's builds share one. The type checker and Ultracite's lint each run
 * warm in one isolate per release that every App's calls share
 * (`startTypeChecker`, `startUltracite`). A stop in a warm isolate is
 * tried once more in a fresh isolate of the call's own (`loadAppCompiler`,
 * `loadTypeChecker`), whose stop is the call's alone, and only that is
 * answered: a build is never kept as failed for what another did. The
 * connector builder runs in a fresh isolate per runner, so nothing one
 * connector's files leave in memory is there for the next, and its stops
 * are its own already. The spec reader runs in a fresh isolate per call: a spec is
 * hostile input, and nothing one leaves is there for the next.
 */
const inCore = (env: PlatformEnv, whose: string): PlatformRunner => {
  let builder: ReturnType<typeof startConnectorBuilder> | undefined;
  const shared = async (
    { start, load }: WarmProgram,
    method: string,
    args: readonly unknown[],
    once: boolean
  ): Promise<unknown> =>
    await warmThenFresh(
      async () =>
        await loaderCall(
          start(
            quietLoader(env.LOADER),
            env.ASSETS,
            env.RUNTIME_PROFILE === "cloudflare" ? whose : undefined
          ),
          method,
          args
        ),
      async () =>
        await loaderCall(
          await load(quietLoader(env.LOADER), env.ASSETS),
          method,
          args
        ),
      once
    );
  return {
    run: async (program, method, args, options) => {
      if (program === "spec-reader") {
        return await loaderCall(
          await startSpecReader(quietLoader(env.LOADER), env.ASSETS),
          method,
          args
        );
      }
      if (program !== "connector-builder") {
        return await shared(
          warmPrograms[program],
          method,
          args,
          options?.once === true
        );
      }
      builder ??= startConnectorBuilder(quietLoader(env.LOADER), env.ASSETS);
      return await loaderCall(await builder, method, args);
    },
    // No wall-clock bound in core: the runtime bounds each call's CPU.
    // A warm program's call is tried again at most once (`callsOf`). The
    // compiler's, the type checker's and Ultracite's are bound by their CPU
    // time alone, as they compute and wait on nothing; the connector
    // builder's and the spec reader's as long as one may take on the
    // sandbox host, as each loads a fresh program first.
    callMs: (program) =>
      callsOf(program) *
      (platformCodeReadMs +
        (isFresh(program)
          ? sessionCallMs(programWallMs[program])
          : platformLimits.compilerTaskCpuMs)),
  };
};

/** The code of each program, as the sandbox host loads it. */
const programCode: Record<
  PlatformProgram,
  (assets: Fetcher) => Promise<PlatformCode>
> = {
  compiler: appCompilerCode,
  "type-checker": typeCheckerCode,
  ultracite: ultraciteCode,
  "connector-builder": connectorBuilderCode,
  "spec-reader": specReaderCode,
};

/** `args` as a session carries them: values, and functions as capabilities. */
const sessionArgs = (args: readonly unknown[]): SessionArgument[] =>
  args.map((arg) =>
    typeof arg === "function"
      ? {
          capability: functionCapability((...called: never[]): unknown =>
            Reflect.apply(arg, undefined, called)
          ),
        }
      : { value: arg }
  );

/**
 * How long a build asks again for a place in the builder's share while it
 * has none (`noPlaceOf`): as long as a caller waits for a build at most
 * (pages.ts, `buildWaitMs`), so a compile its own App's other builds
 * hold up waits its turn rather than fail.
 */
const placeWaitMs = 15_000;

/**
 * The longest one platform call waits for its place, every ask included
 * ({@link placeWaitMs}): what a caller that asks again past it counts as
 * one ask (app-tests.ts, a version's test build).
 */
export const platformPlaceWaitMs = placeWaitMs;

/** The longest a build waits between asks for a place. */
const placeRetryMs = 2000;

/**
 * The longest one ask may wait in the supervisor before it is refused: for
 * its owner's place, then for a process.
 */
const placeAskMs = 2 * sandboxWaitMs;

/**
 * Runs `build`, asking again while the supervisor has no place for it
 * (`noPlaceOf`: refused before anything ran, so nothing it was handed was
 * read), backing off up to {@link placeRetryMs}, for up to
 * {@link placeWaitMs}: the App's other builds (a save's other compiles,
 * or builds in other isolates) may hold its part of the share for a
 * moment. Holds nothing while it waits: a cancelled request's waits end
 * with it.
 */
const askingForPlace = async <T>(build: () => Promise<T>): Promise<T> => {
  const until = Date.now() + placeWaitMs;
  for (let wait = 250; ; wait = Math.min(wait * 2, placeRetryMs)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one ask at a time
      return await build();
    } catch (error) {
      // No ask starts that could still be waiting past the wait.
      if (!noPlaceOf(error) || Date.now() + wait + placeAskMs > until) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- backing off between asks
    await scheduler.wait(wait);
  }
};

/** `bytes` as lowercase hex. */
const hexOf = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * Each program's code hash, by the code core read for it (kept for the
 * isolate's life): the hash itself, never a pending one, which every
 * request and object of the isolate would share (`grasp(no-shared-io)`).
 */
const codeHashes = new WeakMap<PlatformCode, string>();

/**
 * The start of a SHA-256 over each of `code`'s modules' name, type and the
 * SHA-256 of its bytes, in order (each module hashed where it lies: no
 * copy of 30 MB of code in core's isolate), so a sandbox host keeps a
 * program loaded under a name that says what loads (a test's stand-in in
 * a program's place, a release's code). Made on its program's first call
 * in this isolate, then kept with its code; first calls at once each make
 * it (about 10 ms each), and they make the same.
 */
const hashOfCode = async (code: PlatformCode): Promise<string> => {
  const known = codeHashes.get(code);
  if (known !== undefined) {
    return known;
  }
  const parts = await Promise.all(
    Object.entries(code.modules).map(
      async ([name, { type, bytes }]) =>
        `${JSON.stringify(name)} ${type} ${hexOf(await crypto.subtle.digest("SHA-256", bytes))}`
    )
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(parts.join("\n"))
  );
  const made = hexOf(digest).slice(0, 24);
  codeHashes.set(code, made);
  return made;
};

/**
 * The key `program`'s code is kept loaded under on the sandbox host
 * between calls: the program and its code's hash (`hashOfCode`), one
 * process per program and release, every App's calls in turn, one at a
 * time. Side by side
 * with what hosted keeps warm in core's Loader (`inCore`):
 *
 * | Program | Hosted (Cloudflare Loader) | On-prem (sandbox host) |
 * | --- | --- | --- |
 * | Compiler | warm, one isolate per App and release (`startAppCompiler`), several calls at once | one process per release, one call at a time |
 * | Type checker | warm, one isolate per release, every App's checks, several at once (`startTypeChecker`) | one process per release, one call at a time |
 * | Ultracite | warm, one isolate per release, several at once (`startUltracite`) | one process per release, one call at a time |
 * | Connector builder | fresh per runner (`startConnectorBuilder`) | fresh per call: none kept |
 * | Spec reader | fresh per call (`startSpecReader`) | fresh per call: none kept |
 *
 * Hosted keeps a compiler per App so that one App's builds never share
 * another's CPU and memory limits; on-prem a process serves one call at a
 * time, so each call's limits are its own already, and the compiler is
 * shared as the type checker and Ultracite are on both (and as the
 * compiler is in core off Cloudflare). A stop on a kept process is tried
 * once more on a fresh one (`onHost`), as hosted tries a stop in its warm
 * isolate again in a fresh one. Stricter than hosted: no two calls ever
 * share a process at once; a process is kept only once core said its call
 * was over (it has the answer), so a call stopped at a bound, one whose
 * caller went away, or one that didn't answer takes its process with it,
 * where hosted keeps the warm isolate; and the supervisor replaces a
 * process after a number of calls, past a memory bound once a call ended,
 * or when idle (scripts/workerd-sandbox.ts). What survives between two
 * calls of one key is what survives in a warm isolate: the program's own
 * module state, which keeps nothing of an App's input, only what the kit
 * and the release decide or what is keyed by content alone (the type
 * checker's kit index, checker.ts; Ultracite's oxc instance,
 * ultracite-worker.ts; the compiler's Tailwind readings and suggestions,
 * keyed by class name, classes.ts).
 */
const programKey = async (
  program: PlatformProgram,
  code: PlatformCode
): Promise<string | undefined> =>
  isFresh(program) ? undefined : `${program}:${await hashOfCode(code)}`;

/**
 * The runner on the sandbox host: a session for each call, as
 * `platform:builder`, each of `whose` builds within its share, asking
 * again for a place while it has none. Nothing is queued in core: work
 * can die without settling (an object reset), and a queue here would then
 * wait for a build that never ends; the supervisor's waiting room is the
 * one queue.
 */
const onHost = (
  env: PlatformEnv,
  host: Fetcher,
  whose: string
): PlatformRunner => {
  const wallMs = (program: PlatformProgram): number =>
    platformWallMs(env, programWallMs[program]);
  return {
    run: async (program, method, args, options) => {
      const code = await programCode[program](env.ASSETS);
      const passed = sessionArgs(args);
      const key = await programKey(program, code);
      const call = async (kept?: string): Promise<unknown> =>
        await askingForPlace(
          async () =>
            await runPlatformCode(host, code, {
              method,
              args: passed,
              wallMs: wallMs(program),
              owner: builderOwner,
              subOwner: whose,
              memoryMib: builderMemoryMib,
              ...(kept === undefined ? {} : { program: kept }),
            })
        );
      return key === undefined
        ? await call()
        : await warmThenFresh(
            async () => await call(key),
            async () => await call(),
            options?.once === true
          );
    },
    // Its place waited for too, beyond one call's own bounds (`callsOf`).
    callMs: (program) =>
      callsOf(program) *
      (platformCodeReadMs + placeWaitMs + sessionCallMs(wallMs(program))),
  };
};

/**
 * The runner of the release's platform code for `env`, building for
 * `whose` (the App, or the independent workflow, whose build it is; core's
 * own record, never App code's word): on the sandbox host where
 * `SANDBOX_HOST` is bound, held to that sub-owner's part of the builder's
 * share (scripts/workerd-sandbox.ts, `maxPerSubOwner`), so one App's
 * builds never keep every other App's out; else in core's Loader where the
 * runtime bounds it (`sessionHost`). Throws `SandboxUnavailableError`, at
 * once, where nothing bounds it: before anything is read or fetched for it.
 */
export const platformRunner = (
  env: PlatformEnv,
  whose: string
): PlatformRunner => {
  const host = sessionHost(env);
  return host === undefined ? inCore(env, whose) : onHost(env, host, whose);
};

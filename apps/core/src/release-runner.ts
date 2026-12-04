import {
  appModuleName,
  callRuntimeSource,
  compilerVersion,
  kitModuleName,
  serverRunner,
  serverEntryPath,
} from "@grasp-os/compiler";
import type { MutationStart, FunctionChannel } from "@grasp-os/runtime/host";
import { fileErrors } from "@grasp-os/shared/app-files";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { whenAborted } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  appErrorDetailsMaxBytes,
  appErrorMessageMaxLength,
  functionResultMaxBytes,
  serverLogLevels,
  serverLogMaxLines,
  serverLogMaxMessage,
} from "@grasp-os/shared/function-limits";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import type { ServerLog } from "@grasp-os/shared/pages";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import {
  isolateArgumentDepth,
  commitMaxInputBytes,
} from "@grasp-os/shared/stores";
import { waitUntil } from "cloudflare:workers";
import type { RpcTarget } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { callTimeoutMs } from "./app-call-timeout.ts";
import type { Release } from "./app-releases.ts";
import type { CallTree, RunnerCall } from "./call-tree.ts";
import type { OpenStore } from "./data-stores.ts";
import { sdkReleaseManifests } from "./db/core/schema.ts";
import { IsolateLostError } from "./function-host.ts";
import type { HostedApp, Runner } from "./function-host.ts";
import { hostJsonModule, hostJsonSource } from "./host-json.ts";
import {
  capability,
  runInSession,
  sessionEndedError,
} from "./sandbox-session.ts";
import type { NestedRun, SessionCall } from "./sandbox-session.ts";
import { sandbox } from "./sandbox.ts";
import { sessionHost } from "./sandboxed.ts";

// Running an App's server functions from its sealed release (spec 6, 8,
// 16, 32.6): the App's code runs in one isolate per App build and kind
// (`RunKind`: a live release's, a draft's preview's, an App's tests'),
// which the Loader keeps under that kind's, the App's and the build's
// name and every call of that build and kind shares, whoever makes it,
// one after another and at once.
// Cloudflare bills each Dynamic Worker it starts unnamed, and each name a
// day: so one build used all day is one a day, not one a call. Each call
// holds nothing but its own channel to core's function host
// (function-host.ts), which decides everything the call may do. Threat
// model, and how each is closed:
//
// - App code keeps something of one caller's for another's call (a value
//   in module state, a channel). Who calls, what they may read and write
//   (row rules, access checks), the call's budget of host calls, its
//   transaction and what it staged are core's, per invocation, never the
//   isolate's: the isolate learns who calls only by asking over the
//   call's channel. A channel kept past its call is refused by the host
//   (`function.ended`, function-channel.ts). Used from another call while
//   its own still runs, only workerd stops it: its binding of a request's
//   I/O to that request refuses the use. NOT closed: what one call of a
//   build leaves in module state or globals, the next call of that build
//   and kind finds, whoever makes it. App code that keeps one person's
//   rows there (a cache in a query, a module-level map) hands them to the
//   next person's call, past row rules, guest limits, read accounting and
//   erasure, and a running call can serve another call's requests over
//   its own channel. Each call's own module scope (the App's server code
//   evaluated afresh for every call in the same isolate) is the planned
//   close.
// - One call's time, randomness or console reaches another's: each call
//   gets its own through the async context it runs in (the runtime's
//   call-runtime.ts, `nodejs_als`), which core's modules put in place
//   before any App module loads, whatever SDK the release sealed. A
//   call's lines come back with its answer, never another's.
// - A call that throws, runs out of its CPU time or memory, breaks the
//   isolate for the next: a throw is the call's answer (`failed`), and
//   what code leaves uncaught is caught (@grasp-os/shared/quiet-isolate).
//   The runtime ends a call past its CPU time, and an isolate past its
//   memory, and the Loader starts the build's isolate again for the next
//   call. Calls of the build running in that isolate then fail with it:
//   one memory and one thread are shared, as on any Worker.
// - A kept isolate serves other code than the call was admitted under:
//   its name ends in its content hash, the release's manifest hash (which
//   names every module, the sealed SDK's, and the trust it was sealed
//   with) and a digest of core's modules (`runModulesDigest`), and in a
//   digest of its settings and the quiet wrapper (`quietLoader`'s
//   `kept`). A new build, a new platform release or new settings start
//   another isolate on the very next call.
// - Builds of other Apps or organisations share it: the name carries the
//   App's ID, a random one of one organisation's, which the manifest hash
//   names too, and each organisation's core has a Loader of its own, so
//   two never meet in one isolate. Nor do a build's kinds: a draft sealed
//   as the version it would become, or a version an App's tests run on
//   fixture data, never shares its live release's isolate.
// - App code reaches outside the host: its isolate has no network
//   (`globalOutbound: null`), no env and no importable one; its only way
//   out is the channel each call is handed.
// - An App reaches another App's store: nothing names a store but the
//   release, as the host sealed it, and the host's own record of that
//   binding (`loadRelease`). No request, reference or App code can.
// - A caller names a contract that isn't the one that runs: a reference
//   is only data, a name and a kind. It is resolved by name in the
//   release that answers (the App's current one, never one the caller
//   picks, so no caller reaches an older version's looser access), and
//   runs only if it names a public function there, of its kind, with
//   arguments that function's own validator accepts; otherwise it is
//   refused before any of its code runs.
// - A release changed since it was sealed, or between admission and run:
//   every load checks every hash (`loadRelease`), and the invocation runs
//   the code of the manifest it was admitted under, never source.
// - A request too large to bother with: the request comes as text, and
//   its bytes are bounded before it is parsed.
// - What crosses the isolate boundary is data both ways: a channel call
//   answers a settled value or failure (`IsolateChannel`), and the
//   function's own answer comes back as bounded JSON text, so nothing
//   depends on how RPC carries errors, and App code can't send core a
//   value larger than any answer may be.

/** The module that runs one function in its isolate. */
const runModule = "grasp-function.js";

/** The call runtime, as the release's compiler built it (`callRuntimeSource`). */
const callRuntimeModule = "grasp-call-runtime.js";

/**
 * The module that puts each call's own clock, randomness and console in
 * place (the runtime's call-runtime.ts): the run module's first import,
 * so it loads before any App module does.
 */
const callModule = "grasp-call.js";

const callMain = `import { installCallRuntime } from ${JSON.stringify(callRuntimeModule)};

export const runCall = installCallRuntime();
`;

/** The longest answer, in characters, an isolate hands back as text. */
const answerMaxLength = functionResultMaxBytes;

/**
 * The isolate's main module: the SDK's runner, over the invocation's
 * channel, each channel call's settled answer turned back into a value or
 * an error, and the function's own answer or failure sent back as data,
 * with what the call wrote. Everything in the isolate is untrusted, this
 * module too: core checks all of it again.
 */
const runMain = `import { runCall } from ${JSON.stringify(callModule)};
import { WorkerEntrypoint } from "cloudflare:workers";
import { runFunction } from ${JSON.stringify(kitModuleName(serverRunner))};
import { jsonAnswer } from ${JSON.stringify(hostJsonModule)};
import registered from ${JSON.stringify(appModuleName(serverEntryPath))};

const rebuilt = (settled) => {
  if (settled.ok) {
    return settled.value;
  }
  const error = new Error(settled.error.message);
  error.name = settled.error.name;
  if (settled.error.code !== undefined) {
    error.code = settled.error.code;
  }
  if (settled.error.details !== undefined) {
    error.details = settled.error.details;
  }
  throw error;
};

const channelOf = (remote) => ({
  read: async (request) => rebuilt(await remote.read(request)),
  write: async (request) => rebuilt(await remote.write(request)),
  call: async (kind, path, args) => rebuilt(await remote.call(kind, path, args)),
  permission: async (alias, method, args) => rebuilt(await remote.permission(alias, method, args)),
  emit: async (progress) => rebuilt(await remote.emit(progress)),
  people: async (name, args) => rebuilt(await remote.people(name, args)),
});

const bounded = (value, max) =>
  typeof value === "string" ? value.slice(0, max) : undefined;

const failed = (error) => {
  try {
    const details = error?.details === undefined ? undefined : JSON.stringify(error.details);
    return {
      ok: false,
      error: {
        name: bounded(error?.name, 100) ?? "Error",
        message: bounded(error?.message, ${appErrorMessageMaxLength + 1}) ?? "",
        ...(typeof error?.code === "string" ? { code: error.code.slice(0, 200) } : {}),
        ...(typeof details === "string" && details.length <= ${appErrorDetailsMaxBytes}
          ? { details }
          : details === undefined ? {} : { details: "null", detailsTooLarge: true }),
      },
    };
  } catch {
    return { ok: false, error: { name: "Error", message: "" } };
  }
};

const answered = async (path, args, remote) => {
  let value;
  try {
    value = await runFunction(registered, path, args, channelOf(remote));
  } catch (error) {
    return failed(error);
  }
  // Read as the host reads a value, before it is serialized: JSON alone
  // would turn NaN or an undefined in an array into a valid null. A
  // handler that returns nothing answers null, as Convex's do.
  let text;
  try {
    text = value === undefined ? "null" : jsonAnswer(value);
  } catch {
    return { ok: true, answer: "unreadable" };
  }
  if (typeof text !== "string") {
    return { ok: true, answer: "unreadable" };
  }
  if (text.length > ${answerMaxLength}) {
    return { ok: true, answer: "too_large" };
  }
  return { ok: true, answer: "json", text };
};

// Answers whatever happens in it, so a call the runtime itself ends is
// all that ever throws to core (\`IsolateLostError\`).
export class Run extends WorkerEntrypoint {
  async run(path, args, remote, start) {
    try {
      const { answer, lines } = await runCall(start, async () => await answered(path, args, remote));
      return { ...answer, lines };
    } catch (error) {
      return { ...failed(error), lines: [] };
    }
  }
}
`;

interface RunEntrypoint extends Rpc.WorkerEntrypointBranded {
  run: (
    path: string,
    args: Json,
    remote: RpcTarget,
    start: MutationStart | null
  ) => Promise<Settled>;
}

/** What the isolate answers, before core reads it: data, untrusted. */
interface Settled {
  readonly ok: boolean;
}

/** What one call wrote with `console`, as core reads it: untrusted. */
const linesSchema = z
  .array(
    z.strictObject({
      at: z.number(),
      level: z.enum(serverLogLevels),
      message: z.string().max(serverLogMaxMessage),
    })
  )
  .max(serverLogMaxLines);

/**
 * What the isolate answers, as core reads it: nothing of it trusted. Its
 * lines are read apart (`linesSchema`): lines past their bounds are
 * dropped, never the call's answer.
 */
const settledSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    answer: z.enum(["json", "too_large", "unreadable"]),
    text: z.string().max(answerMaxLength).optional(),
    lines: z.unknown(),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({
      name: z.string().max(100),
      message: z.string().max(appErrorMessageMaxLength + 1),
      code: z.string().max(200).optional(),
      details: z.string().max(appErrorDetailsMaxBytes).optional(),
      detailsTooLarge: z.literal(true).optional(),
    }),
    lines: z.unknown(),
  }),
]);

/** A failure as it crosses into the isolate: plain data. */
interface CrossingError {
  name: string;
  message: string;
  code?: string;
  details?: unknown;
}

/** `error`, a failure the channel raised, as data for the isolate. */
const crossing = (error: unknown): CrossingError => {
  if (!(error instanceof Error)) {
    return { name: "Error", message: "" };
  }
  const code: unknown = Reflect.get(error, "code");
  const details: unknown = Reflect.get(error, "details");
  return {
    name: error.name,
    message: error.message,
    ...(typeof code === "string" ? { code } : {}),
    ...(details === undefined ? {} : { details }),
  };
};

/** `work`'s answer or failure, as data. */
const settled = async (
  work: () => Promise<unknown>
): Promise<
  { ok: true; value: unknown } | { ok: false; error: CrossingError }
> => {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: crossing(error) };
  }
};

/**
 * What an App's isolate holds of its invocation's channel: the same
 * calls, each answering a settled value or failure as data, so the
 * failures the host raised (copies it keeps its own of) reach App code
 * whole, whatever RPC does with an error. Bounded as the channel is.
 */
const IsolateChannelTarget = boundedRpcTarget({
  depth: isolateArgumentDepth,
  size: commitMaxInputBytes,
});

/**
 * The channel as the isolate's calls reach it: its own checks take each
 * argument as unknown, whatever its declared types say.
 */
interface ArrivingChannel {
  readonly read: (request: unknown) => Promise<unknown>;
  readonly write: (request: unknown) => Promise<unknown>;
  readonly call: (
    kind: unknown,
    path: unknown,
    args: unknown
  ) => Promise<unknown>;
  readonly permission: (
    alias: unknown,
    method: unknown,
    args: unknown
  ) => Promise<unknown>;
  readonly emit: (progress: unknown) => Promise<unknown>;
  readonly people: (name: unknown, args: unknown) => Promise<unknown>;
}

class IsolateChannel extends IsolateChannelTarget {
  readonly #channel: ArrivingChannel;

  constructor(channel: FunctionChannel) {
    super();
    // SAFETY: the channel copies and checks every argument as it arrives
    // (function-channel.ts), whatever its declared types say.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    this.#channel = channel as ArrivingChannel;
  }

  async read(request: unknown): Promise<unknown> {
    return await settled(async () => await this.#channel.read(request));
  }

  async write(request: unknown): Promise<unknown> {
    return await settled(async () => await this.#channel.write(request));
  }

  async call(kind: unknown, path: unknown, args: unknown): Promise<unknown> {
    return await settled(
      async () => await this.#channel.call(kind, path, args)
    );
  }

  async permission(
    alias: unknown,
    method: unknown,
    args: unknown
  ): Promise<unknown> {
    return await settled(
      async () => await this.#channel.permission(alias, method, args)
    );
  }

  async emit(progress: unknown): Promise<unknown> {
    return await settled(async () => await this.#channel.emit(progress));
  }

  async people(name: unknown, args: unknown): Promise<unknown> {
    return await settled(async () => await this.#channel.people(name, args));
  }
}

/** JSON text the isolate sent, parsed, or undefined. */
const parsed = (text: string | undefined): unknown => {
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * The session each caller's call runs its functions in on-prem, by that
 * call (function-host.ts `CallTree`), while it's open: how to run one more
 * function in it.
 */
const openSessions = new WeakMap<CallTree, { run: NestedRun }>();

/**
 * Runs `sessionCall` in a sandbox session. A function nested in another
 * runs in the session of the function its caller named (in its process,
 * idle while it waits, taking none of the owner's share, as it would each
 * nested call deep enough to wait on a place its own callers hold), and
 * never in a session of its own: once that session is over, it's refused.
 * The function a caller named opens the session, open until every nested
 * call the function host started has settled, authorized or not yet.
 */
const inSession = async (
  host: Fetcher,
  sessionCall: SessionCall,
  { signal, call }: { signal?: AbortSignal; call?: RunnerCall }
): Promise<unknown> => {
  if (call?.nested === true) {
    const open = openSessions.get(call.tree);
    // Its call's session is over (it can't be, as the session waits for
    // every nested call started): a fresh process would escape the whole
    // call's CPU time and memory.
    if (open === undefined) {
      throw sessionEndedError();
    }
    return await open.run(sessionCall, signal);
  }
  if (call === undefined) {
    return await runInSession(
      host,
      sessionCall,
      signal === undefined ? {} : { signal }
    );
  }
  const { tree } = call;
  const entry: { run: NestedRun } = {
    run: async () => await Promise.reject(sessionEndedError()),
  };
  const { promise: answered, resolve: answer } =
    Promise.withResolvers<unknown>();
  const session = (async (): Promise<unknown> => {
    try {
      return await runInSession(
        host,
        tree.parentSession === undefined
          ? sessionCall
          : { ...sessionCall, parent: tree.parentSession },
        {
          ...(signal === undefined ? {} : { signal }),
          // Its call ID, for a call made on its functions' behalf.
          opened: (callId: string) => {
            tree.sessionOpened(callId);
          },
          nesting: {
            open: (run: NestedRun) => {
              entry.run = run;
              openSessions.set(tree, entry);
            },
            answered: answer,
            // Every nested call the function host started, those they
            // start too: from the moment it starts each (`CallTree`).
            drain: async () => {
              await tree.settled();
            },
            idle: () => tree.idle(),
          },
        }
      );
    } finally {
      // Ended however it did: no function runs in it any more. A run of
      // the named function again (stale reads) opened a session of its own.
      if (openSessions.get(tree) === entry) {
        openSessions.delete(tree);
      }
    }
  })();
  tree.holdSession(session);
  // Answered as the function answers. The session stays open behind it for
  // the calls the function started and didn't wait for, which the function
  // host waits for in turn, or gives up on at its deadline (`signal`).
  return await Promise.race([answered, session]);
};

/**
 * How an App's functions run: the sandbox, with `AsyncLocalStorage`
 * alone of Node.js (`nodejs_als`), which each call's own clock,
 * randomness and console are kept by (the runtime's call-runtime.ts), and
 * no env.
 */
const functionSandbox = {
  ...sandbox,
  compatibilityFlags: [...sandbox.compatibilityFlags, "nodejs_als"],
  env: {},
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/**
 * Whose calls of a build an isolate runs: a live release's, a draft's
 * preview's (a draft is sealed as the version it would become, so may
 * share a release's manifest), or an App's tests' (on fixture data, in
 * transactions no person's call has). Each its own isolate.
 */
export type RunKind = "release" | "draft" | "tests";

/**
 * A digest of the modules core adds to every build's isolate (the run
 * module, the call module, the host's JSON reader) and of the call
 * runtime, which the release's compiler (`compilerVersion`) names: made
 * once an isolate first needs it, as none of it changes before core does
 * (two first calls at once make the same one).
 */
let runModulesDigest: string | undefined;

/**
 * The isolate the Loader keeps (`quietLoader`'s `kept`) for `kind`'s calls
 * of the build of App `app` whose release's manifest hash is
 * `manifestHash`: its name, the kind's and the App's; its content hash,
 * the manifest hash and core's modules' digest (`runModulesDigest`), to
 * which `kept` adds the settings and the wrapper.
 */
const buildIsolateOf = async (
  kind: RunKind,
  app: string,
  manifestHash: string
): Promise<{ name: string; contentHash: string }> => {
  if (runModulesDigest === undefined) {
    const digest = await sha256Hex(
      JSON.stringify([compilerVersion, callMain, runMain, hostJsonSource()])
    );
    runModulesDigest = digest.slice(0, 24);
  }
  return {
    name: `app-functions:${kind}:${app}`,
    contentHash: `${manifestHash}:${runModulesDigest}`,
  };
};

/**
 * `given`, what a call of `method` wrote as its isolate handed it back, as
 * an App's server log keeps it: none where it isn't lines within their
 * bounds (`linesSchema`).
 */
const serverLogsOf = (given: unknown, method: string): ServerLog[] => {
  const lines = linesSchema.safeParse(given);
  return lines.success
    ? lines.data.map(({ at, level, message }) => ({
        at: new Date(at).toISOString(),
        level,
        message,
        method,
      }))
    : [];
};

/**
 * The runner of `release`: every call in the one isolate the Loader keeps
 * for the release's build (`buildIsolateOf`), loaded with the release's
 * verified modules and the SDK modules sealed with it (never the SDK the
 * host serves now), core's own modules beside them, with no network and an
 * empty env. On-prem it runs in a sandbox session (sandbox-session.ts),
 * its process killed past the CPU time Cloudflare's runtime would give it.
 */
export const releaseRunner =
  (
    env: Pick<
      Env,
      | "LOADER"
      | "ASSETS"
      | "SANDBOX_HOST"
      | "SANDBOX_IN_PROCESS"
      | "RUNTIME_PROFILE"
      | "APP_CALL_TIMEOUT_MS"
    >,
    release: Pick<Release, "manifestHash" | "modules" | "sdk">,
    /**
     * Whose release it is: the App, whose builds' isolates are named by
     * it, and which the sandbox caps per owner.
     */
    owner: string,
    /** Whose calls these are (`RunKind`): each kind its own isolate. */
    kind: RunKind,
    /**
     * Takes what a call of `path` wrote with `console`, if given
     * (a draft's preview, for the next check of it). None by default: a
     * live release's calls keep no App-written text.
     */
    logs?: (path: string, lines: ServerLog[]) => Promise<void>
  ): Runner =>
  async (path, args, channel, signal, call, start) => {
    // Read before the Loader is asked: what it reads to start the isolate
    // is in memory, so can't fail there, where the Loader would keep the
    // failure under the isolate's name for every later call. A failed read
    // fails this call alone. The platform's modules last: no App module
    // takes one's name.
    const modules: Record<string, string> = {
      ...release.modules,
      ...release.sdk,
      // The host's reading of what App code answers (host-json.ts).
      [hostJsonModule]: hostJsonSource(),
      [callRuntimeModule]: await callRuntimeSource(env.ASSETS),
      [callModule]: callMain,
      [runModule]: runMain,
    };
    const isolateChannel = new IsolateChannel(channel);
    // On-prem, in a sandbox session, where a busy loop costs only its own
    // process (sandbox-session.ts); on Cloudflare, whose runtime ends it
    // at the CPU limit, in the build's Loader isolate.
    const host = sessionHost(env);
    let answered: unknown;
    if (host === undefined) {
      const { name, contentHash } = await buildIsolateOf(
        kind,
        owner,
        release.manifestHash
      );
      const entrypoint = quietLoader(env.LOADER)
        .kept(
          name,
          contentHash,
          functionSandbox,
          async () =>
            // Nothing awaited that can fail: see `modules`.
            await Promise.resolve({ mainModule: runModule, modules })
        )
        .getEntrypoint<RunEntrypoint>("Run");
      answered = await Promise.race([
        (async () => {
          try {
            return await entrypoint.run(
              path,
              args,
              isolateChannel,
              start ?? null
            );
          } catch (error) {
            // `Run` answers everything as data: a throw is the runtime
            // ending its isolate (a neighbour's memory or CPU, an
            // eviction), which the host runs once more where it may.
            throw new IsolateLostError(error);
          }
        })(),
        // Given up on: settled at once, its call left to the runtime, as
        // nothing of core's is held for it.
        ...(signal === undefined ? [] : [whenAborted(signal)]),
      ]);
    } else {
      answered = await inSession(
        host,
        {
          mainModule: runModule,
          modules,
          entrypoint: "Run",
          method: "run",
          args: [
            { value: path },
            { value: args },
            { capability: capability(isolateChannel) },
            { value: start ?? null },
          ],
          owner,
          // Each call's own clock, randomness and console, as
          // `functionSandbox` gives it.
          asyncContext: true,
          cpuMs: sandbox.limits.cpuMs,
          // The host's own deadline ends the invocation before this
          // (function-host.ts), and frees the process (`signal`); this only
          // bounds the session.
          wallMs: callTimeoutMs(env),
        },
        { signal, call }
      );
    }
    const answer = settledSchema.safeParse(answered);
    if (!answer.success) {
      throw Object.assign(new Error("The isolate answered something else"), {
        unexpected: true,
      });
    }
    const { data } = answer;
    const lines = logs === undefined ? [] : serverLogsOf(data.lines, path);
    if (logs !== undefined && lines.length > 0) {
      // Behind the answer, never in its way: the lines are for a check of
      // the draft, and never the call's failure.
      waitUntil(
        (async () => {
          try {
            await logs(path, lines);
          } catch {
            // Nothing of the call's answer.
          }
        })()
      );
    }
    if (!data.ok) {
      const { name, message, code, details, detailsTooLarge } = data.error;
      // Details past their bound make the error one its contract doesn't
      // allow, as the host decides of any (function-host.ts).
      throw Object.assign(new Error(message), {
        name,
        ...(code === undefined ? {} : { code }),
        ...(details === undefined
          ? {}
          : {
              details:
                detailsTooLarge === true
                  ? "x".repeat(appErrorDetailsMaxBytes + 1)
                  : parsed(details),
            }),
      });
    }
    if (data.answer === "too_large") {
      // Past every bound: the host refuses it as any return too large.
      return "x".repeat(functionResultMaxBytes + 1);
    }
    return data.answer === "json" ? parsed(data.text) : undefined;
  };

/**
 * `release` as the function host runs it for `kind`'s calls, a call's
 * lines going to `logs`, if given.
 */
export const hostedRelease = (
  env: Env,
  release: Release,
  kind: RunKind,
  logs?: (path: string, lines: ServerLog[]) => Promise<void>
): HostedApp => ({
  manifest: release.app,
  run: releaseRunner(env, release, release.manifest.resourceId, kind, logs),
});

/** Every call of a store a release without tables doesn't have. */
const unbound = async (): Promise<never> =>
  await Promise.reject(versionErrors.create("version.store_unbound"));

/** A store for a release without tables: there is nothing to reach. */
export const noStore = (): OpenStore => ({
  // SAFETY: an ID no store has, for logs only: every call is refused.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  id: "none" as OpenStore["id"],
  applySchema: unbound,
  beginMigration: unbound,
  migrationRows: unbound,
  stageMigration: unbound,
  get: unbound,
  claim: unbound,
  commit: unbound,
  read: unbound,
  generations: unbound,
  history: unbound,
  stageImport: unbound,
  applyImport: unbound,
  tableFacts: unbound,
  filesUsable: async () => {
    await Promise.reject(fileErrors.create("file.unavailable"));
  },
});

/** Refuses with `version.revoked` once release `version` of `app` is revoked. */
export const requireNotRevoked = async (
  env: Env,
  app: AppId,
  version: number
): Promise<void> => {
  const row = await drizzle(env.DB)
    .select({ revokedAt: sdkReleaseManifests.revokedAt })
    .from(sdkReleaseManifests)
    .where(
      and(
        eq(sdkReleaseManifests.appId, app),
        eq(sdkReleaseManifests.version, version)
      )
    )
    .get();
  if (row === undefined) {
    throw versionErrors.create("version.not_sealed");
  }
  if (row.revokedAt !== null) {
    throw versionErrors.create("version.revoked");
  }
};

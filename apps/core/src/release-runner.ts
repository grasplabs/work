import {
  appModuleName,
  callRuntimeSource,
  compilerVersion,
  serverInstanceVersion,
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
import { errorFields, log } from "@grasp-os/shared/log";
import type { ServerLog } from "@grasp-os/shared/pages";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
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
import { buildCachePrefix, inOrder, throughCache } from "./build-cache.ts";
import type { CallTree, RunnerCall } from "./call-tree.ts";
import type { OpenStore } from "./data-stores.ts";
import { sdkReleaseManifests } from "./db/core/schema.ts";
import { IsolateLostError } from "./function-host.ts";
import type { HostedApp, Runner } from "./function-host.ts";
import { hostJsonModule, hostJsonSource } from "./host-json.ts";
import { platformRunner } from "./platform-sandbox.ts";
import {
  capability,
  runInSession,
  sessionEndedError,
} from "./sandbox-session.ts";
import type { NestedRun, SessionCall } from "./sandbox-session.ts";
import { sandbox } from "./sandbox.ts";
import { sessionHost } from "./sandboxed.ts";

// Running an App's server functions from its sealed release (spec 6, 8,
// 16, 32.6): the App's server code runs in one isolate per App and server
// code (its modules and the SDK sealed with them, whatever its pages),
// which the Loader keeps under the App's name and that code's hash. Every
// call of it shares that isolate, whoever makes it, one after another and
// at once: a live release's, a draft's preview's, the agent's own calls of
// the draft, an App's tests'. Cloudflare bills each Dynamic Worker it
// starts unnamed, and each name a day: so a build used all day is one a
// day, not one a call, and a draft change of its pages alone none. Each
// call holds nothing but its own channel to core's function host
// (function-host.ts), which decides everything the call may do. Threat
// model, and how each is closed:
//
// - App code keeps something of one caller's for another's call. Who
//   calls, what they may read and write (row rules, access checks), the
//   call's budget of host calls, its transaction and what it staged are
//   core's, per invocation, never the isolate's: the isolate learns who
//   calls only by asking over the call's channel. Module state is each
//   call's own: the App's server code, its packages and the SDK sealed
//   with it are evaluated afresh for every call (`instanceModule`, the
//   compiler's `buildServerInstance`), nested calls too, so a cache, a
//   map or a pool of randomness one call fills no other call finds.
// - App code keeps a channel: one kept past its call is refused by the
//   host (`function.ended`, function-channel.ts). Used from another call
//   while its own still runs, only workerd stops it: its binding of a
//   request's I/O to that request refuses the use.
// - Accepted, not closed: what any of the App's code writes to what every
//   call shares, the isolate's globals and built-in objects, the next call
//   finds: the App's own code, and its packages' and the sealed SDK's,
//   whether its builders mean it or not. A package that keeps a singleton
//   there (`globalThis.__cache ??= new Map()`; the SDK's zod keeps its
//   config and registry so) carries what one call put in it to the next,
//   whoever makes it; one that wraps a built-in as it loads wraps it again
//   on every call. Only the App's own calls meet so, and its builders see
//   all of its data anyway; freezing them breaks packages that patch them.
//   An App's tests' fixture reads and its live data meet only so too.
// - One call's time, randomness or console reaches another's: each call
//   gets its own through the async context it runs in (the runtime's
//   call-runtime.ts, `nodejs_als`), which core's modules put in place
//   before any App code runs. A call's lines come back with its answer,
//   never another's.
// - A call that throws, runs out of its CPU time or memory, breaks the
//   isolate for the next: a throw is the call's answer (`failed`), and
//   what code leaves uncaught is caught (@grasp-os/shared/quiet-isolate).
//   The runtime ends a call past its CPU time, and an isolate past its
//   memory, and the Loader starts the isolate again for the next call;
//   the host runs a query or a mutation it ended so once more
//   (`IsolateLostError`). Calls running in that isolate then fail with
//   it: one memory and one thread are shared, as on any Worker.
// - A kept isolate serves other code than the call was admitted under:
//   its name ends in its content hash, the hash of the release's server
//   code and a digest of core's modules (`runModulesDigest`), and in a
//   digest of its settings and the quiet wrapper (`quietLoader`'s
//   `kept`). New server code, a new platform release or new settings
//   start another isolate on the very next call.
// - Other Apps or organisations share it: the name carries the
//   deployment's ID (`deploymentOf`) and the App's, a random one of one
//   organisation's, so two never meet in one isolate.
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

/**
 * The release's server code as one module that evaluates it afresh for
 * each call (the compiler's `buildServerInstance`).
 */
const instanceModule = "grasp-server-instance.js";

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
import { instantiate } from ${JSON.stringify(instanceModule)};
import { jsonAnswer } from ${JSON.stringify(hostJsonModule)};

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

const answered = async ({ registered, runFunction }, path, args, remote) => {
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
      // The App's server code evaluated afresh for this call alone, so
      // nothing another call left in its module state reaches this one;
      // before the call's own clock and randomness are in place, as an
      // isolate of its own evaluated it before its call: what it does as
      // it loads draws on the platform's, and what it writes is no call's.
      let instance;
      await instantiate((registered, runFunction) => {
        instance = { registered, runFunction };
      });
      const { answer, lines } = await runCall(start, async () => await answered(instance, path, args, remote));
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
 * A digest of the modules core adds to every isolate (the run module, the
 * call module, the host's JSON reader) and of the call runtime, which the
 * release's compiler (`compilerVersion`) names: made once an isolate first
 * needs it, as none of it changes before core does (two first calls at
 * once make the same one).
 */
let runModulesDigest: string | undefined;

/** An App's server code as its isolate runs it: its hash, and its instance's module. */
export interface ServerCode {
  /** Of the release's server modules and the SDK sealed with them. */
  readonly hash: string;
  /** What evaluates all of it afresh for each call (`instanceModule`). */
  readonly instance: string;
}

/**
 * The deployment an isolate's name starts with: on Cloudflare, the client
 * this core is (`CLIENT_ID`, which the admin sets on every deploy), as the
 * documentation doesn't say whether a Loader's names are its script's or
 * its account's; a core without it runs no App code there. Elsewhere a
 * Loader is this process's alone (workerd's), one deployment's.
 */
const deploymentOf = (
  env: Pick<Env, "CLIENT_ID" | "RUNTIME_PROFILE">
): string => {
  if (env.RUNTIME_PROFILE !== "cloudflare") {
    return "workerd";
  }
  if (env.CLIENT_ID === undefined || env.CLIENT_ID === "") {
    throw new Error(
      "A core on Cloudflare has no CLIENT_ID to name isolates by"
    );
  }
  return env.CLIENT_ID;
};

/**
 * The isolate the Loader keeps (`quietLoader`'s `kept`) for App `app`'s
 * server code `server`: its name, the deployment's (`deploymentOf`) and
 * the App's; its content hash, the server code's and core's modules'
 * digest (`runModulesDigest`), to which `kept` adds the settings and the
 * wrapper.
 */
const isolateOf = async (
  env: Pick<Env, "CLIENT_ID" | "RUNTIME_PROFILE">,
  app: string,
  server: ServerCode
): Promise<{ name: string; contentHash: string }> => {
  if (runModulesDigest === undefined) {
    const digest = await sha256Hex(
      JSON.stringify([compilerVersion, callMain, runMain, hostJsonSource()])
    );
    runModulesDigest = digest.slice(0, 24);
  }
  return {
    name: `app-functions:${deploymentOf(env)}:${app}`,
    contentHash: `${server.hash}:${runModulesDigest}`,
  };
};

/** Each release's server code's hash, by its modules, frozen once hashed. */
const serverHashes = new WeakMap<object, string>();

/**
 * Server code as each core isolate keeps it, by its hash, the most
 * recently used last: what a cold isolate's start reads, in memory, so
 * never read from storage as the Loader starts it; a build refused, so a
 * call is answered at once rather than build it again.
 */
const instances = new Map<string, { instance: string } | { refused: true }>();

/** The most bytes of instances one core isolate keeps, of its 128 MB. */
const instancesMaxBytes = 16 * 1024 * 1024;

/** The builds of server instances running now in this isolate, by hash. */
const building = new Map<
  string,
  SharedRun<{ instance: string } | { refused: true }>
>();

/** The longest a build of a server instance takes before it is taken for abandoned. */
const instanceBuildMs = 90_000;

const instanceBuildSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), code: z.string() }),
  z.object({ ok: z.literal(false), refusals: z.array(z.string()) }),
]);

/** What the build cache keeps of a build: its code, or that it was refused. */
const keptBuildSchema = z.union([
  z.strictObject({ instance: z.string() }),
  z.strictObject({ refused: z.literal(true) }),
]);

/** Keeps `built` under `hash` as the most recently used, within the bound in bytes. */
const keepInstance = (
  hash: string,
  built: { instance: string } | { refused: true }
): void => {
  instances.delete(hash);
  instances.set(hash, built);
  let bytes = 0;
  for (const kept of instances.values()) {
    bytes += "instance" in kept ? kept.instance.length : 0;
  }
  for (const [oldest, kept] of instances) {
    if (bytes <= instancesMaxBytes || oldest === hash) {
      break;
    }
    bytes -= "instance" in kept ? kept.instance.length : 0;
    instances.delete(oldest);
  }
};

/** Builds `release`'s server instance in the package builder: its code, or refused. */
const builtInstance = async (
  env: Env,
  release: Pick<Release, "modules" | "sdk">,
  app: string
): Promise<{ instance: string } | { refused: true }> => {
  const started = Date.now();
  // The package builder's entry (packages/compiler/src/packages/worker.ts
  // `serverInstance`), as package builds reach it: wherever the builder
  // runs, this goes with it.
  const answer = instanceBuildSchema.parse(
    await platformRunner(env, app).run("package-builder", "serverInstance", [
      { ...release.modules, ...release.sdk },
      {
        app: appModuleName(serverEntryPath),
        runner: kitModuleName(serverRunner),
      },
    ])
  );
  if (!answer.ok) {
    // How many, never what: its messages quote the App's code.
    log.error("app.server_instance_refused", {
      app,
      refusals: answer.refusals.length,
    });
    return { refused: true };
  }
  log.info("app.server_instance_built", {
    app,
    ms: Date.now() - started,
    bytes: answer.code.length,
  });
  return { instance: answer.code };
};

/**
 * `release`'s server code, App `app`'s (`ServerCode`): its instance built
 * once per server code and per version of what builds it
 * (`serverInstanceVersion`) by the package builder, from the modules the
 * release sealed (never its source), kept in the build cache and in
 * memory, so a release sealed before needs nothing of its own, and a
 * platform release that changes neither builds nothing again. A build is
 * started as a release or a draft is sealed (`prepareServerCode`); a call
 * that comes before it is done waits for it. A build refused (the
 * release's modules don't bundle, which sealing rules out) is kept as
 * refused: every call fails at once with it, until new server code.
 */
export const serverCodeOf = async (
  env: Env,
  release: Pick<Release, "modules" | "sdk">,
  app: string
): Promise<ServerCode> => {
  let hash = serverHashes.get(release.modules);
  if (hash === undefined) {
    Object.freeze(release.modules);
    Object.freeze(release.sdk);
    hash = await sha256Hex(
      JSON.stringify([inOrder(release.modules), inOrder(release.sdk)])
    );
    serverHashes.set(release.modules, hash);
  }
  const serverHash = hash;
  const built =
    instances.get(serverHash) ??
    (await sharedRun(building, serverHash, instanceBuildMs, async () => {
      const key = `${buildCachePrefix}server-instance/${await serverInstanceVersion(env.ASSETS)}/${serverHash}.json`;
      const { text } = await throughCache(env, key, async () => ({
        text: JSON.stringify(await builtInstance(env, release, app)),
        cache: true,
      }));
      return keptBuildSchema.parse(JSON.parse(text));
    }));
  keepInstance(serverHash, built);
  if (!("instance" in built)) {
    throw new Error("The App's server code didn't build");
  }
  return { hash: serverHash, instance: built.instance };
};

/**
 * Starts the build of `release`'s server instance as it is sealed, in the
 * background, so its first call finds it built (`serverCodeOf`).
 */
export const prepareServerCode = (env: Env, release: Release): void => {
  waitUntil(
    (async () => {
      try {
        await serverCodeOf(env, release, release.manifest.resourceId);
      } catch (error) {
        log.warn("app.server_instance_unprepared", {
          app: release.manifest.resourceId,
          ...errorFields(error),
        });
      }
    })()
  );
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
 * The runner of the server code `server` gives: every call in the one
 * isolate the Loader keeps for it (`isolateOf`), which evaluates it afresh
 * for each call, core's own modules beside it, with no network and an
 * empty env. On-prem it runs in a sandbox session (sandbox-session.ts),
 * its process killed past the CPU time Cloudflare's runtime would give it.
 */
export const releaseRunner =
  (
    env: Pick<
      Env,
      | "LOADER"
      | "ASSETS"
      | "CLIENT_ID"
      | "SANDBOX_HOST"
      | "SANDBOX_IN_PROCESS"
      | "RUNTIME_PROFILE"
      | "APP_CALL_TIMEOUT_MS"
    >,
    /** The release's server code (`serverCodeOf`). */
    server: () => Promise<ServerCode>,
    /**
     * Whose release it is: the App, whose isolates are named by it, and
     * which the sandbox caps per owner.
     */
    owner: string,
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
    // fails this call alone.
    const serverCode = await server();
    const modules: Record<string, string> = {
      [instanceModule]: serverCode.instance,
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
      const { name, contentHash } = await isolateOf(env, owner, serverCode);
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

/** `release` as the function host runs it, a call's lines going to `logs`, if given. */
export const hostedRelease = (
  env: Env,
  release: Release,
  logs?: (path: string, lines: ServerLog[]) => Promise<void>
): HostedApp => ({
  manifest: release.app,
  run: releaseRunner(
    env,
    async () => await serverCodeOf(env, release, release.manifest.resourceId),
    release.manifest.resourceId,
    logs
  ),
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

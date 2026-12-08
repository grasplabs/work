import {
  appModuleName,
  compilerVersion,
  kitModuleName,
  serverRunner,
  serverEntryPath,
} from "@grasp-os/compiler";
import type { MutationStart, FunctionChannel } from "@grasp-os/runtime/host";
import { fileErrors } from "@grasp-os/shared/app-files";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  appErrorDetailsMaxBytes,
  appErrorMessageMaxLength,
  functionResultMaxBytes,
  serverLogLevels,
  serverLogMaxLines,
  serverLogMaxMessage,
} from "@grasp-os/shared/function-limits";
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
import { z } from "zod";

import { callTimeoutMs } from "./app-call-timeout.ts";
import type { Release } from "./app-releases.ts";
import { inOrder } from "./build-cache.ts";
import { callMain, callModule, callModules } from "./call-modules.ts";
import type { CallTree, RunnerCall } from "./call-tree.ts";
import type { OpenStore } from "./data-stores.ts";
import { IsolateLostError } from "./function-host.ts";
import type { HostedApp, Runner } from "./function-host.ts";
import {
  capability,
  runInSession,
  sessionEndedError,
} from "./sandbox-session.ts";
import type { NestedRun, SessionCall } from "./sandbox-session.ts";
import { sandbox } from "./sandbox.ts";
import { sessionHost } from "./sandboxed.ts";
import {
  packageFilesFailure,
  packageRoomWaitMs,
  textsHandedOver,
  withPackageTexts,
} from "./server-packages.ts";

// Running an App's server functions from its sealed release (spec 6, 8,
// 16, 32.6): the App's server code runs in one isolate per App, kind and
// server code (its modules and the SDK sealed with them, whatever its
// pages), which the Loader keeps under that name and that code's hash.
// The kind is what the code runs for: the live release, a draft's preview
// (the agent's own calls of the draft too) or one run of a suite of the
// App's tests, each run an isolate of its own. The
// isolate imports the code once, as any server does, and every call of
// that kind shares it, whoever makes it, one after another and at once.
// Cloudflare bills each Dynamic Worker it starts unnamed, and each name a
// day: so a build used all day is one a day, not one a call, and a draft
// change of its pages alone none. Each call holds nothing but its own
// channel to core's function host (function-host.ts), which decides
// everything the call may do. Threat model, and how each is closed:
//
// - App code keeps something of one caller's for another's call. Who
//   calls, what they may read and write (row rules, access checks), the
//   call's budget of host calls, its transaction and what it staged are
//   core's, per invocation, never the isolate's: the isolate learns who
//   calls only by asking over the call's channel, and core checks every
//   read and write against that caller whatever App code holds.
// - Accepted, not closed: what crosses between calls of one App and one
//   kind. The App's modules are loaded once, so the next call finds,
//   whoever makes it, whatever the App's own code, its packages' and the
//   sealed SDK's, whether its builders mean it or not, leaves in:
//   - module state (a cache, a map), and its own classes and the sealed
//     SDK's (`AppError.prototype`);
//   - every own property of `globalThis`, a platform global a module
//     replaced as it loaded included;
//   - what a module set up as it loaded: an accessor it put on a built-in,
//     with the state its functions close over, or a library's own objects;
//   - the `Symbol.for` registry;
//   - V8's stack-trace settings (`Error.prepareStackTrace`,
//     `Error.stackTraceLimit`), kept assignable for packages that read
//     stack frames, as module state is: a hook only code installs; data
//     merged into an error's instance can set the limit (later calls lose
//     their stack frames, never data).
//   Only the App's own calls of the same kind meet so, and its builders
//   see all of its data anyway; the server-functions guide says to keep
//   no person's data there.
// - What never crosses: another App's or organisation's calls (below),
//   another kind's (a live release's, a preview's and the tests' isolates
//   are named apart, so fixture data and unpublished code never share
//   module state or globals with the App's people), and core's
//   enforcement per call (above).
// - App code keeps a channel: one kept past its call is refused by the
//   host (`function.ended`, function-channel.ts). Used from another call
//   while its own still runs, only workerd stops it: its binding of a
//   request's I/O to that request refuses the use.
// - A package replaces `JSON.stringify` as its module loads (in a call it
//   can't: below): core's modules in the isolate take it before any App
//   module loads (call-modules.ts), so how every answer is read doesn't
//   change. App code that tampers on purpose can forge only its own
//   answers, which core checks again (below).
// - A call changes a built-in object for the calls after it: App code
//   that deep-merges outside input (text a person sent, a webhook's
//   payload: `{"__proto__": …}`, `{"constructor": {"prototype": …}}`), or
//   a package that patches `Array.prototype` the first time it's used.
//   Before any call runs, once every module of the App has loaded, these
//   are frozen (the runtime's hardening.ts, Endo's Hardened JavaScript;
//   call-modules.ts): every built-in Hardened JavaScript knows, every
//   value the platform puts on the global as it was before the App's
//   modules loaded (workerd's Web APIs, `Intl`, `console`, `crypto`, the
//   timers) and the objects one property away from them
//   (`crypto.subtle`), the iterators only a Web API's instance makes (a
//   `Headers`', a stream's), and `node:async_hooks`.
//   The change fails that call with a TypeError, and every later call
//   finds them as they were: a frozen object can't be changed, and what
//   freezes them is taken before any App module loads, so neither input
//   nor a module keeps them from freezing. A module can make the freezing
//   fail, and its isolate's start with it (a stack-trace hook that
//   throws): in live alone, should its code tell the live isolate from
//   the sealed one, as App code that sets out to can by other means too,
//   harming only its own App. A package that patches a built-in as its
//   module loads keeps working, its patch frozen with the rest; a call's
//   failed patch can leave the package's own setup half done, which is
//   the package's. Not frozen: what crosses by design (above). Data
//   merged into a plain object, an array or a Web API's reaches none of
//   it; merged into an instance of the App's own class or the SDK's
//   (`AppError`), it reaches that class, as on any server, and into an
//   error's, the stack-trace limit. Were any of it
//   changed, it could give wrong results from the
//   App's own checks, or make the App fail for its users, never change
//   who core says is calling, core's row rules and permissions, or
//   another App's or organisation's calls (what crosses back is data,
//   read again by `settledSchema`, and a platform error's code counts
//   only when the host raised it in that call). The run module reads an
//   error's `code` and `details` only where they are its own, so nothing
//   a module planted on `Object.prototype` as it loaded rides on a
//   platform error. Measured on local workerd: no difference a typical
//   call shows end to end (a query that reads and answers a list, a
//   mutation, an `AppError`); making an `Error` takes about a
//   microsecond more (Hardened JavaScript's constructor records its
//   stack twice); an isolate's start about 11 ms more, for the module's
//   86 KB. The guide says never to deep-merge
//   parsed or outside data, and that built-ins are fixed once the App
//   has loaded.
// - An App module fails as it loads in the live isolate: the Loader would
//   keep that start's failure under its name for every call. The isolate
//   its registration is read in as it is sealed loads the same modules
//   first and freezes the built-ins the same way once the App has loaded
//   (call-modules.ts), so what fails here fails there, and the App is
//   refused before it is ever made live.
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
//
// On-prem each call runs in a sandbox session, a process of its own
// (sandbox-session.ts), which imports the code for that call alone: what
// one call keeps outside a function there no other call finds.

/** The module that runs one function in its isolate. */
const runModule = "grasp-function.js";

/** The longest answer, in characters, an isolate hands back as text. */
const answerMaxLength = functionResultMaxBytes;

/**
 * The isolate's main module: the SDK's runner, over the invocation's
 * channel, each channel call's settled answer turned back into a value or
 * an error, and the function's own answer or failure sent back as data,
 * with what the call wrote. Everything in the isolate is untrusted, this
 * module too: core checks all of it again.
 */
const runMain = `import { hardenBuiltIns, runCall, jsonAnswer, stringify } from ${JSON.stringify(callModule)};
import { WorkerEntrypoint } from "cloudflare:workers";
import { runFunction } from ${JSON.stringify(kitModuleName(serverRunner))};
import registered from ${JSON.stringify(appModuleName(serverEntryPath))};

// Every module has loaded, the App's and its packages': JavaScript's
// built-ins are frozen before any call runs (call-modules.ts).
hardenBuiltIns();

// An error's \`code\` or \`details\`, only where it is its own: never what
// App code planted on \`Object.prototype\`, which every object would show.
const own = (error, key) =>
  typeof error === "object" && error !== null && Object.hasOwn(error, key)
    ? error[key]
    : undefined;

const rebuilt = (settled) => {
  if (settled.ok) {
    return settled.value;
  }
  const error = new Error(settled.error.message);
  error.name = settled.error.name;
  const code = own(settled.error, "code");
  if (code !== undefined) {
    error.code = code;
  }
  const details = own(settled.error, "details");
  if (details !== undefined) {
    error.details = details;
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
    const code = own(error, "code");
    const given = own(error, "details");
    const details = given === undefined ? undefined : stringify(given);
    return {
      ok: false,
      error: {
        name: bounded(error?.name, 100) ?? "Error",
        message: bounded(error?.message, ${appErrorMessageMaxLength + 1}) ?? "",
        ...(typeof code === "string" ? { code: code.slice(0, 200) } : {}),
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

/**
 * The furthest a `Date` reaches either side of 1970, in milliseconds
 * (ECMA-262's time value range): a line's time past it can't be written
 * as a date.
 */
const dateMaxMs = 8.64e15;

/**
 * What one call wrote with `console`, as core reads it: untrusted, its
 * isolate's code able to forge any of it. Lines a date can't be made of,
 * or past their bounds, are dropped, never the call's answer.
 */
const linesSchema = z
  .array(
    z.strictObject({
      at: z.number().min(-dateMaxMs).max(dateMaxMs),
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
 * A digest of the modules core adds to every isolate (the run module and
 * the call module) and of the call runtime, which the release's compiler
 * (`compilerVersion`) names: made once an isolate first needs it, as none
 * of it changes before core does (two first calls at once make the same
 * one).
 */
let runModulesDigest: string | undefined;

/**
 * What an App's server code runs for, which its isolate is named by, so
 * no two share module state or globals: the live release, a draft's
 * preview (the agent's own calls of it too), or one run of a suite of the
 * App's tests, by its random ID (app-tests.ts), so no run depends on what
 * an earlier one left.
 */
export type IsolateKind = "live" | "preview" | `tests:${string}`;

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

/** Each release's server code's hash, by its modules, frozen once hashed. */
const serverHashes = new WeakMap<object, string>();

/** What of a release its server code is: its modules, its packages' files by hash, and the SDK sealed with them. */
type ServerCode = Pick<
  Release,
  "modules" | "sdk" | "packages" | "readPackages"
>;

/** The hash of `release`'s server code: its modules, its packages' files by their hashes, and the SDK sealed with them. */
const serverHashOf = async (
  release: Omit<ServerCode, "readPackages">
): Promise<string> => {
  const known = serverHashes.get(release.modules);
  if (known !== undefined) {
    return known;
  }
  Object.freeze(release.modules);
  Object.freeze(release.sdk);
  const hash = await sha256Hex(
    JSON.stringify([
      inOrder(release.modules),
      inOrder(release.sdk),
      release.packages.map(({ name, sha256 }) => [name, sha256]),
    ])
  );
  serverHashes.set(release.modules, hash);
  return hash;
};

/**
 * The isolate the Loader keeps (`quietLoader`'s `kept`) for App `app`'s
 * server code `release`, run for `kind`: its name, the deployment's
 * (`deploymentOf`), the App's and the kind's; its content hash, the server
 * code's and core's modules' digest (`runModulesDigest`), to which `kept`
 * adds the settings and the wrapper.
 */
const isolateOf = async (
  env: Pick<Env, "CLIENT_ID" | "RUNTIME_PROFILE">,
  app: string,
  kind: IsolateKind,
  release: Omit<ServerCode, "readPackages">
): Promise<{ name: string; contentHash: string }> => {
  if (runModulesDigest === undefined) {
    const digest = await sha256Hex(
      JSON.stringify([compilerVersion, callMain, runMain])
    );
    runModulesDigest = digest.slice(0, 24);
  }
  return {
    name: `app-functions:${deploymentOf(env)}:${app}:${kind}`,
    contentHash: `${await serverHashOf(release)}:${runModulesDigest}`,
  };
};

/**
 * How long before a call's time is up its wait for room to read its
 * packages' files ends on-prem: its caller is then told the App is busy
 * (server-packages.ts `PackageTextsBusyError`), before the call's own
 * deadline answers for it.
 */
const busyAnswerMs = 1000;

/**
 * How long an isolate's start waits for room to read its packages' files
 * (server-packages.ts `withPackageTexts`): its own deadline, never the
 * first caller's, as every call that waits on that start shares it. Past
 * it the start is told the App is busy.
 */
const coldStartWaitMs = packageRoomWaitMs;

/** The most live and preview isolates whose cold read failed this core isolate remembers. */
export const coldReadFailuresMax = 256;

/** The most test runs whose isolates' cold reads this core isolate remembers, and isolates of one run. */
const testRunsMax = 64;
const testRunFailuresMax = 64;

/**
 * Why the Loader's start of an isolate failed, as core's own read or
 * check of its packages' files failed: what the start throws, so a later
 * call that meets the start the Loader kept tells it from the isolate
 * lost under it.
 */
const coldReadMessage =
  "The isolate's package files couldn't be read as it started.";

/** That the start of an isolate couldn't read its packages' files: the generation to ask for next, and why. */
interface ColdReadFailure {
  readonly generation: number;
  readonly failure: unknown;
}

/**
 * The live and preview isolates (by name and content hash, `isolateOf`)
 * whose package files couldn't be read or checked as the Loader started
 * them: the Loader keeps that failure under the isolate's name for every
 * later call, so the next call asks for it under a generation never asked
 * for before (`lastGeneration`), and the failure every call that waited on
 * that start fails with. Only core's own read or check moves it on: the
 * App's code failing as it loads never does, so such an isolate is never
 * started again under new names. An isolate that never failed is always
 * asked for by its own name. Bounded, the oldest going first, never one a
 * call is waiting on (`waitingOn`); one let go heals in its own next call
 * (`inLoader`).
 */
const coldReadFailures = new Map<string, ColdReadFailure>();

/**
 * The last generation this core isolate gave an isolate whose start
 * failed: each is new, so none is one the Loader may still keep a
 * failure under, whoever's it was.
 */
let lastGeneration = 0;

/** How many calls wait on each isolate's start (by name and content hash): its failure is never let go of meanwhile. */
const waitingOn = new Map<string, number>();

/**
 * Each test run's isolates' (`tests:<run>`), by run, from its start
 * (`testRunStarted`) to its end (`testRunEnded`): never among the live and
 * preview ones, and a failure after its end is kept nowhere.
 */
const testRuns = new Map<string, Map<string, ColdReadFailure>>();

/** Lets go of the oldest of `records` past `most`, never one a call is waiting on. */
const boundedTo = (
  records: Map<string, unknown>,
  most: number,
  waited: (key: string) => boolean = () => false
): void => {
  for (const key of records.keys()) {
    if (records.size <= most) {
      return;
    }
    if (!waited(key)) {
      records.delete(key);
    }
  }
};

/** That test run `kind` started: its isolates' failures are kept until it ends. */
export const testRunStarted = (kind: IsolateKind): void => {
  testRuns.set(kind, new Map());
  boundedTo(testRuns, testRunsMax);
};

/** That test run `kind` ended: what its isolates' starts failed with goes. */
export const testRunEnded = (kind: IsolateKind): void => {
  testRuns.delete(kind);
};

/** Where the failures of `kind`'s isolates are kept: none for a test run that isn't running. */
const failuresOf = (
  kind: IsolateKind
): Map<string, ColdReadFailure> | undefined =>
  kind.startsWith("tests:") ? testRuns.get(kind) : coldReadFailures;

/** The generation isolate `loaded`, run for `kind`, is asked for under now, and why the one before failed. */
const coldReadOf = (
  kind: IsolateKind,
  loaded: string
): ColdReadFailure | undefined => failuresOf(kind)?.get(loaded);

/** The generation isolate `loaded`, run for `kind`, is asked for under now: its own name (0) unless its start failed. */
const generationOf = (kind: IsolateKind, loaded: string): number =>
  coldReadOf(kind, loaded)?.generation ?? 0;

/**
 * That the start of isolate `loaded`, run for `kind`, at `generation`
 * couldn't read its packages' files: `failure`, and a new generation for
 * the next call; nothing where a later start already failed.
 */
const coldReadFailed = (
  kind: IsolateKind,
  loaded: string,
  generation: number,
  failure: unknown
): void => {
  const failures = failuresOf(kind);
  if (failures === undefined || generationOf(kind, loaded) > generation) {
    return;
  }
  lastGeneration += 1;
  failures.delete(loaded);
  failures.set(loaded, { generation: lastGeneration, failure });
  boundedTo(
    failures,
    kind.startsWith("tests:") ? testRunFailuresMax : coldReadFailuresMax,
    (key) => waitingOn.has(key)
  );
};

/** Runs `call` as a call waiting on isolate `loaded`'s start: what it failed with is kept meanwhile. */
const waitingFor = async <T>(
  loaded: string,
  call: () => Promise<T>
): Promise<T> => {
  waitingOn.set(loaded, (waitingOn.get(loaded) ?? 0) + 1);
  try {
    return await call();
  } finally {
    const left = (waitingOn.get(loaded) ?? 1) - 1;
    if (left === 0) {
      waitingOn.delete(loaded);
    } else {
      waitingOn.set(loaded, left);
    }
  }
};

/** What a call hands its isolate. */
interface IsolateCall {
  readonly path: string;
  readonly args: Json;
  readonly isolateChannel: IsolateChannel;
  readonly start: MutationStart | undefined;
}

/**
 * Runs `call` in the isolate the Loader keeps for `release`'s server code
 * and `kind`, its packages' texts read and handed over only inside the
 * Loader's start of it (`withPackageTexts`, room looked for until
 * `coldStartWaitMs`: every call waiting on that start shares it, so no
 * caller's own signal ends it). A start whose read failed fails every
 * call that waited on it as core's failure, and the next call starts it
 * afresh (`coldReadFailures`).
 */
const inLoader = async (
  env: Pick<Env, "LOADER" | "CLIENT_ID" | "RUNTIME_PROFILE">,
  {
    release,
    owner,
    kind,
    modules,
  }: {
    release: ServerCode;
    owner: string;
    kind: IsolateKind;
    modules: Readonly<Record<string, string>>;
  },
  {
    path,
    args,
    isolateChannel,
    start,
    signal,
  }: IsolateCall & { readonly signal: AbortSignal | undefined }
): Promise<unknown> => {
  const { name, contentHash } = await isolateOf(env, owner, kind, release);
  const loaded = `${name}\u0000${contentHash}`;
  /**
   * The call in the isolate as it is asked for under `generation`: its
   * start, should the Loader not keep one, reads its packages' files
   * (`startedHere`). `healing`: whether a start the Loader kept failing,
   * its failure let go of here, may still be asked for afresh, once.
   */
  const attempt = async (
    generation: number,
    healing: boolean
  ): Promise<unknown> => {
    let startedHere = false;
    const entrypoint = quietLoader(env.LOADER)
      .kept(
        name,
        generation === 0 ? contentHash : `${contentHash}:${generation}`,
        functionSandbox,
        async () => {
          startedHere = true;
          const coldStart = deadline(coldStartWaitMs);
          try {
            return await withPackageTexts(
              release.readPackages,
              release.packages,
              async (texts) =>
                await Promise.resolve({
                  mainModule: runModule,
                  modules: { ...texts, ...modules },
                }),
              coldStart.signal
            );
          } catch (error) {
            coldReadFailed(kind, loaded, generation, error);
            throw new Error(coldReadMessage, { cause: error });
          } finally {
            coldStart.clear();
          }
        }
      )
      .getEntrypoint<RunEntrypoint>("Run");
    try {
      return await entrypoint.run(path, args, isolateChannel, start ?? null);
    } catch (error) {
      const failed = coldReadOf(kind, loaded);
      if (failed !== undefined && failed.generation > generation) {
        // Its start couldn't read its packages' files: core's failure,
        // the App's code never ran.
        throw packageFilesFailure(failed.failure);
      }
      if (
        !startedHere &&
        error instanceof Error &&
        error.message.includes(coldReadMessage)
      ) {
        // A start the Loader kept failing, whose failure was let go of
        // here: none of the App's code ran, so it is asked for afresh,
        // once, under a generation of its own.
        coldReadFailed(kind, loaded, generation, error);
        const next = generationOf(kind, loaded);
        if (!healing || next === generation) {
          throw packageFilesFailure(error);
        }
        return await attempt(next, false);
      }
      // `Run` answers everything as data: a throw is the runtime ending
      // its isolate (a neighbour's memory or CPU, an eviction), which the
      // host runs once more where it may.
      throw new IsolateLostError(error);
    }
  };
  return await Promise.race([
    waitingFor(
      loaded,
      async () => await attempt(generationOf(kind, loaded), true)
    ),
    // Given up on: settled at once, its call left to the runtime, as
    // nothing of core's is held for it.
    ...(signal === undefined ? [] : [whenAborted(signal)]),
  ]);
};

/**
 * Runs `call` in a sandbox session on-prem, whose modules go with each
 * call: its packages' texts read, checked and decoded for it
 * (`withPackageTexts`, room looked for until `waitFor` aborts), and let
 * go of, their room with them, once the call's message has gone to the
 * session (`handedOver`): never held across the session, so a call
 * nested in it reads its own.
 */
const inSessionWithPackages = async (
  host: Fetcher,
  release: ServerCode,
  modules: Readonly<Record<string, string>>,
  {
    path,
    args,
    isolateChannel,
    start,
    owner,
    wallMs,
  }: IsolateCall & { readonly owner: string; readonly wallMs: number },
  {
    signal,
    call,
    waitFor,
  }: {
    signal: AbortSignal | undefined;
    call: RunnerCall | undefined;
    waitFor: AbortSignal;
  }
): Promise<unknown> => {
  let inHand = false;
  try {
    return await withPackageTexts(
      release.readPackages,
      release.packages,
      async (texts, givenBack) => {
        inHand = true;
        const handed: Record<string, string> = { ...texts, ...modules };
        return await inSession(
          host,
          {
            mainModule: runModule,
            modules: handed,
            handedOver: textsHandedOver(handed, texts, givenBack),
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
            // (function-host.ts), and frees the process (`signal`); this
            // only bounds the session.
            wallMs,
          },
          { signal, call }
        );
      },
      waitFor
    );
  } catch (error) {
    // Only what reading its packages' files threw is core's: a file gone
    // or changed, or no room to read them in time.
    if (inHand) {
      throw error;
    }
    throw packageFilesFailure(error);
  }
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
 * for its server code and `kind` (`isolateOf`), which imports the
 * release's verified modules and the SDK modules sealed with it (never
 * the SDK the host serves now) once, core's own modules beside them, with
 * no network and an empty env. On-prem it runs in a sandbox session
 * (sandbox-session.ts), its process killed past the CPU time Cloudflare's
 * runtime would give it.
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
    release: ServerCode,
    /**
     * Whose release it is: the App, whose isolates are named by it, and
     * which the sandbox caps per owner.
     */
    owner: string,
    /** What it runs for, whose isolate it runs in (`IsolateKind`). */
    kind: IsolateKind,
    /**
     * Takes what a call of `path` wrote with `console`, if given
     * (a draft's preview, for the next check of it). None by default: a
     * live release's calls keep no App-written text.
     */
    logs?: (path: string, lines: ServerLog[]) => Promise<void>
  ): Runner =>
  async (path, args, channel, signal, call, start) => {
    // The platform's modules last: no App module takes one's name. The
    // App's modules can still fail as they load, which sealing refuses
    // (call-modules.ts). Its packages' files are read, checked and decoded
    // only as an isolate of them starts (server-packages.ts), when this
    // isolate has room for them.
    const modules: Record<string, string> = {
      ...release.modules,
      ...release.sdk,
      ...(await callModules(env.ASSETS)),
      [runModule]: runMain,
    };
    const isolateChannel = new IsolateChannel(channel);
    // On-prem, in a sandbox session, where a busy loop costs only its own
    // process (sandbox-session.ts); on Cloudflare, whose runtime ends it
    // at the CPU limit, in the build's Loader isolate.
    const host = sessionHost(env);
    // On-prem, room for the call's packages is looked for until a moment
    // before its time is up, or a start's wait where it has no deadline.
    const turn = deadline(
      call?.deadline === undefined
        ? coldStartWaitMs
        : Math.max(0, call.deadline - Date.now() - busyAnswerMs),
      signal
    );
    const waitFor = turn.signal;
    let answered: unknown;
    try {
      answered =
        host === undefined
          ? await inLoader(
              env,
              { release, owner, kind, modules },
              {
                path,
                args,
                isolateChannel,
                start,
                signal,
              }
            )
          : await inSessionWithPackages(
              host,
              release,
              modules,
              {
                path,
                args,
                isolateChannel,
                start,
                owner,
                wallMs: callTimeoutMs(env),
              },
              { signal, call, waitFor }
            );
    } finally {
      turn.clear();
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
 * `release` as the function host runs it for `kind`, a call's lines going
 * to `logs`, if given.
 */
export const hostedRelease = (
  env: Env,
  release: Release,
  kind: IsolateKind,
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

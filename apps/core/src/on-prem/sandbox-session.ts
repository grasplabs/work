/**
 * A session on the on-prem sandbox host (sandbox-host.ts): one call of an
 * isolate whose code reaches back into core through capabilities, such as
 * an App function's function channel or a workflow run's host.
 *
 * Core opens a WebSocket per call through the supervisor
 * (packages/sandbox) and speaks capnweb over it
 * (apps/core/src/sandbox/host-client.ts). workerd can't send a stub to another
 * process, so the capabilities arrive here as capnweb stubs, and this
 * module hands the isolate a workerd RpcTarget for each, with only the
 * methods core named for it, every one forwarding to its stub. The isolate
 * never sees capnweb or the session: it can reach exactly what core passed
 * for this call, nothing named by an ID it could guess, and nothing once
 * the session ends (with it, the process: one call per process, but for
 * a process the supervisor keeps for one of core's own programs, or for
 * one App release's calls).
 *
 * Whatever the call says, the isolate gets no network and an empty env:
 * this module sets both, and the sandbox host's settings, with one flag a
 * call may add: `nodejs_compat`, for core's own App compiler. Core's
 * platform modules (the compiler, the bundler: JavaScript, JSON
 * and WebAssembly, far larger than a message) come as their sizes, and
 * this module reads each through a reader core passed with the call, a
 * chunk at a time and in order, before the isolate loads; a call may
 * hand over only so many, and only so much. A call of a platform
 * program names it (`program`, its key): the process keeps that program
 * loaded, under that name, for the program's next call, which the
 * supervisor sends only here (packages/sandbox), and which then
 * reads none of its modules, as the Loader asks for a named isolate's
 * code only to start it. A call of an App's function names its release
 * (`release`, its key) the same way, App code alone, and its process keeps
 * the release loaded for that release's next call, as Cloudflare keeps
 * an isolate warm per App, kind and code. Capabilities arrive as the
 * call's arguments only;
 * workerd refuses an RpcTarget in a loaded Worker's env ("Remote RPC
 * references can only be serialized for RPC").
 */

import { hasNodeModules, quietModules } from "@grasp-os/shared/quiet-isolate";
import {
  // oxlint-disable-next-line no-restricted-imports -- its only caller is core, over the supervisor's private socket: nothing untrusted calls it
  RpcTarget as CapnwebTarget,
  newWorkersWebSocketRpcResponse,
} from "capnweb";
import type { RpcTarget } from "cloudflare:workers";

import { sessionMaxRuns } from "../sandbox/call-limits.ts";
import {
  sandboxProgramHeader,
  sandboxReleaseHeader,
} from "../sandbox/headers.ts";
import {
  declaredMethodsOf,
  invoke,
  objectCapability,
  outward,
} from "./sandbox-capability.ts";

/** What the workerd config gives the sandbox host. */
export interface SessionEnv {
  LOADER: WorkerLoader;
  /**
   * This process's own folder, read-only: the package files the
   * supervisor linked into it for its call, by SHA-256.
   */
  FILES: Fetcher;
}

/**
 * How every isolate runs here, whatever a call says: the sandbox host's own
 * settings (sandbox-host.ts), passed in so this module has none of its own.
 */
export interface IsolateSettings {
  compatibilityDate: string;
  compatibilityFlags: string[];
  limits: { cpuMs: number };
}

/** A capability: an object with the methods named, or a function. */
type CapabilitySpec = { methods: string[] } | { function: true };

/** One argument of the call: a JSON value, or a capability by name. */
type ArgumentSpec = { value: unknown } | { capability: string };

/** A module the call hands over in chunks: its type, and how large it is. */
interface ChunkedModule {
  type: "js" | "json" | "wasm" | "data";
  size: number;
}

/** One call, as core describes it. */
interface SessionCall {
  mainModule: string;
  modules: Record<string, string>;
  /** Its package files, read from this process's folder (`packageModules`). */
  packages: PackageRef[];
  entrypoint: string;
  method: string;
  args: ArgumentSpec[];
  capabilities: Record<string, CapabilitySpec>;
  /** Whether the isolate gets `nodejs_compat`: core's own platform code. */
  nodejsCompat: boolean;
  /**
   * Whether the isolate gets `nodejs_als`, `AsyncLocalStorage` alone: the
   * other flag a call may add, for workflow code's run bindings and an
   * App function's call runtime (core's apps/functions/release-runner.ts).
   */
  asyncContext: boolean;
  /**
   * Core's own platform modules (the App compiler, the package
   * builder), too large for one message or not JavaScript, read through
   * the function capability `moduleReader` names.
   */
  chunkedModules: Record<string, ChunkedModule>;
  moduleReader: string | undefined;
  /**
   * The platform program the call runs, by its key: kept loaded under it
   * for its next call. Only with chunked modules: platform code alone.
   */
  program: string | undefined;
  /**
   * The App release whose function the call runs, by its key: kept
   * loaded under it for that release's next call in this process. Only
   * without platform code: App code alone.
   */
  release: string | undefined;
}

/** The most capabilities a call may name. */
const maxCapabilities = 32;

/** The most modules a call may hand over in chunks. */
const maxChunkedModules = 8;

/**
 * The most bytes a call's chunked modules may have together: the page
 * compiler and what it knows of the kit, or the bundler and
 * esbuild's WebAssembly, with room to grow.
 */
const maxChunkedBytes = 64 * 1024 * 1024;

const moduleTypes = new Set(["js", "json", "wasm", "data"]);

/** A platform program's key, as core names one. */
const programPattern = /^[A-Za-z0-9:_.-]{1,200}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) &&
  Object.values(value).every((entry) => typeof entry === "string");

/** A package file a call names: its name in the isolate, and its bytes' SHA-256. */
interface PackageRef {
  name: string;
  sha256: string;
}

/** The most package files a call may name. */
const maxPackages = 4096;

const sha256Pattern = /^[0-9a-f]{64}$/u;

/** `value` as the package files a call names (none where it names none), or undefined for anything else. */
export const packageRefsOf = (value: unknown): PackageRef[] | undefined => {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > maxPackages) {
    return undefined;
  }
  const refs: PackageRef[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      typeof entry.sha256 !== "string" ||
      !sha256Pattern.test(entry.sha256)
    ) {
      return undefined;
    }
    refs.push({ name: entry.name, sha256: entry.sha256 });
  }
  return refs;
};

/** Package files as text, every byte of them, as core decodes them on Cloudflare. */
const packageText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Each of `packages`' text by its name, read from this process's own
 * folder (`files`), where the supervisor linked them for its call, having
 * checked each file's SHA-256 as it was written.
 */
export const packageModules = async (
  files: Fetcher,
  packages: readonly PackageRef[]
): Promise<Record<string, string>> => {
  const texts = new Map<string, string>();
  for (const { sha256 } of packages) {
    if (!texts.has(sha256)) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another, from this process's own folder
      const response = await files.fetch(`http://files/${sha256}`);
      if (!response.ok) {
        // oxlint-disable-next-line no-await-in-loop -- see above
        await response.body?.cancel();
        throw new Error("The call's package files aren't in its folder.");
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      texts.set(sha256, packageText.decode(await response.arrayBuffer()));
    }
  }
  return Object.fromEntries(
    packages.map(({ name, sha256 }) => [name, texts.get(sha256) ?? ""])
  );
};

const capabilitySpecOf = (value: unknown): CapabilitySpec | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.function === true) {
    return { function: true };
  }
  const methods = declaredMethodsOf(value.methods);
  return methods === undefined ? undefined : { methods };
};

const isChunkedModule = (value: unknown): value is ChunkedModule =>
  isRecord(value) &&
  typeof value.type === "string" &&
  moduleTypes.has(value.type) &&
  typeof value.size === "number" &&
  Number.isSafeInteger(value.size) &&
  value.size > 0;

/**
 * `value` as a call's chunked modules: at most {@link maxChunkedModules},
 * {@link maxChunkedBytes} together, none named as one of `modules`;
 * undefined for anything else.
 */
const chunkedModulesOf = (
  value: unknown,
  modules: Record<string, string>
): Record<string, ChunkedModule> | undefined => {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length > maxChunkedModules) {
    return undefined;
  }
  let total = 0;
  const chunked: Record<string, ChunkedModule> = {};
  for (const [name, spec] of entries) {
    if (!isChunkedModule(spec) || Object.hasOwn(modules, name)) {
      return undefined;
    }
    total += spec.size;
    chunked[name] = { type: spec.type, size: spec.size };
  }
  return total <= maxChunkedBytes ? chunked : undefined;
};

/**
 * What `body` says of the call's platform code: its flag, its chunked
 * modules and their reader, which comes with chunked modules and only
 * with them, as a function capability of the call's own; undefined for
 * anything else.
 */
const platformOf = (
  body: Record<string, unknown>,
  modules: Record<string, string>,
  specs: Record<string, CapabilitySpec>
):
  | Pick<SessionCall, "nodejsCompat" | "chunkedModules" | "moduleReader">
  | undefined => {
  const { nodejsCompat, moduleReader } = body;
  const chunkedModules = chunkedModulesOf(body.chunkedModules, modules);
  if (
    chunkedModules === undefined ||
    (nodejsCompat !== undefined && typeof nodejsCompat !== "boolean")
  ) {
    return undefined;
  }
  if (Object.keys(chunkedModules).length === 0) {
    // No platform code: no reader, and no flag, which is for it alone.
    return moduleReader === undefined && nodejsCompat !== true
      ? { nodejsCompat: false, chunkedModules, moduleReader }
      : undefined;
  }
  const reader =
    typeof moduleReader === "string" ? specs[moduleReader] : undefined;
  if (
    typeof moduleReader !== "string" ||
    reader === undefined ||
    !("function" in reader)
  ) {
    return undefined;
  }
  return { nodejsCompat: nodejsCompat === true, chunkedModules, moduleReader };
};

/**
 * A call's program key (`SessionCall.program`): none, or false when it
 * isn't a key or the call hands over no platform code to keep under it.
 */
const programOf = (
  given: unknown,
  chunked: Readonly<Record<string, ChunkedModule>>
): string | undefined | false => {
  if (given === undefined) {
    return undefined;
  }
  return typeof given === "string" &&
    programPattern.test(given) &&
    Object.keys(chunked).length > 0
    ? given
    : false;
};

/**
 * A call's release key (`SessionCall.release`): none, or false when it
 * isn't a key or the call hands over platform code, which is never kept
 * under an App's release.
 */
const releaseOf = (
  given: unknown,
  chunked: Readonly<Record<string, ChunkedModule>>
): string | undefined | false => {
  if (given === undefined) {
    return undefined;
  }
  return typeof given === "string" &&
    programPattern.test(given) &&
    Object.keys(chunked).length === 0
    ? given
    : false;
};

/** A call's `asyncContext`: absent is false; anything but a boolean, undefined. */
const asyncContextOf = (given: unknown): boolean | undefined => {
  if (given === undefined) {
    return false;
  }
  return typeof given === "boolean" ? given : undefined;
};

/**
 * What `body` says of its call beyond its code and arguments: the program
 * or App release it runs, and whether it gets `AsyncLocalStorage`;
 * undefined when any is other than a call may name.
 */
const extrasOf = (
  body: Record<string, unknown>,
  chunked: Readonly<Record<string, ChunkedModule>>
): Pick<SessionCall, "program" | "release" | "asyncContext"> | undefined => {
  const program = programOf(body.program, chunked);
  const release = releaseOf(body.release, chunked);
  const asyncContext = asyncContextOf(body.asyncContext);
  return program === false || release === false || asyncContext === undefined
    ? undefined
    : { program, release, asyncContext };
};

/** `body` as a call, or undefined for anything else. */
export const sessionCallOf = (body: unknown): SessionCall | undefined => {
  if (!isRecord(body)) {
    return undefined;
  }
  const { mainModule, modules, entrypoint, method, args, capabilities } = body;
  if (
    typeof mainModule !== "string" ||
    !isStringRecord(modules) ||
    typeof entrypoint !== "string" ||
    typeof method !== "string" ||
    !Array.isArray(args) ||
    !isRecord(capabilities) ||
    Object.keys(capabilities).length > maxCapabilities
  ) {
    return undefined;
  }
  const specs: Record<string, CapabilitySpec> = {};
  for (const [name, value] of Object.entries(capabilities)) {
    const spec = capabilitySpecOf(value);
    if (spec === undefined) {
      return undefined;
    }
    specs[name] = spec;
  }
  const argSpecs: ArgumentSpec[] = [];
  for (const arg of args) {
    if (isRecord(arg) && typeof arg.capability === "string") {
      if (specs[arg.capability] === undefined) {
        return undefined;
      }
      argSpecs.push({ capability: arg.capability });
    } else if (isRecord(arg) && "value" in arg) {
      argSpecs.push({ value: arg.value });
    } else {
      return undefined;
    }
  }
  const platform = platformOf(body, modules, specs);
  if (platform === undefined) {
    return undefined;
  }
  const extras = extrasOf(body, platform.chunkedModules);
  const packages = packageRefsOf(body.packages);
  if (extras === undefined || packages === undefined) {
    return undefined;
  }
  return {
    mainModule,
    modules,
    packages,
    entrypoint,
    method,
    args: argSpecs,
    capabilities: specs,
    ...platform,
    ...extras,
  };
};

/** What a Loader takes as a module that isn't JavaScript text. */
type LoadedModule =
  | string
  | { json: unknown }
  | { wasm: ArrayBuffer }
  | { data: ArrayBuffer };

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

/**
 * The call's chunked modules, read through `read` a chunk at a time, each
 * whole and in order, and made what the Loader takes. A chunk that isn't
 * bytes, is empty or runs past the module's size fails the call.
 */
export const readChunkedModules = async (
  chunked: Record<string, ChunkedModule>,
  read: (...args: unknown[]) => Promise<unknown>
): Promise<Record<string, LoadedModule>> => {
  const loaded: Record<string, LoadedModule> = {};
  for (const [name, { type, size }] of Object.entries(chunked)) {
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      // In order: each chunk starts where the last one ended.
      // oxlint-disable-next-line no-await-in-loop
      const chunk = await read(name, offset);
      if (
        !(chunk instanceof Uint8Array) ||
        chunk.byteLength === 0 ||
        offset + chunk.byteLength > size
      ) {
        throw new TypeError(`Module ${name} didn't arrive as it was sent.`);
      }
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (type === "wasm") {
      loaded[name] = { wasm: bytes.buffer };
    } else if (type === "data") {
      loaded[name] = { data: bytes.buffer };
    } else if (type === "json") {
      loaded[name] = { json: JSON.parse(utf8.decode(bytes)) };
    } else {
      loaded[name] = utf8.decode(bytes);
    }
  }
  return loaded;
};

/** What the isolate gets for capability `name`. */
const capabilityOf = (
  spec: CapabilitySpec,
  stub: unknown
): RpcTarget | ((...args: unknown[]) => Promise<unknown>) =>
  "function" in spec
    ? async (...args: unknown[]) =>
        await invoke(stub, "call", args.map(outward))
    : objectCapability(stub, spec.methods);

/**
 * The session's main object. Only core reaches it, over the supervisor's
 * private socket; App code only ever gets the capabilities of its own call.
 */
class Session extends CapnwebTarget {
  readonly #env: SessionEnv;
  readonly #settings: IsolateSettings;
  /**
   * The program the supervisor routed this session to a process for
   * (`sandboxProgramHeader`): a call naming any other is refused, so no
   * call loads a program on a process kept for another.
   */
  readonly #routed: string | undefined;
  /**
   * The App release the supervisor routed this session to a process for
   * (`sandboxReleaseHeader`): a call naming any other, or none, is
   * refused, so no other code runs on a process kept for a release.
   */
  readonly #release: string | undefined;
  #runs = 0;

  constructor(
    env: SessionEnv,
    settings: IsolateSettings,
    routed: { program: string | undefined; release: string | undefined }
  ) {
    super();
    this.#env = env;
    this.#settings = settings;
    this.#routed = routed.program;
    this.#release = routed.release;
  }

  /**
   * Runs a call in an isolate of its own: the session's call, and those
   * core nests in it (an App function's calls of its other functions),
   * all in this process, which is killed once the session ends unless the
   * supervisor keeps it for its program or its App release's next call
   * (the session's own call's isolate then kept warm, a nested call's not).
   */
  async run(call: unknown, stubs: unknown): Promise<unknown> {
    // Never more than core lets one call run (sandbox/call-limits.ts), retries
    // included, as a bound of its own: core refuses past it first.
    if (this.#runs >= sessionMaxRuns) {
      throw new Error("This session has run as many calls as one may.");
    }
    this.#runs += 1;
    const parsed = sessionCallOf(call);
    if (parsed === undefined || !isRecord(stubs)) {
      throw new TypeError("The call isn't in the expected shape.");
    }
    if (parsed.program !== this.#routed) {
      throw new TypeError(
        "The call's program isn't the one its session was opened for."
      );
    }
    // The session's own call names the release it was routed for; one
    // nested in it may name none, and runs in an isolate of its own, as
    // every nested call does, apart from its caller's globals.
    if (
      parsed.release !== this.#release &&
      !(this.#runs > 1 && parsed.release === undefined)
    ) {
      throw new TypeError(
        "The call's release isn't the one its session was opened for."
      );
    }
    const given = (name: string) => {
      const spec = parsed.capabilities[name];
      if (spec === undefined || !(name in stubs)) {
        throw new TypeError(`No capability ${name} was passed.`);
      }
      return capabilityOf(spec, stubs[name]);
    };
    const args = parsed.args.map((arg) =>
      "capability" in arg ? given(arg.capability) : arg.value
    );
    const reader =
      parsed.moduleReader === undefined
        ? undefined
        : given(parsed.moduleReader);
    const { compatibilityFlags } = this.#settings;
    // Node.js on where the call asks for it: the flags that turn it off
    // (`isolateSettings`) dropped. The same list the isolate loads with is
    // the one its quiet module is made for.
    const flags = [
      // On by default at the host's date: the flags that turn it off
      // dropped, never `nodejs_compat` named, which only makes workerd
      // print that it needn't be.
      ...(parsed.nodejsCompat
        ? compatibilityFlags.filter(
            (flag) => !flag.startsWith("no_nodejs_compat")
          )
        : compatibilityFlags),
      ...(parsed.asyncContext ? ["nodejs_als"] : []),
    ];
    const nodejsCompat = hasNodeModules({
      compatibilityDate: this.#settings.compatibilityDate,
      compatibilityFlags: flags,
    });
    // A platform program under its key, kept for its next call, and an
    // App release's function under the release's, kept for that
    // release's next call, as core's Loader keeps one warm on Cloudflare
    // (apps/functions/release-runner.ts); anything else in an isolate of its
    // own, never kept. Its code is made, its chunked modules read, only when
    // the Loader has no isolate of that key (as core's Loader starts a warm
    // one, @grasp-os/compiler `startAppCompiler`): on its first call in
    // this process, or again should the runtime have let its isolate go.
    // The supervisor keeps a process for one key alone, of one owner.
    const kept =
      parsed.program ??
      (parsed.release === undefined ? null : `release:${parsed.release}`);
    const isolate = this.#env.LOADER.get(kept, async () => {
      const chunked =
        typeof reader === "function"
          ? await readChunkedModules(parsed.chunkedModules, reader)
          : {};
      const modules = {
        ...(await packageModules(this.#env.FILES, parsed.packages)),
        ...parsed.modules,
        ...chunked,
      };
      return {
        ...this.#settings,
        compatibilityFlags: flags,
        // Printing nothing to the process's output, the deployment's logs.
        mainModule: parsed.mainModule,
        modules: quietModules(parsed.mainModule, modules, { nodejsCompat }),
        env: {},
        globalOutbound: null,
      };
    });
    const entrypoint: unknown = isolate.getEntrypoint(
      // `default`: the module's default export, as workerd names it.
      parsed.entrypoint === "default" ? undefined : parsed.entrypoint
    );
    // Never undefined, which capnweb would send as such: always a value.
    return (await invoke(entrypoint, parsed.method, args)) ?? null;
  }
}

/** Upgrades `request` to a session, with messages bounded. */
export const sessionResponse = (
  request: Request,
  env: SessionEnv,
  settings: IsolateSettings
): Response =>
  newWorkersWebSocketRpcResponse(
    request,
    new Session(env, settings, {
      program: request.headers.get(sandboxProgramHeader) ?? undefined,
      release: request.headers.get(sandboxReleaseHeader) ?? undefined,
    }),
    {
      limits: { maxMessageSize: 16 * 1024 * 1024, maxDepth: 64 },
    }
  );

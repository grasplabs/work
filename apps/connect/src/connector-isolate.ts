import { connectorIsolateRequests } from "@grasp-os/runtime/connector";
import { whenAborted } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase } from "@grasp-os/shared/runtime";

import type { NativeConnector } from "./bundled-connectors.ts";

// How connect runs a native connector's code: the one place it does
// (connectors.ts). Each isolate has an empty env, limits the runtime
// enforces per call, and no network of its own.
//
// One isolate per person, kept by the Worker Loader, holding all the
// release's connectors: every call a person makes of any of them (their
// tool calls, their sources' sync pages, their event polls, their sign-in
// reads) runs there, and no one else's does. A shared connection, which
// no one person owns, has an isolate of its own (`isolateOwnerOf`). A
// fresh isolate for every call cost a billed Dynamic Worker each: one per
// sync page, and every source is read every couple of minutes. The Loader
// bills a kept isolate once a day for its name, so this is one a day for
// each person with a native connection and each shared native connection,
// however many connectors there are. The name is `quietLoader`'s `kept`:
// the owner, the content hash of every module (each connector's code and
// the wrapper below), and a digest of the settings and the quiet wrapper.
// A warm isolate keeps serving the code it started with under an
// unchanged name, so a new release or new settings never reach old code.
// Each connector is its own module, imported the first time a call names
// it, so an isolate loads only the connectors its owner uses. Loader names
// are private to the calling script, and each organization has its own
// connect, so nothing is shared across organizations.
//
// Threat model:
//
// - People are kept apart by the isolate itself: no two people's calls
//   share one, so nothing of one person's call can reach another's,
//   whatever the connector's code does, and one person's call that takes
//   its isolate down (its CPU or memory limit) fails only that person's
//   calls beside it.
// - The token never enters the isolate. It has no `globalOutbound`
//   (`null`), so the runtime refuses its own `fetch` and sockets: a socket
//   is refused by the runtime, with no log line of connect's. Each call
//   hands it the call's egress handler as an argument (`serve`), whose
//   props, in connect, hold the call's token, its connector's hosts, its
//   routes and expiry. The isolate's `fetch` goes to the egress of the call
//   whose code runs (`AsyncLocalStorage`), and nowhere outside a call, so
//   a person's calls running side by side each reach their own, and one
//   connector's call never gets another connector's credential or hosts.
//   An egress kept past its call is dead: the runtime refuses I/O for
//   another request ("Cannot perform I/O on behalf of a different
//   request", measured on Cloudflare), and its props expire with the call.
//   A call's async context can't be entered from another call either
//   ("Cannot call this AsyncLocalStorage bound function outside of the
//   request in which it was created").
// - What a person's calls share is that person's own: module state, across
//   their accounts and connectors, the isolate's thread, and its memory.
//   A heavy call of one connector can slow or, at a kill, fail that
//   person's other calls; never anyone else's.
// - Only code the release trusts shares a person's isolate: the
//   connectors built into it (`nativeConnectors`). A connector made from
//   a URL runs no code here: its calls go from connect's own MCP client
//   to its server, and its generated source is run once, to read its
//   manifest, in a fresh isolate that reaches nothing (`loadConnector`).
//   Code connect can't trust must never share this isolate, whose egress
//   could carry out what it read here: it would get one of its own, per
//   person and per that connector's source (`isolateOwnerOf` named so,
//   with its own module set), its egress handed in per call the same way.
//
// Memory, against the documented 128 MB of a Worker (Cloudflare let a
// Dynamic Worker reach about 256 MB before it stopped it, measured: 240 MB
// of buffers passed, 270 MB was stopped, and every call then in flight in
// that isolate failed; the next call started a fresh one). The loaded
// connectors hold some 9 MB (Google Workspace 3.4 MB, Microsoft 365
// 5.5 MB, measured in V8). A call that reads a file's content, attaches
// files or reads a sync page (`heavy`) can hold one egress response (at
// most 10 MiB, `maxEgressResponseBytes`), what it makes of it (a Word
// document's text: its document part unzipped, at most 16 MiB, as text,
// and the lines read from it), and its answer as JSON (at most 8 MiB of
// content, `maxContentBytes`): some 80 MB at worst. So a person's heavy
// calls run one at a time in their isolate (`heavyOnly`), the next one
// waiting for the one before, or for that one's deadline; their other
// calls, small reads and writes, don't wait. One heavy call, the loaded
// connectors and a few small calls fit in 128 MB.
//
// Limits stay per call. That rests on measurements on Cloudflare: `cpuMs`
// and `subRequests` apply per invocation, and each `serve` is one;
// requests through the egress argument count as the call's subrequests
// (the fourth request of a call capped at three failed, and the next call
// had three again). A call stopped by its CPU limit was stopped some 2 s
// after it started spinning, even with a far lower limit: until then that
// person's other calls in the isolate wait. Off Cloudflare the Loader
// enforces neither limit.
//
// Whatever a connector logs stays in it (GRA-940): it is loaded through
// `quietLoader`, whose quiet module silences its console before any of its
// modules runs, and keeps what it leaves uncaught from being printed. On
// Cloudflare a Loader isolate's output is dropped anyway, with no tail
// attached, and connect attaches none. On plain workerd it would land in
// connect's own stdout and stderr, the deployment's logs, carrying the
// API's responses and the caller's input it printed.

/** What the runtime enforces on each call of a connector's isolate. */
const limits = {
  // Unlike App code, it calls a provider's API, a bounded number of times.
  cpuMs: 10_000,
  subRequests: connectorIsolateRequests,
};

/**
 * A fresh isolate of connector `code` (one ES module) in `loader`,
 * silenced, with no env and no network: to read the manifest a stored
 * connector's code makes (`manifestIn`).
 */
export const loadConnector = (loader: WorkerLoader, code: string): WorkerStub =>
  quietLoader(loader).load({
    ...isolateBase,
    limits,
    mainModule: "connector.js",
    modules: { "connector.js": code },
    env: {},
    globalOutbound: null,
  });

/**
 * How a person's connector isolate runs: no env and no network of its
 * own, `AsyncLocalStorage` (`nodejs_als`, without the rest of Node.js) for
 * the call whose code runs, and limits per call.
 */
const serving = {
  ...isolateBase,
  compatibilityFlags: [...isolateBase.compatibilityFlags, "nodejs_als"],
  limits,
  env: {},
  globalOutbound: null,
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/** The module that routes `fetch` to the running call's egress. */
const egressModule = "grasp-connector-egress.js";

/** The main module: the entrypoint connect calls (`serve`). */
const entryModule = "grasp-connector.js";

/** The module of the connector named `name`. */
const moduleOf = (name: string): string => `connector-${name}.js`;

/**
 * Imported before any connector's module, so `fetch` is the call's before
 * any of their code runs. It keeps what it uses as the runtime made it.
 * It also lets a person's heavy calls through one at a time (`heavyOnly`):
 * each waits, looking every few milliseconds on its own timer, until the
 * one before has ended, or its time is up (`holdMs`, its call's deadline,
 * after which connect has given up on it and its egress is closed), so
 * no call settles another's promise and none holds the others for ever.
 */
const egressSource = `import { AsyncLocalStorage } from "node:async_hooks";

const calls = new AsyncLocalStorage();
const egressOf = calls.getStore.bind(calls);
const rejected = Promise.reject.bind(Promise);
const TypeErrorOf = TypeError;

export const inCall = calls.run.bind(calls);

let heavy = null;
let heavyUntil = 0;

export const heavyOnly = async (holdMs, run) => {
  while (heavy !== null && Date.now() < heavyUntil) {
    await scheduler.wait(10);
  }
  const mine = {};
  heavy = mine;
  heavyUntil = Date.now() + holdMs;
  try {
    return await run();
  } finally {
    if (heavy === mine) {
      heavy = null;
    }
  }
};

Object.defineProperty(globalThis, "fetch", {
  value: function fetch(input, init) {
    const egress = egressOf();
    return egress === undefined
      ? rejected(new TypeErrorOf("A connector reaches the network only during a call."))
      : egress.fetch(input, init);
  },
  enumerable: true,
  writable: false,
  configurable: false,
});
`;

/**
 * Serves one MCP request of the connector `name` with the call's egress,
 * after the person's heavy call before it when `heavyMs` is above 0 (as
 * long as it holds the others at most). Each connector is imported the
 * first time a call names it.
 */
const entrySourceOf = (names: readonly string[]): string => {
  const imports = names
    .map(
      (name) =>
        `  ${JSON.stringify(name)}: () => import(${JSON.stringify(`./${moduleOf(name)}`)}),`
    )
    .join("\n");
  return `import { WorkerEntrypoint } from "cloudflare:workers";
import { heavyOnly, inCall } from "./${egressModule}";

const connectors = {
${imports}
};

export default class Connectors extends WorkerEntrypoint {
  async serve(name, request, egress, heavyMs) {
    if (!Object.hasOwn(connectors, name)) {
      throw new TypeError("No such connector here.");
    }
    const { default: connector } = await connectors[name]();
    const run = () => inCall(egress, () => connector.fetch(request, this.env, this.ctx));
    return heavyMs > 0 ? await heavyOnly(heavyMs, run) : await run();
  }
}
`;
};

/** The modules of an isolate of `connectors`: each its own, and the wrapper's. */
const modulesOf = (connectors: readonly NativeConnector[]) => ({
  mainModule: entryModule,
  modules: {
    [entryModule]: entrySourceOf(
      connectors.map(({ manifest }) => manifest.name)
    ),
    [egressModule]: egressSource,
    ...Object.fromEntries(
      connectors.map(({ manifest, code }) => [moduleOf(manifest.name), code])
    ),
  },
});

/**
 * Each connector's content hash, kept as text, never a promise of it,
 * which would be the request's that made it (no-shared-io).
 */
const connectorHashes = new Map<NativeConnector, string>();

/** The SHA-256 of `connector`'s code. */
const connectorHashOf = async (connector: NativeConnector): Promise<string> => {
  const known = connectorHashes.get(connector);
  if (known !== undefined) {
    return known;
  }
  const hash = await sha256Hex(connector.code);
  connectorHashes.set(connector, hash);
  return hash;
};

/**
 * The content hash of an isolate of `connectors`: the first 24 hex
 * characters of the SHA-256 of every module it gets, each connector's by
 * its own hash.
 */
const contentHashOf = async (
  connectors: readonly NativeConnector[]
): Promise<string> => {
  const hashes = await Promise.all(
    connectors.map(
      async (connector) =>
        `${connector.manifest.name}:${await connectorHashOf(connector)}`
    )
  );
  const digest = await sha256Hex(
    JSON.stringify([egressSource, entrySourceOf([]), hashes])
  );
  return digest.slice(0, 24);
};

/** The owner of the person `userId`'s isolate. */
export const personIsolateOwner = (userId: string): string =>
  `person:${userId}`;

/** What `isolateOwnerOf` reads of a connection. */
interface OwnedConnection {
  id: string;
  scope: "personal" | "shared";
  ownerUserId: string | null;
}

/**
 * Whose isolate a connection's calls run in: its person's, for a personal
 * connection, or the connection's own, for a shared one, which no one
 * person owns.
 */
export const isolateOwnerOf = ({
  id,
  scope,
  ownerUserId,
}: OwnedConnection): string =>
  scope === "personal" && ownerUserId !== null
    ? personIsolateOwner(ownerUserId)
    : `connection:${id}`;

/** The entrypoint of a connector isolate. */
interface ServingEntrypoint {
  serve: (
    name: string,
    request: Request,
    egress: Fetcher,
    heavyMs: number
  ) => Promise<Response>;
}

/** Whether `entry` serves as `entrySourceOf`'s entrypoint does. */
const isServing = (entry: unknown): entry is ServingEntrypoint =>
  typeof entry === "object" &&
  entry !== null &&
  typeof Reflect.get(entry, "serve") === "function";

/** One MCP request of a connector, answered with the call's egress. */
type ConnectorServe = (request: Request, egress: Fetcher) => Promise<Response>;

/** One call of a connector, as `connectorIsolate` serves it. */
export interface ConnectorCall {
  /** The connector, one of `connectors`. */
  connector: NativeConnector;
  /** Whose isolate it runs in (`isolateOwnerOf`). */
  owner: string;
  /**
   * Whether it can hold much memory (see the header): it waits for its
   * owner's heavy call before it.
   */
  heavy: boolean;
  /** How long the call may take in all: as long as a heavy one holds others. */
  timeoutMs: number;
}

/**
 * The MCP requests of one call, each answered with the egress it is
 * handed as the call's one way out, in the isolate of the call's owner
 * holding `connectors` (the release's).
 */
export const connectorIsolate = (
  loader: WorkerLoader,
  connectors: readonly NativeConnector[],
  { connector, owner, heavy, timeoutMs }: ConnectorCall
): ConnectorServe => {
  let entry: ServingEntrypoint | undefined;
  const entryOf = async (): Promise<ServingEntrypoint> => {
    const found: unknown = quietLoader(loader)
      .kept(
        `connectors:${owner}`,
        await contentHashOf(connectors),
        serving,
        async () => await Promise.resolve(modulesOf(connectors))
      )
      .getEntrypoint();
    if (!isServing(found)) {
      throw new TypeError("A connector's isolate serves no calls.");
    }
    return found;
  };
  return async (request, egress) => {
    entry ??= await entryOf();
    // The signal connect's MCP client ends its wait with can't cross into
    // the isolate, so it is honoured here as `fetch` honours it: the
    // answer refused once it aborts, its body cut off after. The egress
    // closes with the call on its own (`expiresAt`).
    const { signal } = request;
    const response = await Promise.race([
      entry.serve(
        connector.manifest.name,
        new Request(request, { signal: null }),
        egress,
        heavy ? timeoutMs : 0
      ),
      whenAborted(signal),
    ]);
    return new Response(
      response.body?.pipeThrough(new TransformStream(), { signal }) ?? null,
      response
    );
  };
};

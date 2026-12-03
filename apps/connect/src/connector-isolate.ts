import { connectorIsolateRequests } from "@grasp-os/runtime/connector";
import { whenAborted } from "@grasp-os/shared/deadline";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase } from "@grasp-os/shared/runtime";

import type { NativeConnector } from "./bundled-connectors.ts";

// How connect loads a native connector's code: the one place it does
// (connectors.ts). Each loaded isolate has an empty env, limits the
// runtime enforces per call, and no network of its own.
//
// One isolate per person per connector build, kept by the Worker Loader:
// every call a person makes of a connector, through any of their accounts
// of it, runs in that person's isolate, and no one else's does. A shared
// connection, which no one person owns, has an isolate of its own. A sign-
// in's read, on no connection yet, gets a fresh one. A fresh isolate for
// every call cost a billed Dynamic Worker each: one per sync page, and
// every source is read every couple of minutes. The Loader bills a kept
// isolate once a day for its name: one a day for each person (and shared
// connection) using a connector that day. The name is `quietLoader`'s
// `kept`: the connector and its owner (`isolateOwnerOf`), the content hash
// of every module (the connector's code and the wrapper below), and a
// digest of the settings. A warm isolate keeps serving the code it started
// with under an unchanged name, so the name covers everything the Loader
// is handed. Loader names are private to the calling script, and each
// organization has its own connect, so nothing is shared across
// organizations.
//
// Threat model of the kept isolate:
//
// - People are kept apart by the isolate itself: no two people's calls
//   share one, so nothing of one person's call can reach another's,
//   whatever the connector's code does, and one person's call that takes
//   its isolate down (its CPU or memory limit) fails only that person's
//   calls beside it.
// - The token never enters it. The isolate has no `globalOutbound`
//   (`null`), so the runtime refuses its own `fetch` and sockets: a socket
//   is refused by the runtime with no log line of connect's. Each call
//   hands it the call's egress handler as an argument (`serve`), whose
//   props in connect carry the call's token, routes and expiry. The
//   isolate's `fetch` goes to the egress of the call whose code runs
//   (`AsyncLocalStorage`), and nowhere outside a call, so calls running
//   side by side each reach their own.
// - Nothing of a call outlives it. An egress kept past its call is dead:
//   the runtime refuses I/O for another request ("Cannot perform I/O on
//   behalf of a different request", measured on Cloudflare), and its props
//   expire with the call. A call's async context can't be entered from
//   another call either ("Cannot call this AsyncLocalStorage bound
//   function outside of the request in which it was created").
// - What is given up is fresh memory per call: one person's calls share
//   the isolate's module state, across their accounts of the connector
//   too. What one call could leave there is that person's own data, which
//   they can read anyway; that it stays out is held by two tools: lint
//   rule grasp/no-module-state over our connector code, its runtime, kit
//   and what they import, and a scan of the built bundles, libraries
//   included (apps/connect/connector-state.test.ts), whose list names the
//   state found and why it holds nothing of a call's. The intrinsic
//   prototypes are frozen before any connector code runs (`egressSource`),
//   so a call can't change a built-in for the next; all but
//   `Error.prototype`, whose `name` both our `ToolError` and zod set on
//   their own instances, which a frozen one refuses. A connector someone
//   else wrote gets an isolate per connection instead (GRA-1378, not built
//   yet), its egress handed in per call the same way.
// - Limits stay per call. That rests on measurements on Cloudflare:
//   `cpuMs` and `subRequests` apply per invocation, and each `serve` is
//   one; requests through the egress argument count as the call's
//   subrequests (the fourth request of a call capped at three failed, and
//   the next call had three again). Each response's size is the egress's
//   to cap, per request, and each answer's connect's MCP client's, per
//   call. Off Cloudflare the Loader enforces neither limit, as before.
// - A stuck call holds only its person's calls. A call waiting on I/O
//   holds nothing: connect gives up on it at its deadline
//   (`callTimeoutMs`) and its egress closes with the call. A call spinning
//   on the CPU holds the isolate's one thread, so that person's other
//   calls of the connector wait, for at most its CPU limit (`cpuMs`, ten
//   seconds).
// - A call stopped by its CPU or memory limit takes its isolate down, and
//   the same person's calls running beside it can fail with it.
//   (Measured on Cloudflare at a CPU kill: the next call started a fresh
//   isolate, and calls waiting on I/O then finished; nothing promises
//   that, and a memory kill wasn't measured.) A call that throws leaves
//   the isolate as it was, and the `fetch` the wrapper puts in place can't
//   be replaced.
//
// Whatever the connector logs stays in it (GRA-940): it is loaded through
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
 * How a connector's isolate loaded once for one answer runs (`manifestIn`):
 * no importable env, limits per call, and the `globalOutbound` its caller
 * gives.
 */
const isolate = {
  ...isolateBase,
  limits,
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/**
 * A fresh isolate of connector `code` (one ES module) in `loader`,
 * silenced, reaching the network only through `globalOutbound`, or not
 * at all with `null`.
 */
export const loadConnector = (
  loader: WorkerLoader,
  code: string,
  globalOutbound: Fetcher | null
): WorkerStub =>
  quietLoader(loader).load({
    ...isolate,
    mainModule: "connector.js",
    modules: { "connector.js": code },
    env: {},
    globalOutbound,
  });

/**
 * How a serving connector's isolate runs: no env and no network of its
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

/** The connector's own module, as connect's build makes it. */
const connectorModule = "connector.js";

/** The module that routes `fetch` to the running call's egress. */
const egressModule = "grasp-connector-egress.js";

/** The main module: the entrypoint connect calls (`serve`). */
const entryModule = "grasp-connector.js";

/**
 * Imported before the connector's module, so the intrinsic prototypes are
 * frozen and `fetch` is the call's before any of its code runs. It keeps
 * what it uses as the runtime made it.
 */
const egressSource = `import { AsyncLocalStorage } from "node:async_hooks";

for (const intrinsic of [Object, Array, Function, String, RegExp, Promise, Map, Set]) {
  Object.freeze(intrinsic.prototype);
}

const calls = new AsyncLocalStorage();
const egressOf = calls.getStore.bind(calls);
const rejected = Promise.reject.bind(Promise);
const TypeErrorOf = TypeError;

export const inCall = calls.run.bind(calls);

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

/** Serves one MCP request of the connector with the call's egress. */
const entrySource = `import { WorkerEntrypoint } from "cloudflare:workers";
import { inCall } from "./${egressModule}";
import connector from "./${connectorModule}";

export default class Connector extends WorkerEntrypoint {
  serve(request, egress) {
    return inCall(egress, () => connector.fetch(request, this.env, this.ctx));
  }
}
`;

/** A connector's modules, its own and the wrapper's. */
const modulesOf = ({ code }: NativeConnector) => ({
  mainModule: entryModule,
  modules: {
    [entryModule]: entrySource,
    [egressModule]: egressSource,
    [connectorModule]: code,
  },
});

/**
 * Each connector's content hash: the first 24 hex characters of the
 * SHA-256 of its modules, the wrapper's included. Kept as text, never a
 * promise of it, which would be the request's that made it (no-shared-io).
 */
const contentHashes = new Map<NativeConnector, string>();

/** The content hash of `connector`'s isolate's modules. */
const contentHashOf = async (connector: NativeConnector): Promise<string> => {
  const known = contentHashes.get(connector);
  if (known !== undefined) {
    return known;
  }
  const digest = await sha256Hex(JSON.stringify(modulesOf(connector)));
  const hash = digest.slice(0, 24);
  contentHashes.set(connector, hash);
  return hash;
};

/** The entrypoint of a serving connector's isolate. */
interface ServingEntrypoint {
  serve: (request: Request, egress: Fetcher) => Promise<Response>;
}

/** Whether `entry` serves as `entrySource`'s entrypoint does. */
const isServing = (entry: unknown): entry is ServingEntrypoint =>
  typeof entry === "object" &&
  entry !== null &&
  typeof Reflect.get(entry, "serve") === "function";

/** One MCP request of a connector, answered with the call's egress. */
type ConnectorServe = (request: Request, egress: Fetcher) => Promise<Response>;

/** What `isolateOwnerOf` reads of a connection. */
interface OwnedConnection {
  id: string;
  scope: "personal" | "shared";
  ownerUserId: string | null;
}

/**
 * Whose isolate a connection's calls run in: its person's, for a personal
 * connection (all their accounts of the connector), or the connection's
 * own, for a shared one, which no one person owns.
 */
export const isolateOwnerOf = ({
  id,
  scope,
  ownerUserId,
}: OwnedConnection): string =>
  scope === "personal" && ownerUserId !== null
    ? `person:${ownerUserId}`
    : `connection:${id}`;

/**
 * The MCP requests of one call of `connector`, each answered with the
 * egress it is handed as the call's one way out: in the isolate kept for
 * `owner` (`isolateOwnerOf`), or in a fresh one of the call's own with
 * `null` (a sign-in's read, on no connection yet). A connector someone
 * else wrote would be kept per connection instead.
 */
export const connectorIsolate = (
  loader: WorkerLoader,
  connector: NativeConnector,
  owner: string | null
): ConnectorServe => {
  let entry: ServingEntrypoint | undefined;
  const entryOf = async (): Promise<ServingEntrypoint> => {
    const quiet = quietLoader(loader);
    const stub =
      owner === null
        ? quiet.get(null, () => ({ ...serving, ...modulesOf(connector) }))
        : quiet.kept(
            `connector:${connector.manifest.name}:${owner}`,
            await contentHashOf(connector),
            serving,
            async () => await Promise.resolve(modulesOf(connector))
          );
    const found: unknown = stub.getEntrypoint();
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
      entry.serve(new Request(request, { signal: null }), egress),
      whenAborted(signal),
    ]);
    return new Response(
      response.body?.pipeThrough(new TransformStream(), { signal }) ?? null,
      response
    );
  };
};

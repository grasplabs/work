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
// One isolate per connection, kept by the Worker Loader. A fresh isolate
// for every call cost a billed Dynamic Worker each: one per sync page, and
// every source is read every couple of minutes. The Loader bills a kept
// isolate once a day for its name. The name is the connector's build (its
// code and the wrapper modules below), then `quietLoader`'s digest of the
// settings (`kept`), then the connection. A warm isolate keeps serving the
// code it started with under an unchanged name, so the name covers
// everything the Loader is handed.
//
// Threat model of the kept isolate:
//
// - The token never enters it. The isolate has no `globalOutbound`
//   (`null`), so the runtime refuses its own `fetch` and sockets. Each
//   call hands it the call's egress handler as an argument (`serve`),
//   whose props in connect carry the call's token, routes and expiry. The
//   isolate's `fetch` goes to the egress of the call whose code runs
//   (`AsyncLocalStorage`), and nowhere outside a call, so calls running
//   side by side each reach their own.
// - Nothing of a call outlives it. An egress kept past its call is dead:
//   the runtime refuses I/O for another request ("Cannot perform I/O on
//   behalf of a different request", measured on Cloudflare), and its props
//   expire with the call. A call's async context can't be entered from a
//   later one either ("Cannot call this AsyncLocalStorage bound function
//   outside of the request in which it was created").
// - Limits stay per call. Cloudflare applies `cpuMs` and `subRequests` per
//   invocation, and each `serve` is one; requests through the egress
//   argument count as the call's subrequests (measured on Cloudflare: the
//   fourth request of a call capped at three failed, and the next call had
//   three again). Off Cloudflare the Loader enforces neither, as before.
// - A stopped call doesn't break the next. A call stopped at its CPU limit
//   takes its isolate with it, and the next call starts a fresh one
//   (measured on Cloudflare; calls of the connection in flight then
//   finished). A call that throws leaves the isolate as it was, and the
//   `fetch` the wrapper puts in place can't be replaced.
// - What is given up is fresh memory per call. Calls of one connection,
//   the same person's same account, share the isolate: what one call's
//   code keeps in module state the next can read, and calls running side
//   by side share its memory limit. Nothing is shared across connections,
//   people or organizations: each connection has its own name. Our
//   connectors keep nothing in module state (runtime/connector/server.ts).
//   No connector someone else wrote runs here yet (GRA-1378); its calls
//   can carry their egress the same way into an isolate named by its
//   source, or a fresh one, as the sign-in's read here gets.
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
 * Imported before the connector's module, so `fetch` is the call's before
 * any of its code runs. It keeps what it uses as the runtime made it.
 */
const egressSource = `import { AsyncLocalStorage } from "node:async_hooks";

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
 * Each connector's build: `name+<hash>`, the first 24 hex characters of
 * the SHA-256 of its modules, the wrapper's included. Kept as text, never
 * a promise of it, which would be the request's that made it (no-shared-io).
 */
const builds = new Map<NativeConnector, string>();

/** The build of `connector`'s isolate, for its name. */
const buildOf = async (connector: NativeConnector): Promise<string> => {
  const known = builds.get(connector);
  if (known !== undefined) {
    return known;
  }
  const hash = await sha256Hex(JSON.stringify(modulesOf(connector)));
  const build = `${connector.manifest.name}+${hash.slice(0, 24)}`;
  builds.set(connector, build);
  return build;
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

/**
 * The MCP requests of one call of `connector`, each answered with the
 * egress it is handed as the call's one way out: in the isolate kept for
 * `connectionId`, or in one of the call's own with `null` (a sign-in's
 * read, on no connection yet).
 */
export const connectorIsolate = (
  loader: WorkerLoader,
  connector: NativeConnector,
  connectionId: string | null
): ConnectorServe => {
  let entry: ServingEntrypoint | undefined;
  const entryOf = async (): Promise<ServingEntrypoint> => {
    const quiet = quietLoader(loader);
    const stub =
      connectionId === null
        ? quiet.load({ ...serving, ...modulesOf(connector) })
        : quiet.kept(
            `connector:${await buildOf(connector)}:${connectionId}`,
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

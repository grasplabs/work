import {
  connectorIsolateRequests,
  httpRunnerBusy,
  manifestMethod,
} from "@grasp-os/runtime/connector";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase } from "@grasp-os/shared/runtime";
import { tracing } from "cloudflare:workers";

import type { ReadProps } from "../calls/http-runner.ts";
import { mcpServer } from "../mcp/mcp.ts";
import type { NativeConnector } from "./bundled-connectors.ts";

// Every invocation gets its own egress. Only audited, networkless release
// modules can keep an isolate, and only with per-entrypoint props.
//
// Whatever the connector logs stays in it (GRA-940): it is loaded through
// `quietLoader`, whose quiet module silences its console before any of its
// modules runs, and keeps what it leaves uncaught from being printed. On
// Cloudflare a Loader isolate's output is dropped anyway, with no tail
// attached, and connect attaches none. On plain workerd it would land in
// connect's own stdout and stderr, the deployment's logs, carrying the
// API's responses and the caller's input it printed.

/**
 * How a connector's isolate runs: no importable env, and limits per call,
 * enforced by the runtime. Its env is empty; its one way out is the egress
 * handler, bound to the invocation.
 */
const isolate = {
  ...isolateBase,
  // Unlike App code, it calls a provider's API, a bounded number of times.
  limits: { cpuMs: 10_000, subRequests: connectorIsolateRequests },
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
  quietLoader(loader, {
    tracing,
    purpose: globalOutbound === null ? "manifest" : "connector",
  }).load({
    ...isolate,
    mainModule: "connector.js",
    modules: { "connector.js": code },
    env: {},
    globalOutbound,
  });

/** The URL connect's MCP client posts to; the isolate answers any. */
export const connectorEndpoint = "https://connector.internal/mcp";

/** The build of connector `name` whose code's SHA-256 is `codeSha256`. */
export const releaseNamed = (name: string, codeSha256: string): string =>
  `${name}+${codeSha256.slice(0, 16)}`;

/** The build a connector's code makes (`releaseNamed`). */
export const releaseOf = async ({
  manifest,
  code,
  retainedHash,
}: NativeConnector): Promise<string> =>
  releaseNamed(manifest.name, retainedHash ?? (await sha256Hex(code)));

/**
 * The manifest connector `code` makes, as its server answers it in a
 * fresh isolate that reaches nothing (`manifestMethod`), read by the MCP
 * client with its own cap (a manifest is a few kilobytes): unchecked, for
 * its caller to check. Undefined when the code doesn't load or answer, or
 * answers more than that.
 */
export const manifestIn = async (
  loader: WorkerLoader,
  code: string
): Promise<unknown> => {
  try {
    const entrypoint = loadConnector(loader, code, null).getEntrypoint();
    return await mcpServer(
      connectorEndpoint,
      async (request) => await entrypoint.fetch(request)
    ).send(manifestMethod, {});
  } catch {
    return undefined;
  }
};

export type ReleasePurpose =
  | "connectorRelease"
  | "connectorPoll"
  | "connectorContent"
  | "connectorPlaces"
  | "connectorAddresses";

/** A retained module has no network. Only its entrypoint for this call
 * receives the egress binding. Never cache the entrypoint itself. */
export const retainedEntrypoint = (
  loader: WorkerLoader,
  runner: {
    name: string;
    hash: string;
    code: string;
    purpose: ReleasePurpose | "connectorHttp";
  },
  props: ReadProps | Omit<ReadProps, "call">
) => {
  const quiet = quietLoader(loader, { tracing, purpose: runner.purpose });
  const settings = { ...isolate, globalOutbound: null };
  const modules = {
    mainModule: "runner.js",
    modules: { "runner.js": runner.code },
  };
  const options = { props };
  const kept = quiet
    .kept(
      runner.name,
      runner.hash,
      settings,
      async () => await Promise.resolve(modules)
    )
    .getEntrypoint(undefined, options);
  let dedicated: typeof kept | undefined;
  return {
    async fetch(request: Request): Promise<Response> {
      if (dedicated !== undefined) {
        return await dedicated.fetch(request);
      }
      // Crossing isolates consumes the request even when the runner declines
      // it unread. Only that private response can move this MCP exchange
      // (including the remaining handshake and call) to its own isolate.
      try {
        const response = await kept.fetch(request.clone());
        if (
          response.status !== 503 ||
          response.headers.get(httpRunnerBusy) !== "1"
        ) {
          return response;
        }
        dedicated = quietLoader(loader, {
          tracing,
          purpose: "connectorOverflow",
        })
          .load({ ...settings, ...modules })
          .getEntrypoint(undefined, options);
        return await dedicated.fetch(request);
      } finally {
        if (!request.bodyUsed) {
          await request.body?.cancel();
        }
      }
    },
  };
};

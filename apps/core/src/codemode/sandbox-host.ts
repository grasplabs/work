import { AsyncLocalStorage } from "node:async_hooks";

import type {
  CodemodeRemote,
  CodemodeRemoteExchange,
  CodemodeRemoteRequest,
} from "@earendil-works/pi-codemode/portable";
import { log } from "@grasp-os/shared/log";
import { quietLoader } from "@grasp-os/shared/quiet-loader";

import { codeLimits, codeTimeoutMs } from "../code-mode.ts";
import { sandbox } from "../sandbox.ts";
import { sessionHost } from "../sandboxed.ts";
import { quickjsAsset, quickjsModule, sandboxAsset } from "./asset.ts";
import { sessionRemote } from "./sandbox-session.ts";

// Where a chat's scripts run (pi's code mode, chat-agent.ts): pi's own
// sandbox (sandbox.ts in this folder), built into core's static assets.
// On Cloudflare, each person's in a Dynamic Worker the Loader keeps under
// their name and the sandbox's build: their chats share it, nobody else's
// do, and a new build starts a new one. It has no bindings, no network
// (`globalOutbound: null`, which a kept isolate must say) and a CPU limit
// of its own, so a script that computes forever is ended there, as one
// failed script, never in the chat's object. On-prem, where the runtime
// bounds no CPU, each script runs in a session of the sandbox supervisor
// instead, which kills it at its deadline (sandbox-session.ts here).

/** The sandbox's code, as core's static assets hold it, and its hash. */
interface SandboxCode {
  source: string;
  quickjs: ArrayBuffer;
  /** SHA-256 of both, hex: what the kept isolate's name ends in. */
  hash: string;
}

/** Thrown when the sandbox's code is missing: a deployment built without it. */
export class CodemodeSandboxMissingError extends Error {
  constructor() {
    super("The sandbox that runs code isn't available right now.");
    this.name = "CodemodeSandboxMissingError";
  }
}

/**
 * One of the sandbox's files from core's static assets. They answer
 * unknown paths with the frontend's index.html, so anything of another
 * type means it is missing.
 */
const assetOf = async (
  assets: Fetcher,
  path: string,
  type: string
): Promise<Response> => {
  const response = await assets.fetch(`https://assets/${path}`);
  const given = response.headers.get("content-type") ?? "";
  if (!(response.ok && given.includes(type))) {
    log.error("codemode.sandbox_missing", { path, status: response.status });
    throw new CodemodeSandboxMissingError();
  }
  return response;
};

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** The sandbox's code, read once per isolate of core's. */
const codes = new WeakMap<Fetcher, SandboxCode>();

/** The sandbox's code, read once per isolate: again after a failed read. */
export const sandboxCode = async (assets: Fetcher): Promise<SandboxCode> => {
  const known = codes.get(assets);
  if (known !== undefined) {
    return known;
  }
  const [source, quickjs] = await Promise.all([
    assetOf(assets, sandboxAsset, "javascript").then(
      async (response) => await response.text()
    ),
    assetOf(assets, quickjsAsset, "wasm").then(
      async (response) => await response.arrayBuffer()
    ),
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array([
      ...new TextEncoder().encode(source),
      ...new Uint8Array(quickjs),
    ])
  );
  const code = { source, quickjs, hash: hex(digest).slice(0, 32) };
  codes.set(assets, code);
  return code;
};

/**
 * How a person's sandbox isolate runs: no bindings, no network, and the
 * CPU a script may use (`codeLimits.cpuMs`): the runtime ends the isolate
 * past it, which pi reports as the script's one failure.
 */
const isolateSettings = {
  ...sandbox,
  env: {},
  globalOutbound: null,
  limits: { cpuMs: codeLimits.cpuMs },
} as const;

/** What the sandbox's isolate answers: pi's one method. */
interface SandboxEntrypoint extends Rpc.WorkerEntrypointBranded {
  execute: (
    request: CodemodeRemoteRequest,
    exchange: CodemodeRemoteExchange
  ) => Promise<void>;
}

/** What reaching a person's sandbox needs of core's env. */
export type CodemodeSandboxEnv = Pick<
  Env,
  | "ASSETS"
  | "CODE_RUN_TIMEOUT_MS"
  | "LOADER"
  | "RUNTIME_PROFILE"
  | "SANDBOX_HOST"
  | "SANDBOX_IN_PROCESS"
>;

/**
 * pi's remote end of `personId`'s sandbox (`RemoteCodemodeSandbox`): their
 * kept isolate on Cloudflare, a sandbox session on-prem.
 */
export const codemodeRemote = (
  env: CodemodeSandboxEnv,
  personId: string,
  /** The run of the script it serves, if any: its App calls nest under it on-prem. */
  runId: () => Promise<string | undefined>
): CodemodeRemote => ({
  execute: async (request, exchange) => {
    const code = await sandboxCode(env.ASSETS);
    const host = sessionHost(env);
    if (host !== undefined) {
      await sessionRemote(
        host,
        code,
        `person:${personId}`,
        codeTimeoutMs(env),
        runId
      ).execute(request, exchange);
      return;
    }
    const entry = quietLoader(env.LOADER)
      .kept(
        `codemode:person:${personId}`,
        code.hash,
        isolateSettings,
        async () =>
          await Promise.resolve({
            mainModule: "sandbox.js",
            modules: {
              "sandbox.js": code.source,
              [quickjsModule]: { wasm: code.quickjs },
            },
          })
      )
      .getEntrypoint<SandboxEntrypoint>();
    await entry.execute(request, exchange);
  },
});

/**
 * The code tool call whose script runs now, as pi's code tool runs it
 * (agent.ts `codeParts`): the run a script's sandbox serves is found by it
 * (`CodeRuns.of`), also when pi takes the script up again after a restart.
 */
export const scriptCall = new AsyncLocalStorage<string>();

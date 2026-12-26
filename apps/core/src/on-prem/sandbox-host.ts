/**
 * The on-prem profile's sandbox host: where core's untrusted isolates run
 * on plain workerd, in a workerd process of their own.
 *
 * Plain workerd enforces no `limits.cpuMs`, and runs a process's requests
 * on one thread: a busy loop in a Loader isolate holds every Worker in its
 * process, core's own timers included, until it ends. Nothing inside a
 * process can interrupt it. So on-prem, core doesn't load untrusted code
 * itself: it sends the isolate to this Worker, which a supervisor
 * (scripts/workerd-sandbox.ts) serves in a pool of workerd processes,
 * one call per process at a time (a process kept for one of core's own
 * programs, or for one App release, serving that program's or release's
 * calls alone), and kills the process whose call runs
 * past its deadline. A busy loop then costs its own call and one process,
 * never core.
 *
 * Core never sees this module. On Cloudflare, whose runtime enforces
 * `cpuMs`, core loads the isolate with its own Loader, as it always has
 * (apps/core/src/sandbox/sandboxed.ts). An env-less isolate comes as one call,
 * modules in and JSON out (`/call`). One that reaches back into core comes
 * as a session (`/session`, sandbox-session.ts): a WebSocket per call that
 * carries the capabilities core passes it, as no workerd stub crosses a
 * process.
 *
 * Whatever it's sent, the isolate gets no env and no network: this Worker
 * sets both itself. Nor does it print anything to the process's output,
 * which the deployment's logs share (@grasp-os/shared/quiet-isolate). It has no binding but its Loader, so code that escaped
 * its isolate would find nothing here: no storage, no secrets.
 */

import { hasNodeModules, quietModules } from "@grasp-os/shared/quiet-isolate";

import {
  packageModules,
  packageRefsOf,
  sessionResponse,
} from "./sandbox-session.ts";
import { isolateSettings } from "./sandbox-settings.ts";

/** What the workerd config gives this Worker. */
interface SandboxHostEnv {
  LOADER: WorkerLoader;
  /** This process's own folder, read-only: its call's package files. */
  FILES: Fetcher;
}

/** The isolate's code: its modules, its package files, and which is its main one. */
interface IsolateCode {
  mainModule: string;
  modules: Record<string, string>;
  packages: { name: string; sha256: string }[];
}

/** One call: the isolate's code, and which entrypoint method to call with what. */
interface SandboxCall {
  worker: IsolateCode;
  entrypoint: string;
  method: string;
  args: unknown[];
  /** Whether the isolate gets `AsyncLocalStorage` (`nodejs_als`), as a session may. */
  asyncContext: boolean;
}

/** What a call comes to: its JSON result, or why it threw. */
type SandboxAnswer =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

/** The most of an error's message a refusal keeps. */
const maxMessage = 2000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) &&
  Object.values(value).every((entry) => typeof entry === "string");

/**
 * `body` as a call, or undefined for anything else. Only the code, and
 * whether it gets `AsyncLocalStorage`, are read from it: anything else it
 * carries (an env, an outbound, other flags, limits) is ignored.
 */
const callOf = (body: unknown): SandboxCall | undefined => {
  if (!isRecord(body) || !isRecord(body.worker)) {
    return undefined;
  }
  const { worker, entrypoint, method, args, asyncContext = false } = body;
  const { mainModule, modules } = worker;
  const packages = packageRefsOf(worker.packages);
  if (
    typeof mainModule !== "string" ||
    !isStringRecord(modules) ||
    packages === undefined ||
    typeof entrypoint !== "string" ||
    typeof method !== "string" ||
    !Array.isArray(args) ||
    typeof asyncContext !== "boolean"
  ) {
    return undefined;
  }
  return {
    worker: { mainModule, modules, packages },
    entrypoint,
    method,
    args,
    asyncContext,
  };
};

/** Runs `call` in an isolate of its own: no env, no network, no cache. */
const run = async (
  env: SandboxHostEnv,
  { worker, entrypoint, method, args, asyncContext }: SandboxCall,
  packaged: Record<string, string>
): Promise<SandboxAnswer> => {
  try {
    const settings = {
      ...isolateSettings,
      compatibilityFlags: [
        ...isolateSettings.compatibilityFlags,
        ...(asyncContext ? ["nodejs_als"] : []),
      ],
    };
    const stub: unknown = env.LOADER.get(null, () => ({
      ...settings,
      mainModule: worker.mainModule,
      // Printing nothing to the process's output, the deployment's logs.
      modules: quietModules(
        worker.mainModule,
        { ...packaged, ...worker.modules },
        {
          nodejsCompat: hasNodeModules(settings),
        }
      ),
      env: {},
      globalOutbound: null,
    })).getEntrypoint(entrypoint);
    // An RPC stub answers any method name with a function.
    const fn: unknown =
      isRecord(stub) || typeof stub === "function"
        ? Reflect.get(stub, method)
        : undefined;
    if (typeof fn !== "function") {
      return { ok: false, message: "The entrypoint has no such method." };
    }
    const value: unknown = await Reflect.apply(fn, stub, args);
    // Never undefined, which JSON drops: an answer always carries its value,
    // so whatever the App's code returns reads as its answer, never as an
    // outage (apps/core/src/sandbox/sandboxed.ts).
    return { ok: true, value: value ?? null };
  } catch (error) {
    return {
      ok: false,
      message: (error instanceof Error ? error.message : String(error)).slice(
        0,
        maxMessage
      ),
    };
  }
};

export default {
  async fetch(request: Request, env: SandboxHostEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health" && request.method === "GET") {
      return new Response("ok");
    }
    if (
      pathname === "/session" &&
      request.headers.get("upgrade") === "websocket"
    ) {
      return sessionResponse(request, env, isolateSettings);
    }
    if (pathname !== "/call" || request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response("The call isn't JSON.", { status: 400 });
    }
    const call = callOf(body);
    if (call === undefined) {
      return new Response("The call isn't in the expected shape.", {
        status: 400,
      });
    }
    let packaged: Record<string, string>;
    try {
      packaged = await packageModules(env.FILES, call.worker.packages);
    } catch {
      // Nothing of the call ran: the sandbox, not the App.
      return new Response("The call's package files aren't here.", {
        status: 503,
      });
    }
    const answer = await run(env, call, packaged);
    try {
      return Response.json(answer);
    } catch {
      // What the App's code answered doesn't serialize: its failure.
      return Response.json({ ok: false, message: "The answer isn't JSON." });
    }
  },
} satisfies ExportedHandler<SandboxHostEnv>;

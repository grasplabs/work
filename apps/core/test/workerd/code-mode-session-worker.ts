import {
  appModuleName,
  kitModuleName,
  serverEntryPath,
  serverRunner,
} from "@grasp-os/compiler";
import { defineApp, defineSchema, defineTable, v } from "@grasp-os/runtime/app";
import { inspectApp, registerApp } from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";

import { codeRuntime, describeRun, runCode } from "../../src/code-mode.ts";
import type { CodeInput } from "../../src/code-mode.ts";
import type { OpenStore } from "../../src/data-stores.ts";
import { hostFunctionCall } from "../../src/function-host.ts";
import { releaseRunner } from "../../src/release-runner.ts";
import { runSessionOf } from "../../src/run-sessions.ts";
import { sessionHost } from "../../src/sandboxed.ts";
import { callRuntimeStandIn } from "./call-runtime-stand-in.ts";

// Code Mode on the on-prem sandbox (scripts/workerd-sandbox-code-mode.test.ts):
// the same `runCode` core runs, with `SANDBOX_HOST` bound to the sandbox
// supervisor as on-prem binds it, so each run is a sandbox session and its
// capabilities reach this Worker through it.

/** Calls the API took, across every case. */
let calls = 0;

interface StandInEnv {
  LOADER: WorkerLoader;
  RUNTIME_PROFILE: string;
  SANDBOX_HOST: Fetcher;
}

// An App with one action, its code the isolate's: as core runs a sealed
// release's functions (app-functions.ts), here with a runner of its own.
const schema = defineSchema({
  notes: defineTable({ title: v.string() }).access({
    read: "owner",
    write: "owner",
  }),
});
const { action } = serverModule(schema);
const { manifest } = inspectApp(
  registerApp({
    config: defineApp({ name: "Jobs" }),
    schema,
    modules: {
      jobs: {
        echo: action({
          args: { n: v.number() },
          returns: v.object({ n: v.number() }),
          handler: (_ctx, args) => args,
        }),
      },
    },
    migrations: [],
  })
);
/** Its server code as core's runner takes it: one action, and a runner of its own. */
const release = {
  modules: {
    [appModuleName(serverEntryPath)]:
      'export default { "jobs.echo": async (channel, args) => ({ n: args.n + 1 }) };',
  },
  sdk: {
    [kitModuleName(serverRunner)]:
      "export const runFunction = async (registered, path, args, channel) => await registered[path](channel, args);",
  },
  packages: [],
  readPackages: async () =>
    await Promise.reject(new Error("The stand-in imports no packages")),
};

/** An action has no store: any use of it is a fault. */
const noStore = new Proxy(
  {},
  {
    get: () => {
      throw new Error("An action has no store.");
    },
  }
);

/** What the code passed, as the bridge read it. */
const inputOf = (read: CodeInput): unknown =>
  "input" in read ? read.input : undefined;

/** A number the code passed, as `{ value }`. */
const valueOf = (read: CodeInput): number => {
  const input = inputOf(read);
  const value: unknown =
    typeof input === "object" && input !== null
      ? Reflect.get(input, "value")
      : undefined;
  return typeof value === "number" ? value : Number.NaN;
};

/** The capabilities the code is given, run here as core runs its capabilities. */
const capabilities = (env: StandInEnv, runId: string) => ({
  appsDouble: async (read: CodeInput): Promise<number> => {
    calls += 1;
    await scheduler.wait(1);
    return valueOf(read) * 2;
  },
  /** An App call as `appsCall` takes it, answered with its request. */
  appsEcho: async (read: CodeInput): Promise<unknown> =>
    await Promise.resolve(inputOf(read)),
  /**
   * Calls the App's action, as `appsCall` does (callAppFunction), in a
   * child of the calling run's session.
   */
  appsCallsFunction: async (): Promise<unknown> => {
    const parentSession = runSessionOf(runId);
    return await hostFunctionCall(
      {
        manifest,
        run: releaseRunner(
          { ...env, ASSETS: callRuntimeStandIn },
          release,
          "app-jobs",
          "live"
        ),
      },
      {
        principal: "person-stand-in",
        origin: "code_mode",
        actor: { type: "person", userId: "person-stand-in" },
        // A test of the host, on a store only it reaches.
        sensitiveReads: null,
        consumer: { resourceId: "app-jobs", resourceVersion: 1 },
        // SAFETY: an action never reaches its store; any use throws.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        store: noStore as OpenStore,
        requestId: crypto.randomUUID(),
        deadline: Date.now() + 20_000,
        runId: null,
        authorize: async () =>
          await Promise.resolve({ appMember: true, appBuilder: false }),
      },
      { path: "jobs.echo", kind: "action" },
      { n: 1 },
      parentSession === undefined ? {} : { parentSession }
    );
  },
});

const cases: Record<
  string,
  {
    code: string;
    timeoutMs?: number;
    cancelAfterMs?: number;
    /** Whether the deployment binds no sandbox, as one off Cloudflare may. */
    misconfigured?: boolean;
  }
> = {
  complete: {
    code: "export default async (self, env) => { console.log('working'); return (await env.appsDouble({ value: 2 })) + (await env.appsDouble({ value: 3 })); };",
  },
  noSuchApi: { code: "export default async (self, env) => env.mailSend();" },
  objectMethod: {
    code: "export default async (self, env) => env.hasOwnProperty('appsDouble');",
  },
  misconfigured: {
    code: "export default async () => 1;",
    misconfigured: true,
  },
  busy: { code: "export default async () => { for (;;) {} };" },
  throws: { code: "export default async () => { throw new Error('nope'); };" },
  syntax: { code: "export default async () => {" },
  cancelled: {
    code: "export default async () => { await scheduler.wait(60_000); };",
    cancelAfterMs: 300,
  },
  // An App call, its request one object, as `appsCall` takes it.
  appCall: {
    code: "export default async (self, env) => await env.appsEcho({ app: 'app', request: { reference: { kind: 'query' }, args: { n: 1 } } });",
  },
  callsFunction: {
    code: "export default async (self, env) => await env.appsCallsFunction();",
  },
  waitsPastItsTime: {
    code: "export default async () => { await scheduler.wait(60_000); };",
    timeoutMs: 1000,
  },
};

export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname !== "/run") {
      return new Response("core answers");
    }
    const chosen = cases[searchParams.get("case") ?? ""];
    if (chosen === undefined) {
      return new Response("no such case", { status: 404 });
    }
    calls = 0;
    const started = Date.now();
    const cancel = new AbortController();
    if (chosen.cancelAfterMs !== undefined) {
      setTimeout(() => {
        cancel.abort();
      }, chosen.cancelAfterMs);
    }
    const runId = crypto.randomUUID();
    const run = await runCode(
      env.LOADER,
      chosen.code,
      capabilities(env, runId),
      {
        sessionKey: runId,
        sandbox: () =>
          chosen.misconfigured === true
            ? sessionHost({
                RUNTIME_PROFILE: env.RUNTIME_PROFILE,
                SANDBOX_HOST: undefined,
                SANDBOX_IN_PROCESS: undefined,
              })
            : env.SANDBOX_HOST,
        owner: "person:stand-in",
        signal: cancel.signal,
        ...(chosen.timeoutMs === undefined
          ? {}
          : { timeoutMs: chosen.timeoutMs }),
      }
    );
    return Response.json({
      status: run.status,
      text: describeRun(run).slice(0, 400),
      ms: Date.now() - started,
      logged: run.logs,
      calls,
      runtime: codeRuntime(env),
    });
  },
} satisfies ExportedHandler<StandInEnv>;

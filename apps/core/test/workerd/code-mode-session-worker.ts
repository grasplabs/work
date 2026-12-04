import {
  appModuleName,
  kitModuleName,
  serverEntryPath,
} from "@grasp-os/compiler";
import { defineApp, defineSchema, defineTable, v } from "@grasp-os/runtime/app";
import { inspectApp, registerApp } from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";
import { quietLoader } from "@grasp-os/shared/quiet-loader";

import { requestText } from "../../src/app-requests.ts";
import { codeRuntime, describeRun, runCode } from "../../src/code-mode.ts";
import { codeRunnerAssets } from "../../src/code-runner/asset.ts";
import type { OpenStore } from "../../src/data-stores.ts";
import { hostFunctionCall } from "../../src/function-host.ts";
import { releaseRunner } from "../../src/release-runner.ts";
import { runSessionOf } from "../../src/run-sessions.ts";
import { sessionHost } from "../../src/sandboxed.ts";

// Code Mode on the on-prem sandbox (scripts/workerd-sandbox-code-mode.test.ts):
// the same `runCode` core runs, with `SANDBOX_HOST` bound to the sandbox
// supervisor as on-prem binds it, so each run is a sandbox session and its
// APIs reach this Worker through it. The runner is the one core's build
// makes, given as the static assets give it.

/** Calls the API took, across every case. */
let calls = 0;

interface StandInEnv {
  LOADER: WorkerLoader;
  RUNTIME_PROFILE: string;
  SANDBOX_HOST: Fetcher;
  /** The runner core's build makes (build-code-runner.ts). */
  RUNNER: string;
  /** The interpreter it runs. */
  QUICKJS: ArrayBuffer;
}

/** Core's static assets as far as Code Mode reads them: the runner. */
const assetsServing = (env: StandInEnv): Fetcher => ({
  fetch: async (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    await Promise.resolve();
    if (pathname === `/${codeRunnerAssets.runner}`) {
      return new Response(env.RUNNER, {
        headers: { "content-type": "text/javascript" },
      });
    }
    if (pathname === `/${codeRunnerAssets.wasm}`) {
      return new Response(env.QUICKJS, {
        headers: { "content-type": "application/wasm" },
      });
    }
    return new Response("Not found", { status: 404 });
  },
  connect: () => {
    throw new Error("Assets take no connections.");
  },
});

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
const release = {
  modules: {
    [appModuleName(serverEntryPath)]:
      'export default { "jobs.echo": async (channel, args) => ({ n: args.n + 1 }) };',
  },
  sdk: {
    [kitModuleName("@grasp-os/runtime/host")]:
      // Its mutation runtime changes nothing: the function isn't a mutation.
      "export const installMutationRuntime = () => () => {};\nexport const runFunction = async (registered, path, args, channel) => await registered[path](channel, args);",
  },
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

/** An API the code is given, served here as core serves its APIs (`RunApi`). */
class Caps {
  readonly #env: StandInEnv;
  readonly #runId: string;

  constructor(env: StandInEnv, runId: string) {
    this.#env = env;
    this.#runId = runId;
  }

  // oxlint-disable-next-line class-methods-use-this -- an API method, called through the run's bridge
  async double(value: number): Promise<number> {
    calls += 1;
    await scheduler.wait(1);
    return value * 2;
  }

  /** As `AppsApi.call` takes an App call: its request, as JSON text. */
  // oxlint-disable-next-line class-methods-use-this -- an API method, called through the run's bridge
  async call(_app: unknown, request: unknown): Promise<unknown> {
    const parsed: unknown = JSON.parse(requestText(request));
    return await Promise.resolve(parsed);
  }

  /**
   * Calls the App's action, as `AppsApi.call` does (callAppFunction), in
   * a child of the calling run's session.
   */
  async callsFunction(): Promise<unknown> {
    const parentSession = runSessionOf(this.#runId);
    const result = await hostFunctionCall(
      { manifest, run: releaseRunner(this.#env, release, "app-jobs") },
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
    return result;
  }
}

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
    code: "export default async (self, env) => { console.log('working'); return (await env.apps.double(2)) + (await env.apps.double(3)); };",
  },
  noSuchApi: { code: "export default async (self, env) => env.mail.send();" },
  objectMethod: {
    code: "export default async (self, env) => env.apps.hasOwnProperty('double');",
  },
  misconfigured: {
    code: "export default async () => 1;",
    misconfigured: true,
  },
  busy: { code: "export default async () => { for (;;) {} };" },
  // A string search QuickJS runs without polling its interrupt: the
  // supervisor's CPU limit ends it.
  pathological: {
    code: "export default async () => { const text = 'a'.repeat(400_000); return text.indexOf('a'.repeat(200_000) + 'b'); };",
  },
  throws: { code: "export default async () => { throw new Error('nope'); };" },
  syntax: { code: "export default async () => {" },
  cancelled: {
    code: "export default async () => { await new Promise((settle) => setTimeout(settle, 60_000)); };",
    cancelAfterMs: 300,
  },
  // An App call, its request JSON text, as AppsApi.call documents it.
  jsonRequest: {
    code: "export default async (self, env) => await env.apps.call('app', JSON.stringify({ reference: { kind: 'query' }, args: { n: 1 } }));",
  },
  tooLargeRequest: {
    code: "export default async (self, env) => await env.apps.call('app', 'x'.repeat(140_000));",
  },
  callsFunction: {
    code: "export default async (self, env) => await env.apps.callsFunction();",
  },
  waitsPastItsTime: {
    code: "export default async () => { await new Promise((settle) => setTimeout(settle, 60_000)); };",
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
    const streamed: string[] = [];
    const started = Date.now();
    const cancel = new AbortController();
    if (chosen.cancelAfterMs !== undefined) {
      setTimeout(() => {
        cancel.abort();
      }, chosen.cancelAfterMs);
    }
    const runId = crypto.randomUUID();
    const run = await runCode(
      { loader: quietLoader(env.LOADER), assets: assetsServing(env) },
      chosen.code,
      { apps: new Caps(env, runId) },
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
        onOutput: (line) => {
          streamed.push(line);
        },
      }
    );
    return Response.json({
      status: run.status,
      text: describeRun(run).slice(0, 400),
      ms: Date.now() - started,
      streamed,
      calls,
      runtime: codeRuntime(env),
    });
  },
} satisfies ExportedHandler<StandInEnv>;

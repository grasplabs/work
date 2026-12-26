import { runInSession } from "../../src/sandbox-session.ts";

// App releases on plain workerd (scripts/workerd-sandbox-releases.test.ts):
// a call of an App's function as core's release runner makes one on-prem
// (apps/functions/release-runner.ts), with `SANDBOX_HOST` bound to the sandbox
// supervisor as on-prem binds it, each call naming its owner and its release's
// key. The App here says how many calls its isolate served and whether a global
// an earlier call set is there, so a test can tell a process that kept the
// release loaded from a fresh one.

interface StandInEnv {
  SANDBOX_HOST: Fetcher;
}

/** An App's server code: its module state, the calls its isolate served. */
const releaseModule = `
import { WorkerEntrypoint } from "cloudflare:workers";
let served = 0;
export default class Release extends WorkerEntrypoint {
  serve() {
    served += 1;
    return { served, poisoned: globalThis.poisoned === true };
  }
  poison() {
    served += 1;
    globalThis.poisoned = true;
    return { served, poisoned: true };
  }
  spin() {
    for (;;) {}
  }
  async slow() {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return { served, poisoned: false };
  }
  fail() {
    served += 1;
    throw new Error("The App's own failure.");
  }
}
`;

/** How a call went: its answer, or why it didn't answer. */
const outcomeOf = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    return { status: "ok", value: await call() };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
};

export default {
  async fetch(request: Request, env: StandInEnv): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname !== "/release") {
      return new Response("serving");
    }
    const release = searchParams.get("key") ?? undefined;
    return Response.json(
      await outcomeOf(
        async () =>
          await runInSession(env.SANDBOX_HOST, {
            mainModule: "release.js",
            modules: { "release.js": releaseModule },
            entrypoint: "default",
            method: searchParams.get("method") ?? "serve",
            args: [],
            asyncContext: true,
            cpuMs: Number(searchParams.get("cpuMs") ?? 2000),
            wallMs: Number(searchParams.get("wallMs") ?? 10_000),
            owner: searchParams.get("owner") ?? "app-releases-test",
            ...(release === undefined ? {} : { release }),
          })
      )
    );
  },
};

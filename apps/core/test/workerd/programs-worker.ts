import type { PlatformCode } from "@grasp-os/compiler";

import {
  PlatformBoundError,
  runPlatformCode,
} from "../../src/platform-sandbox.ts";
import { runInSession } from "../../src/sandbox-session.ts";

// Platform programs on plain workerd (scripts/workerd-sandbox-programs.test.ts):
// the same `runPlatformCode` core runs its compiler, type checker and
// Ultracite with, with `SANDBOX_HOST` bound to the sandbox supervisor as
// on-prem binds it, each call naming the program's key as core does. The
// program here says how many calls its isolate served and whether a global
// an earlier call set is there, so a test can tell a process that kept it
// loaded from a fresh one; App code, a call of no program, beside it.

interface StandInEnv {
  SANDBOX_HOST: Fetcher;
}

const encoder = new TextEncoder();

/** A program, `name`: its module state, the calls its isolate served. */
const programSource = (name: string): string => `
import { WorkerEntrypoint } from "cloudflare:workers";
let served = 0;
export default class Program extends WorkerEntrypoint {
  serve() {
    served += 1;
    return { program: ${JSON.stringify(name)}, served, poisoned: globalThis.poisoned === true };
  }
  poison() {
    served += 1;
    globalThis.poisoned = true;
    return { program: ${JSON.stringify(name)}, served, poisoned: true };
  }
  spin() {
    for (;;) {}
  }
  async slow() {
    served += 1;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return { program: ${JSON.stringify(name)}, served, poisoned: globalThis.poisoned === true };
  }
}
`;

/** Program `name`'s code, as core hands a platform program over. */
const codeOf = (name: string): PlatformCode => ({
  name: `test-program:${name}`,
  mainModule: "program.js",
  modules: {
    "program.js": { type: "js", bytes: encoder.encode(programSource(name)) },
  },
  nodejsCompat: false,
  cpuMs: 2000,
});

/** App code: says whether a program's global reached its isolate. */
const appModule = `
import { WorkerEntrypoint } from "cloudflare:workers";
export default class App extends WorkerEntrypoint {
  look() {
    return { poisoned: globalThis.poisoned === true };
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
      verdict: error instanceof PlatformBoundError ? error.verdict : undefined,
      message: error instanceof Error ? error.message : String(error),
    };
  }
};

export default {
  async fetch(request: Request, env: StandInEnv): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const name = searchParams.get("name") ?? "a";
    const program = searchParams.get("key") ?? undefined;
    if (pathname === "/program") {
      return Response.json(
        await outcomeOf(
          async () =>
            await runPlatformCode(env.SANDBOX_HOST, codeOf(name), {
              method: searchParams.get("method") ?? "serve",
              args: [],
              wallMs: Number(searchParams.get("wallMs") ?? 10_000),
              owner: "platform:builder",
              subOwner: searchParams.get("whose") ?? "programs-test",
              memoryMib: 512,
              ...(program === undefined ? {} : { program }),
            })
        )
      );
    }
    if (pathname === "/app") {
      // App code, its own owner's; with `key`, naming a program as if it
      // were one, which no session but a platform owner's may.
      return Response.json(
        await outcomeOf(
          async () =>
            await runInSession(env.SANDBOX_HOST, {
              mainModule: "app.js",
              modules: { "app.js": appModule },
              entrypoint: "default",
              method: "look",
              args: [],
              cpuMs: 2000,
              wallMs: 10_000,
              owner: "app-programs-test",
              ...(program === undefined
                ? {}
                : {
                    program,
                    platformModules: {
                      "app-data.js": {
                        type: "js",
                        bytes: encoder.encode("export {};"),
                      },
                    },
                  }),
            })
        )
      );
    }
    return new Response("serving");
  },
};

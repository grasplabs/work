import type { SavedBuild } from "@grasp-os/shared/apps";
import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { appIdSchema } from "@grasp-os/shared/ids";
import { wholeEntry } from "@grasp-os/shared/packages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { createApp } from "../../src/apps.ts";
import { appPreview } from "../../src/durable-objects.ts";
import { runBuilder } from "../../src/packages/build.ts";
import { buildPages, bundledPages, framedPages } from "../../src/pages.ts";
import { platformRunner } from "../../src/platform-sandbox.ts";
import { sandboxCpuHeader } from "../../src/sandbox-headers.ts";
import { setObjectEnv } from "../agent-chat.ts";
import { savedVerdict } from "../draft-verdicts.ts";
import { person } from "../sealed-apps.ts";
import {
  ANSWER_MS,
  DEADLINE_MS,
  answerTime,
  endlessCheck,
  explodingTypes,
  noLoader,
  onPrem,
  page,
  probing,
} from "./builds-harness.ts";

// The App compiler on-prem: it runs on the sandbox host this project
// starts (src/platform-sandbox.ts), never in core's own process, whose
// Loader here throws if a build reaches for it. A type built to explode
// stops the check at its memory ceiling, as on Cloudflare; a check that
// never ends (`endlessCheck`) the supervisor ends at its deadline, and core
// answers meanwhile. Gone with App workflows: a save
// compiling its pages and its workflows at once, in the App's part of
// the builders' share; a build waiting for its part is "builds once a
// place held a moment … comes free" in builds-asks.test.ts.

describe("a build task's CPU on-prem", () => {
  it("gives the compiler, the type checker and the package builder each one build task's CPU, spec 18.1's 60 s, on the sandbox host", async () => {
    const host = env.SANDBOX_HOST;
    if (host === undefined) {
      throw new Error("The on-prem project binds SANDBOX_HOST.");
    }
    // What core asks of the sandbox host for each call it starts.
    const asked: string[] = [];
    const recording: Fetcher = {
      ...host,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const cpu = new Request(input, init).headers.get(sandboxCpuHeader);
        if (cpu !== null) {
          asked.push(cpu);
        }
        return await host.fetch(input, init);
      },
      connect: host.connect.bind(host),
    };
    const watched = { ...onPrem, SANDBOX_HOST: recording };
    const built = await buildPages(
      watched,
      page(`// fresh ${crypto.randomUUID()}`),
      "app-test"
    );
    const compiled = asked.length;
    // A lock with nothing to build: the builder answers why, after the
    // call this asks the sandbox host to start.
    const answer = await runBuilder(
      watched,
      "app:cpu-test",
      {
        lockfileVersion: 2,
        registry: npmRegistryOrigin,
        requested: {},
        direct: {},
        entries: ["missing"],
        packages: {},
      },
      [],
      "worker",
      { missing: [wholeEntry] }
    );
    expect({
      built: built.ok,
      answered: typeof answer === "object" && answer !== null,
      compiler: asked.slice(0, compiled),
      builder: asked.slice(compiled),
    }).toStrictEqual({
      built: true,
      answered: true,
      // The compiler's call, then the type checker's.
      compiler: [
        String(platformLimits.compilerTaskCpuMs),
        String(platformLimits.compilerTaskCpuMs),
      ],
      builder: [String(platformLimits.compilerTaskCpuMs)],
    });
  });
});

describe("the App compiler on-prem", () => {
  it("builds an App's pages on the sandbox host, not in core", async () => {
    const built = await buildPages(onPrem, page(""), "app-test");

    expect({
      ok: built.ok,
      entry: built.ok && built.entry,
    }).toStrictEqual({ ok: true, entry: "app~src~routeTree.gen.js" });
  });

  it("bundles a published App's pages on the sandbox host, not in core", async () => {
    const built = await buildPages(onPrem, page(""), "app-test");
    if (!built.ok) {
      throw new Error("The page builds");
    }
    const framed = await framedPages(onPrem, built, "production");
    const { code } = await bundledPages(onPrem, "app-test", 1, framed);

    expect({
      modules: Object.keys(code.modules),
      desk: code.modules[code.entry]?.includes('"desk"'),
    }).toStrictEqual({ modules: [code.entry], desk: true });
  });

  it("says what fails to type-check, as it does on Cloudflare", async () => {
    const built = await buildPages(
      onPrem,
      page('export const count: number = "seven";'),
      "app-test"
    );

    expect(built.ok ? [] : built.diagnostics.map(({ rule }) => rule)).toContain(
      "TS2322"
    );
  });

  it("says a page whose types explode is past the App's limit, as it does on Cloudflare", async () => {
    const built = await buildPages(onPrem, page(explodingTypes), "app-test");

    expect(
      built.ok
        ? []
        : built.diagnostics.map(({ rule, message }) => [rule, message])
    ).toStrictEqual([
      [
        "limits",
        expect.stringContaining("needs more memory than one check may use"),
      ],
    ]);
  });

  it("stops a page whose type check never ends at its deadline, and core answers meanwhile", async () => {
    const started = Date.now();
    const building = buildPages(
      { ...endlessCheck, SANDBOX_DEADLINE_MS: String(DEADLINE_MS) },
      page(`// never checked ${crypto.randomUUID()}`),
      "app-test"
    );
    // Asked while the checker spins on the sandbox host.
    await scheduler.wait(DEADLINE_MS / 2);
    const meanwhile = await answerTime();
    const built = await building;
    const took = Date.now() - started;

    expect(meanwhile).toBeLessThan(ANSWER_MS);
    expect(
      built.ok ? [] : built.diagnostics.map(({ message }) => message)
    ).toStrictEqual([
      expect.stringContaining("The compiler was stopped before it finished"),
    ]);
    // At its deadline, not at the 30 s a build may take otherwise.
    expect(took).toBeLessThan(DEADLINE_MS + 5000);
  });

  it("keeps no build of a page the compiler was stopped on at a limit, so the next view tries again", async () => {
    // Every whole build kept. The compiler's transforms are kept besides
    // (build-cache.ts): it ends, and the type checker is what the types
    // stop.
    let kept = 0;
    const counting = {
      ...endlessCheck,
      // Stopped at the deadline here rather than the 30 s a build may
      // take otherwise: a limit all the same.
      SANDBOX_DEADLINE_MS: String(DEADLINE_MS),
      FILES: {
        get: env.FILES.get.bind(env.FILES),
        put: async (...args: Parameters<R2Bucket["put"]>) => {
          // A whole build says whether it is `ok`; a transform doesn't.
          if (typeof args[1] === "string" && args[1].startsWith('{"ok":')) {
            kept += 1;
          }
          return await env.FILES.put(...args);
        },
      },
    };
    const files = page(`// viewed ${crypto.randomUUID()}`);
    // Three views at once, then one more once they're done.
    const views = await Promise.all(
      [1, 2, 3].map(async () => await buildPages(counting, files, "app-test"))
    );
    const later = await buildPages(counting, files, "app-test");

    expect(
      [...views, later].map((built) =>
        built.ok ? "built" : built.diagnostics[0]?.message.slice(0, 44)
      )
    ).toStrictEqual(
      Array.from(
        { length: 4 },
        () => "The compiler was stopped before it finished:"
      )
    );
    expect(kept).toBe(0);
  }, 120_000);

  it("reads the compiler's code from core's assets once, however many builds it runs", async () => {
    let read = 0;
    const counting = {
      ...onPrem,
      ASSETS: {
        fetch: async (...args: Parameters<Fetcher["fetch"]>) => {
          if (new Request(...args).url.endsWith("/compiler.js")) {
            read += 1;
          }
          return await env.ASSETS.fetch(...args);
        },
        connect: env.ASSETS.connect.bind(env.ASSETS),
      },
    };
    const first = await buildPages(counting, page("// first read"), "app-test");
    const second = await buildPages(
      counting,
      page("// second read"),
      "app-test"
    );

    expect({ first: first.ok, second: second.ok, read }).toStrictEqual({
      first: true,
      second: true,
      read: 1,
    });
  });

  it("builds the same page again once the sandbox stopped it at its deadline, as that stop isn't cached", async () => {
    const files = page(`// again ${crypto.randomUUID()}`);
    const stopped = { ...endlessCheck, SANDBOX_DEADLINE_MS: "1500" };
    const first = await buildPages(stopped, files, "app-test");
    const started = Date.now();
    const second = await buildPages(stopped, files, "app-test");

    expect({ first: first.ok, second: second.ok }).toStrictEqual({
      first: false,
      second: false,
    });
    // Built again, to its deadline: not a failure read from the cache.
    expect(Date.now() - started).toBeGreaterThan(1000);
  });
});

describe("Ultracite's lint on-prem", () => {
  it("fails a draft's lint as one that couldn't run, at its first deadline, never splitting it nor blaming a file", async () => {
    // A lint that never ends, as one the shared machine starved would: its
    // deadline is the load's, not the files' (`PlatformBoundError.own`),
    // so splitting the call would only wait out a deadline for each half.
    const spinning = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  lint() {
    for (;;) {}
  }
}
`;
    const { SANDBOX_HOST: host, ASSETS: assets } = env;
    if (host === undefined) {
      throw new Error("The on-prem project binds SANDBOX_HOST.");
    }
    const owner = await person("builder");
    const { id } = await createApp(env, owner, { name: "Lint" });
    const app = appIdSchema.parse(id);
    let sessions = 0;
    // The App's object as on-prem, the lint never ending on the sandbox
    // host: its gate lints its draft there (app-gate.ts).
    const restore = await setObjectEnv(appPreview(env, app), {
      LOADER: noLoader,
      SANDBOX_DEADLINE_MS: "1500",
      SANDBOX_HOST: {
        fetch: async (...args: Parameters<Fetcher["fetch"]>) => {
          if (new Request(...args).url === "http://sandbox/session") {
            sessions += 1;
          }
          return await host.fetch(...args);
        },
        connect: host.connect.bind(host),
      },
      ASSETS: {
        fetch: async (...args: Parameters<Fetcher["fetch"]>) =>
          new Request(...args).url.endsWith("/ultracite.js")
            ? new Response(spinning, {
                headers: { "content-type": "text/javascript" },
              })
            : await assets.fetch(...args),
        connect: assets.connect.bind(assets),
      },
    });
    let linted: SavedBuild;
    try {
      // Saved by its builder: code that is neither pages nor server code,
      // so the lint is the gate's one build, and its one on the host.
      ({
        builds: { lint: linted },
      } = await savedVerdict(
        app,
        owner,
        Object.fromEntries(
          Array.from({ length: 4 }, (_, at) => [
            `lib/same-${at}.ts`,
            `export const same${at} = (a: number, b: number) => a == b;\n// ${crypto.randomUUID()}\n`,
          ])
        )
      ));
    } finally {
      await restore();
    }

    expect({
      status: linted.status,
      diagnostics: linted.diagnostics,
      sessions,
    }).toStrictEqual({ status: "error", diagnostics: [], sessions: 1 });
  }, 60_000);
});

describe("the platform's programs on the sandbox host", () => {
  it.each([
    ["App compiler", "compiler", "/compiler.js"],
    ["type checker", "type-checker", "/checker.js"],
    ["Ultracite's lint", "ultracite", "/ultracite.js"],
    ["package builder", "package-builder", "/package-builder.js"],
  ] as const)(
    "run the %s with no bindings and no network",
    async (_case, program, path) => {
      const report = await platformRunner(probing(path), "app-test").run(
        program,
        "report",
        []
      );
      expect(report).toStrictEqual({
        env: [],
        imported: [],
        fetch: "refused",
        connect: "refused",
      });
    },
    60_000
  );
});

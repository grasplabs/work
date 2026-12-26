import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { buildPages } from "../../src/apps/versions/builds.ts";
import {
  sandboxCallIdHeader,
  sandboxProgramHeader,
} from "../../src/sandbox-headers.ts";
import { sandboxStopping } from "../sandbox-stopping.ts";
import { onPrem, page } from "./builds-harness.ts";

// The App compiler and the type checker on the sandbox host this project
// starts, kept loaded between calls (scripts/workerd-sandbox.ts, program
// processes): one process per program and release, every App's calls in
// turn, as hosted shares a warm isolate of the type checker. Nothing of one
// App's build may reach another's, or the same App's next: each build
// here answers what it answers built alone. Nothing is cached, so every
// build runs on the host.

/**
 * Core's env as on-prem, whose files never hold a build it looks for, so
 * every build runs: its bucket as it is, but for reads that find nothing.
 */
const uncached = {
  ...onPrem,
  FILES: new Proxy(onPrem.FILES, {
    get: (bucket, name) => {
      if (name === "get") {
        return async () => await Promise.resolve(null);
      }
      const value: unknown = Reflect.get(bucket, name);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, bucket, args)
        : value;
    },
  }),
};

/** A page that builds, and one whose types are wrong, each its own App's. */
const builds = page(`// ${crypto.randomUUID()}\nconst total: number = 2;`);
const refused = page(`// ${crypto.randomUUID()}\nconst total: number = "two";`);

/** What a build found: whether it built, and each diagnostic's message. */
const found = (build: Awaited<ReturnType<typeof buildPages>>) => ({
  ok: build.ok,
  diagnostics: build.ok ? [] : build.diagnostics.map(({ message }) => message),
});

/** How many type checks core logged as run on a checker that served one before. */
const warmChecks = (calls: unknown[][]): number =>
  calls.filter(([fields]) => {
    const line = typeof fields === "object" && fields !== null ? fields : {};
    return (
      Reflect.get(line, "event") === "build.type_check" &&
      Reflect.get(line, "checker") === "warm"
    );
  }).length;

describe("the platform's programs kept loaded between Apps on-prem", () => {
  it("builds App X, then App Y, then X again, each as it builds alone, on the checker each kept", async () => {
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    const x = found(await buildPages(uncached, builds, "app-x"));
    const y = found(await buildPages(uncached, refused, "app-y"));
    const xAgain = found(await buildPages(uncached, builds, "app-x"));
    const yAgain = found(await buildPages(uncached, refused, "app-y"));

    expect({ x, xAgain, yAgain }).toStrictEqual({
      x: { ok: true, diagnostics: [] },
      xAgain: x,
      yAgain: y,
    });
    expect(y.ok).toBeFalsy();
    expect(y.diagnostics.join("\n")).toContain("not assignable");
    // Kept between them: the checker's process served the later checks
    // with an earlier one's isolate.
    expect(warmChecks(logged.mock.calls)).toBeGreaterThan(0);
  }, 120_000);

  it("tries a call stopped on a kept process again on a fresh one, as hosted tries a stop in a warm isolate again", async () => {
    // The sandbox host stops every call on a process kept for a program,
    // as one an earlier call left too large would; a fresh one is the
    // supervisor's own.
    const stopping = sandboxStopping({ verdict: "memory" });
    const real = onPrem.SANDBOX_HOST;
    if (real === undefined) {
      throw new Error("The on-prem project binds SANDBOX_HOST.");
    }
    const stopped = new Set<string>();
    const host: Fetcher = {
      ...real,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const id = request.headers.get(sandboxCallIdHeader);
        const { pathname } = new URL(request.url);
        const known = [...stopped].some((each) => pathname.endsWith(each));
        if (request.headers.has(sandboxProgramHeader) && id !== null) {
          stopped.add(id);
          return await stopping.host.fetch(request);
        }
        return known
          ? await stopping.host.fetch(request)
          : await real.fetch(request);
      },
      connect: real.connect.bind(real),
    };

    const built = await buildPages(
      { ...uncached, SANDBOX_HOST: host },
      page(`// ${crypto.randomUUID()}\nconst total: number = 3;`),
      "app-z"
    );

    expect({ ok: built.ok, stopped: stopping.sessions() > 0 }).toStrictEqual({
      ok: true,
      stopped: true,
    });
  }, 120_000);
});

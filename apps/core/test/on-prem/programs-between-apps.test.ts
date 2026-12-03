import { describe, expect, it } from "vite-plus/test";

import { buildPages } from "../../src/pages.ts";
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

describe("the platform's programs kept loaded between Apps on-prem", () => {
  it("builds App X, then App Y, then X again, each as it builds alone", async () => {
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
  }, 120_000);
});

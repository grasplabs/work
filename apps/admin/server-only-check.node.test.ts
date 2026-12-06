import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import {
  isBrowserDenied,
  serverOnlyMarker,
  unmarkedServerModules,
} from "./server-only-check.ts";

// The admin's build check that every module the browser never runs is
// marked server-only, or refused in the browser outright (the root
// config's "scripts" project, in Node). How it can go wrong: a module the
// import protection refuses still asked for a marker drizzle-kit can't
// load; or a checkout whose own path holds `/src/db/` taken as the
// database's modules, so every module in it passes unmarked.

/** A checkout whose own path holds `src/db`, as one's parent may. */
const parent = mkdtempSync(path.join(tmpdir(), "server-only-check-"));
const root = path.join(parent, "src", "db", "work", "apps", "admin");
const src = path.join(root, "src");

/** Writes `file` under the fixture's `src`, marked server-only or not. */
const moduleAt = (file: string, marked: boolean): string => {
  const at = path.join(src, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(
    at,
    `${marked ? `import "${serverOnlyMarker}";\n` : ""}export const value = 1;\n`
  );
  return at;
};

describe("the server-only check", () => {
  afterAll(() => {
    rmSync(parent, { recursive: true, force: true });
  });

  it("takes a module as refused in the browser by its path under the admin's root alone, never by where the checkout is", () => {
    expect(
      Object.fromEntries(
        [
          "src/db/schema.ts",
          "src/rollout/plan.server.ts",
          "test/runs.ts",
          "src/alerts/alert.ts",
        ].map((file) => [file, isBrowserDenied(root, path.join(root, file))])
      )
    ).toStrictEqual({
      "src/db/schema.ts": true,
      "src/rollout/plan.server.ts": true,
      "test/runs.ts": true,
      // Its checkout's path holds `/src/db/`: still the app's module.
      "src/alerts/alert.ts": false,
    });
  });

  it("names the unmarked modules the browser left out, never a refused or marked one, nor one the browser kept", () => {
    moduleAt("db/schema.ts", false);
    moduleAt("alerts/alert.ts", false);
    moduleAt("alerts/channels.ts", true);
    const page = moduleAt("admin/page.tsx", false);

    expect(unmarkedServerModules(src, new Set([page]))).toStrictEqual([
      path.join("alerts", "alert.ts"),
    ]);
  });
});

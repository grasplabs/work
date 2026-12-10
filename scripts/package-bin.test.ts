/**
 * A package's own command (package-bin.ts), from the packages this
 * repository installs: one `bin` names its commands, another is the one
 * script named after the package.
 */
import { realpathSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { packageBin } from "./package-bin.ts";

/** `script` in the folder `name` is installed in, as Node resolves it. */
const installed = (name: string, script: string): string =>
  path.join(
    realpathSync(path.join(import.meta.dirname, "../node_modules", name)),
    script
  );

describe("a package's command", () => {
  it("is the script its bin names it by, its own name by default", () => {
    expect(packageBin(import.meta.url, "wrangler")).toBe(
      installed("wrangler", "bin/wrangler.js")
    );
    expect(packageBin(import.meta.url, "wrangler", "wrangler2")).toBe(
      installed("wrangler", "bin/wrangler.js")
    );
  });

  it("is the package's one script, under the package's name", () => {
    expect(packageBin(import.meta.url, "yaml")).toBe(
      installed("yaml", "bin.mjs")
    );
  });

  it("is refused for a command the package doesn't declare", () => {
    expect(() => packageBin(import.meta.url, "wrangler", "toString")).toThrow(
      "wrangler has no command toString"
    );
    expect(() => packageBin(import.meta.url, "yaml", "other")).toThrow(
      "yaml has no command other"
    );
  });
});

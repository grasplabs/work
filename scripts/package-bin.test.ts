/**
 * A package's own command (package-bin.ts), from the packages this
 * repository installs: one `bin` names its commands, another is the one
 * script named after the package.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { packageBin } from "./package-bin.ts";
import { cleanUp, tempDir } from "./workerd/workerd-test-server.ts";

/** `script` in the folder `name` is installed in, as Node resolves it. */
const installed = (name: string, script: string): string =>
  path.join(
    realpathSync(path.join(import.meta.dirname, "../node_modules", name)),
    script
  );

describe("a package's command", () => {
  afterEach(cleanUp);

  it("is the script its bin names it by, its own name by default", () => {
    expect(packageBin(import.meta.url, "wrangler")).toBe(
      installed("wrangler", "bin/wrangler.js")
    );
    expect(packageBin(import.meta.url, "wrangler", "wrangler2")).toBe(
      installed("wrangler", "bin/wrangler.js")
    );
  });

  it("is a scoped package's own by its name without the scope, by default", () => {
    // None this repository installs at its root both has one and lets its
    // package.json be read, so two are installed here.
    const dir = tempDir();
    const scoped = path.join(dir, "node_modules", "@acme");
    for (const [name, bin] of [
      ["tool", "cli.js"],
      ["kit", { kit: "bin/kit.js", other: "bin/other.js" }],
    ] as const) {
      mkdirSync(path.join(scoped, name), { recursive: true });
      writeFileSync(
        path.join(scoped, name, "package.json"),
        JSON.stringify({ name: `@acme/${name}`, bin })
      );
    }
    const from = path.join(dir, "index.js");
    expect(packageBin(from, "@acme/tool")).toBe(
      path.join(realpathSync(scoped), "tool", "cli.js")
    );
    expect(packageBin(from, "@acme/kit")).toBe(
      path.join(realpathSync(scoped), "kit", "bin", "kit.js")
    );
    expect(() => packageBin(from, "@acme/tool", "@acme/tool")).toThrow(
      "@acme/tool has no command @acme/tool"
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

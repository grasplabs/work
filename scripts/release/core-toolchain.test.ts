import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

// Core's release bundles itself (apps/core/build-steps/bundle.ts) as Wrangler
// bundles a Worker: with the esbuild, unenv and Cloudflare unenv preset
// Wrangler runs, pinned in the catalog beside it. A Wrangler bump that moves
// one of them and leaves the catalog behind would bundle core with another
// toolchain than every other Worker's, unnoticed until something differs in a
// client.

const core = createRequire(
  path.join(import.meta.dirname, "../../apps/core/package.json")
);

const manifest = z.object({
  version: z.string(),
  dependencies: z.record(z.string(), z.string()).default({}),
});

/** The package.json of `name` as `require` resolves it. */
const installed = (from: NodeJS.Require, name: string) =>
  manifest.parse(
    JSON.parse(readFileSync(from.resolve(`${name}/package.json`), "utf-8"))
  );

describe("core's bundling toolchain", () => {
  it("is the esbuild, unenv and unenv preset the installed Wrangler depends on", () => {
    const wrangler = installed(core, "wrangler");
    const toolchain = ["esbuild", "unenv", "@cloudflare/unenv-preset"];
    expect(
      Object.fromEntries(
        toolchain.map((name) => [name, installed(core, name).version])
      )
    ).toStrictEqual(
      Object.fromEntries(
        toolchain.map((name) => [name, wrangler.dependencies[name]])
      )
    );
  });
});

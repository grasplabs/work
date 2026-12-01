import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { parseJsonc } from "../../scripts/wrangler-config-rules.ts";

// A local stack's shortcuts in the onboarding store (src/onboarding/store.ts):
// whoever is signed in holds every interview link, no link has a rate limit,
// and an account takes over a link another opened. Each reads the runtime
// flag `DEV_SKIP_ROUTER_SECRET` behind the build-time `import.meta.env.DEV`
// (src/env.d.ts), so a release holds none of them and no variable set on a
// deployment can switch one on. The way that fails, tried here: core's
// wrangler.jsonc, as every release bundles core, leaving a read of the flag
// in the store's code. The store is bundled with core's own settings
// (define, minify, keep_names) by Wrangler itself (a dry run), once as a
// release and once as `vp run dev` bundles it, which keeps the reads, so a
// bundle that never held them can't pass for one that dropped them.

const here = import.meta.dirname;
const store = path.join(here, "src/onboarding/store.ts");
const wrangler = path.join(here, "node_modules/wrangler/bin/wrangler.js");
/**
 * How long the two bundles may take together: each is a cold Wrangler CLI
 * bundling the store and what it imports, several seconds on a busy CI
 * shard.
 */
const bundlingTimeout = 120_000;

/** Runs Wrangler with `args` to its end, failing with its output if it fails. */
const wranglerRun = async (args: string[]): Promise<void> => {
  const child = spawn(process.execPath, [wrangler, ...args], {
    cwd: here,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  });
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);
  if (child.exitCode !== 0) {
    throw new Error(`${stdout}${stderr}`);
  }
};

/** Core's wrangler.jsonc, as a release bundles it. */
const coreConfig = (): Record<string, unknown> => {
  const config = parseJsonc(
    readFileSync(path.join(here, "wrangler.jsonc"), "utf-8")
  );
  if (typeof config !== "object" || config === null) {
    throw new TypeError("core's wrangler.jsonc is not an object");
  }
  return Object.fromEntries(Object.entries(config));
};

/** The settings of core's config that shape the bundle's code. */
const bundling = [
  "compatibility_date",
  "compatibility_flags",
  "rules",
  "minify",
  "keep_names",
  "define",
  "upload_source_maps",
];

describe("the onboarding store's local-stack shortcuts, bundled as core ships", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "dev-shortcuts-bundle-"));

  /**
   * The compiler's `#version`, which its build writes into its dist/ and
   * this project (in Node, with nothing built) doesn't have: the store
   * imports the compiler, and its version is no part of what is tried here.
   */
  const versionModule = path.join(dir, "version.js");
  writeFileSync(versionModule, 'export const version = "dev-shortcuts";\n');

  /** The store bundled into `<dir>/<name>/out`, with `args` added. */
  const bundled = async (name: string, args: string[]): Promise<void> => {
    const fixture = path.join(dir, name);
    const config = coreConfig();
    writeFileSync(
      path.join(dir, `${name}.jsonc`),
      JSON.stringify({
        ...Object.fromEntries(bundling.map((key) => [key, config[key]])),
        name: "dev-shortcuts-bundle",
        main: store,
        alias: { "#version": versionModule },
      })
    );
    await wranglerRun([
      "deploy",
      "--dry-run",
      "--outdir",
      path.join(fixture, "out"),
      "--config",
      path.join(dir, `${name}.jsonc`),
      ...args,
    ]);
  };

  /**
   * How many reads of `DEV_SKIP_ROUTER_SECRET` the bundle `name` holds that
   * came from the store's own source, by the bundle's source map.
   */
  const storeReads = (name: string): number => {
    const out = path.join(dir, name, "out");
    const code = readFileSync(path.join(out, "store.js"), "utf-8");
    const map = new TraceMap(
      readFileSync(path.join(out, "store.js.map"), "utf-8")
    );
    const lines = code.split("\n");
    return lines
      .flatMap((line, index) =>
        [...line.matchAll(/DEV_SKIP_ROUTER_SECRET/gu)].map(
          (match) =>
            originalPositionFor(map, {
              line: index + 1,
              column: match.index,
            }).source
        )
      )
      .filter((source) => source?.endsWith("onboarding/store.ts") === true)
      .length;
  };

  beforeAll(async () => {
    const results = await Promise.allSettled([
      bundled("release", []),
      bundled("dev", ["--define", "import.meta.env.DEV:true"]),
    ]);
    const failed = results.find(({ status }) => status === "rejected");
    if (failed?.status === "rejected") {
      throw failed.reason;
    }
  }, bundlingTimeout);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("holds none in a release, and does in a local stack's build", () => {
    expect({
      release: storeReads("release"),
      local: storeReads("dev") > 0,
    }).toStrictEqual({ release: 0, local: true });
  });
});

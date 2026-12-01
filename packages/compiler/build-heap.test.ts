import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { atLimits } from "./app-at-limits.ts";
import {
  baseline,
  removeScratch,
  scratch,
  versionIn,
} from "./build-harness.ts";
import { compilerAssets } from "./src/kit.ts";

// Every built-in blueprint's pages, its preview and its server code, and
// those of core's tests' own (apps/core/test/fixtures/blueprints/), so
// there is one to build while the release ships none, and of `hello`
// grown to the App's limits (app-at-limits.ts), built one after
// another in one release's compiler, as a shared isolate builds them
// (build-heap.ts), under Node, whose V8 is workerd's, in a heap of
// `heapMb`; then each type-checked in the release's checker alone,
// as its own isolate checks them. The type chunks took what the compiler
// needs from 289–320 MB to 193–208 MB, and moving the check to its own
// isolate took it to 66–105 MB; the same six built-ins measured
// 36–48 MB in November 2026, so a build's heap is now mostly the compiler
// and the kit. The checker's memory is mostly tsrs's WebAssembly memory,
// which `--max-heap-size` doesn't cap: it is counted here beside the
// heap.

const harness = path.join(import.meta.dirname, "build-heap.ts");
/** Where core's built-ins are, and its tests' own. */
const folders = [
  "../../apps/core/blueprints",
  "../../apps/core/test/fixtures/blueprints",
].map((folder) => path.join(import.meta.dirname, folder));

/**
 * The heap the compiler's builds must fit in, in MB: a Cloudflare
 * isolate's, whatever it builds. `hello` has two routes, a form, a data
 * grid and a page header, so a build pulls in the kit modules a real App
 * imports. Measured in November 2026, built one after another as here:
 * `hello` 34–47 MB; the six built-ins shipped until then 36–48 MB.
 */
const heapMb = 128;

/**
 * What a check may take, heap and WebAssembly together, in MB: an
 * isolate's documented 128 MB. Cloudflare counts a WebAssembly memory at
 * its whole size, written or not, and replaces an isolate after every
 * call once heap and WebAssembly reach 192 MiB (measured on Cloudflare,
 * November 2026). Measured with tsrs.wasm's 8 MiB stack (tsrs-wasm/):
 * `hello`'s pages 65 MB, its server code 53 MB, an App at its limits
 * 87 MB, most of it tsrs's WebAssembly memory for the kit's types; with
 * its arena's chunks capped too (tsrs-wasm/patches/) and the kit's types
 * and the App's files as bytes (src/checker.ts), 61, 49 and 82 MB. With
 * tsrs's own module's 80 MiB stack they were 141, 129 and 163 MB.
 */
const checkMb = 128;

/**
 * What a check of 2,000 files (about 3 M characters) may take of the
 * checker's heap over its files, as core hands them (build-heap.ts
 * `largeApp`), in MiB, as V8's `--max-heap-size` takes it. No file's text
 * is a string there: the kit's types are a blob of UTF-8 and the App's
 * files UTF-8 (src/checker.ts). The cap is the files' heap (`loadedMb`,
 * in MB of 10^6 bytes, rounded up) taken as MiB, plus this: 25 MiB for
 * today's 18.6 MB. Measured in November 2026: the check passed at 23 MiB
 * and failed at 22, three runs each; the checker before, which held the
 * kit's types and the App's files as strings, failed at 32 MiB and passed
 * at 36; the App's files as strings alone take 6 MB (5.7 MiB).
 */
const heldMb = 6;

/**
 * What a seal's bundle of a blueprint's pages may take in the package
 * builder's isolate, heap and esbuild's WebAssembly together, in MB: an
 * isolate's documented 128 MB, as a check (`checkMb`). The heap is held
 * to `bundleHeapMb` (V8 ends the run past it), the builds the harness
 * reads included, and esbuild's memory to what is left. Measured in
 * December 2026, one after another in one builder: an App at its limits
 * (199 modules, a million characters) 16 MB of heap (it failed at 12)
 * and 52–56 MB of esbuild's memory; an App of 300 modules and 1.9 M
 * characters, past the limits, 24 MB and 84–94 MB.
 */
const bundleMb = 128;
const bundleHeapMb = 48;

let release = "";
let files = "";
let answers = "";

/** The JSON lines a run of the harness prints, each parsed as `schema`. */
const linesOf = <T>(output: string, schema: z.ZodType<T>): T[] =>
  output
    .trim()
    .split("\n")
    .map((line) => schema.parse(JSON.parse(line)));

/** A run of the harness, in a Node process of its own, its heap capped at `cap` MB. */
const harnessRun = (args: string[], cap = heapMb): string =>
  execFileSync(
    process.execPath,
    ["--expose-gc", `--max-heap-size=${cap}`, harness, ...args],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }
  );

/**
 * Every built-in core ships, and its tests' own: each folder with its
 * manifest, by name; then the App at its limits, which the harness adds.
 */
const builtIns = [
  ...folders
    .flatMap((folder) =>
      readdirSync(folder, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(path.join(folder, entry.name, "blueprint.json"))
        )
        .map(({ name }) => name)
    )
    .toSorted(),
  atLimits,
];

const every = <T>(each: (blueprint: string, target: string) => T): T[] =>
  builtIns.flatMap((blueprint) =>
    ["pages", "preview-pages", "app"].map((target) => each(blueprint, target))
  );

describe("a release's compiler and type checker", { timeout: 300_000 }, () => {
  beforeAll(() => {
    // The release of these sources, as a production build makes it.
    const { assets, versionModule } = baseline();
    const dir = scratch();
    release = path.join(
      assets,
      compilerAssets.directory(versionIn(versionModule))
    );
    files = path.join(dir, "blueprints.json");
    answers = path.join(dir, "answers.bin");
    execFileSync(process.execPath, [harness, "files", files, ...folders], {
      stdio: "pipe",
    });
  }, 300_000);

  afterAll(removeScratch);

  it(`checks 2,000 files in at most ${heldMb} MB of heap over them, no file's text held as a string`, () => {
    const loaded = z.object({ files: z.number(), loadedMb: z.number() }).parse(
      JSON.parse(
        execFileSync(process.execPath, ["--expose-gc", harness, "loaded"], {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim()
      )
    );
    // In a process whose heap is capped at what the files take and what
    // the check may: V8 ends it should the check take more.
    const held = z
      .object({ files: z.number(), read: z.number(), diagnostics: z.number() })
      .parse(
        JSON.parse(
          execFileSync(
            process.execPath,
            [
              "--expose-gc",
              `--max-heap-size=${Math.ceil(loaded.loadedMb) + heldMb}`,
              harness,
              "held",
              release,
            ],
            { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }
          ).trim()
        )
      );
    expect({
      files: held.files,
      diagnostics: held.diagnostics,
      // Beside the App's files and its tsconfig, the kit's React types.
      readKit: held.read > held.files + 1,
    }).toStrictEqual({ files: loaded.files, diagnostics: 0, readKit: true });
  });

  it(`builds every blueprint's pages, preview and server code in ${heapMb} MB, then checks each in ${checkMb} MB of heap and WebAssembly, and bundles its pages as a seal does in ${bundleHeapMb} MB of heap and ${bundleMb} MB of both`, () => {
    const built = linesOf(
      harnessRun(["build", release, files, answers]),
      z.object({ blueprint: z.string(), target: z.string(), ok: z.boolean() })
    );
    const checks = linesOf(
      harnessRun(["check", release, answers]),
      z.object({
        blueprint: z.string(),
        target: z.string(),
        ok: z.boolean(),
        totalMb: z.number(),
        checkMs: z.number(),
        files: z.number(),
      })
    );
    const bundles = linesOf(
      harnessRun(["bundle", release, answers], bundleHeapMb),
      z.object({
        blueprint: z.string(),
        ok: z.boolean(),
        bundled: z.number(),
        wasmMb: z.number(),
      })
    );
    for (const { blueprint, wasmMb } of bundles) {
      console.info(
        `${blueprint} pages: bundled with ${wasmMb} MB of esbuild's memory`
      );
    }
    // What each check took, for whoever reads the run: its time is this
    // machine's, so it is said, never held to a bound.
    for (const { blueprint, target, checkMs, files: read, totalMb } of checks) {
      console.info(
        `${blueprint} ${target}: checked in ${checkMs} ms, ${read} files read, ${totalMb} MB`
      );
    }
    const checked = checks.map(({ blueprint, target, ok, totalMb }) => ({
      blueprint,
      target,
      ok,
      within: totalMb <= checkMb,
    }));
    expect({
      built,
      checked,
      bundled: bundles.map(({ blueprint, ok, bundled, wasmMb }) => ({
        blueprint,
        ok,
        bundled,
        within: bundleHeapMb + wasmMb <= bundleMb,
      })),
    }).toStrictEqual({
      built: every((blueprint, target) => ({ blueprint, target, ok: true })),
      checked: every((blueprint, target) => ({
        blueprint,
        target,
        ok: true,
        within: true,
      })),
      bundled: builtIns.map((blueprint) => ({
        blueprint,
        ok: true,
        bundled: 1,
        within: true,
      })),
    });
  });
});

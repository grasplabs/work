/**
 * oxc.wasm (src/lib.rs), as the Build oxc WASM workflow published it: a
 * pre-release asset of this repo, by the release pin.json names
 * (glue.ts: oxc's commit and the hash of the glue), checked against the
 * SHA-256 it pins, downloaded and kept as pinned-wasm.ts says.
 *
 * `node packages/compiler/oxc-wasm/wasm.ts` downloads it if it is missing.
 * Working on the glue: set pin.json's `glue` to what `node glue.ts`
 * prints, build it with build.sh into `oxcWasmPath` and pin `--print`'s
 * hash to try it; then run the Build oxc WASM workflow on the branch
 * (`gh workflow run build-oxc-wasm.yml --ref <branch>`), which publishes
 * the release, and pin the SHA-256 it prints.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { z } from "zod";

import {
  NodeModule,
  pinnedWasmBytes,
  pinnedWasmPath,
  sha256,
} from "../pinned-wasm.ts";
import type { PinnedWasm } from "../pinned-wasm.ts";
import { assertGlue, oxcWasmRelease } from "./glue.ts";

const here = import.meta.dirname;

const pinSchema = z.strictObject({
  /**
   * The oxlint and oxfmt it is built from (oxc's tag `oxlint_v<oxlint>`,
   * which releases both), and an exported App installs (the catalog's).
   */
  oxlint: z.string().regex(/^\d+\.\d+\.\d+$/u),
  oxfmt: z.string().regex(/^\d+\.\d+\.\d+$/u),
  /** oxc's commit of the tag `oxlint_v<oxlint>`, which build.sh fetches. */
  oxc: z.string().regex(/^[0-9a-f]{40}$/u),
  /** The hash of the glue it is built with (glue.ts). */
  glue: z.string().regex(/^[0-9a-f]{64}$/u),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

export const oxcWasmPin = pinSchema.parse(
  JSON.parse(readFileSync(path.join(here, "pin.json"), "utf-8"))
);

/** Where it is published, and what it must hash to. */
const pinnedOxc: PinnedWasm = {
  file: "oxc.wasm",
  release: oxcWasmRelease(oxcWasmPin),
  sha256: oxcWasmPin.sha256,
  workflow: "Build oxc WASM",
  pin: "packages/compiler/oxc-wasm/pin.json",
};

/** Where it is kept, by release: a new pin is a new file. */
export const oxcWasmPath = pinnedWasmPath(pinnedOxc);

/**
 * oxc.wasm's bytes, downloaded first if they aren't kept yet: only while
 * the glue is the one it was built with.
 */
export const oxcWasm = async (): Promise<Uint8Array> => {
  assertGlue(oxcWasmPin.glue);
  return await pinnedWasmBytes(pinnedOxc);
};

/** oxc.wasm compiled, in Node: the repo's tests run Grasp's lint on it. */
export const oxcWasmModule = async (): Promise<WebAssembly.Module> =>
  new NodeModule(await oxcWasm());

if (import.meta.main) {
  const { values } = parseArgs({ options: { print: { type: "boolean" } } });
  if (values.print === true) {
    console.info(sha256(readFileSync(oxcWasmPath)));
  } else {
    await oxcWasm();
  }
}

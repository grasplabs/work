/**
 * tsrs.wasm, the type checker's module, as the Build tsrs WASM workflow
 * published it (build.sh: tsrs's own build of its own source, with a
 * smaller stack and the small patches of patches/): a pre-release asset
 * of this repo, by the release
 * release.ts names, checked against the SHA-256 pin.json pins, downloaded
 * and kept as pinned-wasm.ts says. Its JavaScript host is the npm
 * package's (`@tsrs/wasm/core`), of the same version.
 *
 * `node packages/compiler/tsrs-wasm/wasm.ts` downloads it if it is
 * missing; with `--print`, prints the kept file's SHA-256.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { z } from "zod";

import {
  NodeModule,
  pinnedWasmBytes,
  pinnedWasmPath,
  sha256,
} from "../pinned-wasm.ts";
import type { PinnedWasm } from "../pinned-wasm.ts";
import { tsrsVersion, tsrsWasmRelease } from "./release.ts";

const pinSchema = z.strictObject({
  /** tsrs's commit of the tag `v<version>` (release.ts), which build.sh fetches. */
  tsrs: z.string().regex(/^[0-9a-f]{40}$/u),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

const pin = pinSchema.parse(
  JSON.parse(readFileSync(path.join(import.meta.dirname, "pin.json"), "utf-8"))
);

/** Where it is published, and what it must hash to. */
const pinnedTsrs: PinnedWasm = {
  file: "tsrs.wasm",
  release: tsrsWasmRelease(pin.tsrs),
  sha256: pin.sha256,
  workflow: "Build tsrs WASM",
  pin: "packages/compiler/tsrs-wasm/pin.json",
  missing: `After a new @tsrs/wasm (now ${tsrsVersion()}), pin.json's tsrs must be the commit of tsrs's tag v${tsrsVersion().split("-")[0] ?? ""}: set it and push, and the workflow publishes the build.`,
};

/** tsrs.wasm's bytes, downloaded first if they aren't kept yet. */
export const tsrsWasm = async (): Promise<Uint8Array> =>
  await pinnedWasmBytes(pinnedTsrs);

/** tsrs.wasm compiled, in Node: the build's own checks and the tests run on it. */
export const tsrsWasmModule = async (): Promise<WebAssembly.Module> =>
  new NodeModule(await tsrsWasm());

/**
 * What a release ships beside tsrs.wasm (Apache-2.0, section 4): what
 * this build changes, then tsrs's NOTICE and LICENSE, as its package of
 * the same version ships them (the release build.sh makes ships the same
 * files, from the commit).
 */
export const tsrsWasmNotice = (): string => {
  const tsrsPackage = path.dirname(
    fileURLToPath(import.meta.resolve("@tsrs/wasm/package.json"))
  );
  return [
    `tsrs.wasm is tsrs ${tsrsVersion()} (github.com/oxc-project/tsrs, Apache-2.0), built from tsrs's own source at commit ${pin.tsrs} with tsrs's own build, changed in two ways only: its stack is smaller, a build setting (TSRS_WASM_STACK_SIZE, packages/compiler/tsrs-wasm/build.sh), and three lines of its source are changed, applied at build time from the patches in packages/compiler/tsrs-wasm/patches/ in github.com/grasplabs/work, each of which says what it changes and why: its arena takes smaller chunks of memory on wasm32 (crates/tsrs_core/src/arena.rs, MAX_CHUNK: max-chunk.patch), its memory may grow to at most 94 MiB (crates/tsrs_wasm/build.rs: max-memory.patch), and its table of source texts is smaller on wasm32 (crates/tsrs_ast/src/identifier.rs, SOURCE_TEXTS_CAP: source-texts.patch). No other source line is changed. tsrs's NOTICE and LICENSE follow.`,
    readFileSync(path.join(tsrsPackage, "NOTICE.txt"), "utf-8"),
    readFileSync(path.join(tsrsPackage, "LICENSE"), "utf-8"),
  ].join(`\n\n${"=".repeat(80)}\n\n`);
};

if (import.meta.main) {
  const { values } = parseArgs({ options: { print: { type: "boolean" } } });
  if (values.print === true) {
    console.info(sha256(readFileSync(pinnedWasmPath(pinnedTsrs))));
  } else {
    await tsrsWasm();
  }
}

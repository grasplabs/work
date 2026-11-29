/**
 * tsrs.wasm, the type checker's module, as the Build tsrs WASM workflow
 * published it (build.sh: tsrs's own build of its own source, with a
 * smaller stack): a pre-release asset of this repo, by the release
 * release.ts names, checked against the SHA-256 pin.json pins, downloaded
 * and kept as pinned-wasm.ts says. Its JavaScript host is the npm
 * package's (`@tsrs/wasm/core`), of the same version.
 *
 * `node packages/compiler/tsrs-wasm/wasm.ts` downloads it if it is
 * missing; with `--print`, prints the kept file's SHA-256.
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
import { tsrsWasmRelease } from "./release.ts";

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
};

/** tsrs.wasm's bytes, downloaded first if they aren't kept yet. */
export const tsrsWasm = async (): Promise<Uint8Array> =>
  await pinnedWasmBytes(pinnedTsrs);

/** tsrs.wasm compiled, in Node: the build's own checks and the tests run on it. */
export const tsrsWasmModule = async (): Promise<WebAssembly.Module> =>
  new NodeModule(await tsrsWasm());

if (import.meta.main) {
  const { values } = parseArgs({ options: { print: { type: "boolean" } } });
  if (values.print === true) {
    console.info(sha256(readFileSync(pinnedWasmPath(pinnedTsrs))));
  } else {
    await tsrsWasm();
  }
}

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { startedEsbuild } from "./esbuild.ts";

const wasm = createRequire(import.meta.url).resolve(
  "esbuild-wasm/esbuild.wasm"
);

describe(startedEsbuild, () => {
  it("starts again after a start that failed", async () => {
    // SAFETY: Node compiles WebAssembly from bytes; the Workers types this
    // package is checked with have no such way.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const wasmModule = Reflect.construct(WebAssembly.Module, [
      await readFile(wasm),
    ]) as WebAssembly.Module;
    // Without the global scope's name in a Worker, which Node has none of,
    // esbuild can't start.
    await expect(startedEsbuild(wasmModule)).rejects.toThrow("self");
    vi.stubGlobal("self", globalThis);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const build = await startedEsbuild(wasmModule);
    const { outputFiles } = await build({
      stdin: { contents: "export const one: number = 1;", loader: "ts" },
      write: false,
    });

    expect(outputFiles[0]?.text).toContain("one = 1");
  });
});

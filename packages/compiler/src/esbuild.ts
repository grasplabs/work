import { build, initialize } from "esbuild-wasm/esm/browser.js";

/** esbuild, started once per isolate on the module it was loaded with. */
let started: Promise<void> | undefined;

/**
 * esbuild's `build`, once esbuild has started on `wasmModule` in this
 * isolate: the connector builder's (connector-builder.ts), started once
 * however many connectors it builds.
 */
export const startedEsbuild = async (
  wasmModule: WebAssembly.Module
): Promise<typeof build> => {
  started ??= initialize({ wasmModule, worker: false });
  await started;
  return build;
};

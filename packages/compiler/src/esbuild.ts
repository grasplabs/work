import { build, initialize } from "esbuild-wasm/esm/browser.js";

/** esbuild, started once per isolate on the module it was loaded with. */
let started: Promise<void> | undefined;

/**
 * esbuild's `build`, once esbuild has started on `wasmModule` in this
 * isolate: the bundler's (bundler.ts), started once however many
 * connectors and pages it builds. A start that failed is let go, so the
 * next build starts it again, on the module it brings.
 */
export const startedEsbuild = async (
  wasmModule: WebAssembly.Module
): Promise<typeof build> => {
  started ??= initialize({ wasmModule, worker: false });
  const starting = started;
  try {
    await starting;
  } catch (error) {
    if (started === starting) {
      started = undefined;
    }
    throw error;
  }
  return build;
};

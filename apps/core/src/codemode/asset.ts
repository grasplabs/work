/**
 * Where pi's code mode sandbox is among core's static assets
 * (build-codemode-sandbox.ts writes them, sandbox-host.ts reads them):
 * its module, and QuickJS's WebAssembly, which the module imports by the
 * name `quickjsModule`.
 */
export const sandboxAsset = "_codemode/sandbox.js";

export const quickjsAsset = "_codemode/quickjs.wasm";

/** The name the sandbox module imports QuickJS by. */
export const quickjsModule = "quickjs.wasm";

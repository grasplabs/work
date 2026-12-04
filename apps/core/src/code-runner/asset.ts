/**
 * Where Code Mode's runner is among core's static assets
 * (build-code-runner.ts writes both, code-mode.ts reads them): its module,
 * and the interpreter it runs, QuickJS compiled to WebAssembly.
 */
export const codeRunnerAssets = {
  runner: "_code-runner/runner.js",
  wasm: "_code-runner/quickjs.wasm",
} as const;

/** The names the runner's isolate loads them by: its module imports the second. */
export const codeRunnerModules = {
  runner: "runner.js",
  wasm: "quickjs.wasm",
} as const;

import { callRuntimeSource, hardeningSource } from "@grasp-os/compiler";

// What every isolate that evaluates an App's server code loads before any
// of the App's modules: the isolate a function runs in (release-runner.ts)
// and the one its registration is read in as it is sealed
// (apps/versions/inspection.ts). First the hardening module, which readies
// JavaScript's built-ins to be frozen (the runtime's hardening.ts); then
// the call runtime, which puts each call's own clock, randomness and
// console in place, and locks what it replaced. Each main module freezes
// the built-ins (`hardenBuiltIns`) once its imports, the App's modules
// among them, have loaded. So an App module that assigns `Date.now` or
// `Math.random`, or that the freezing refuses, fails in both: refused as
// the App is sealed, never first at its live isolate's start, where the
// Loader would keep the failure for every call.

/** The hardening module, as the release's compiler built it (`hardeningSource`). */
const hardeningModule = "grasp-hardening.js";

/** The call runtime, as the release's compiler built it (`callRuntimeSource`). */
const callRuntimeModule = "grasp-call-runtime.js";

/**
 * The module an isolate's main module imports first, so it loads before
 * any App module does: the built-ins readied to be frozen, the call
 * runtime installed (the runtime's call-runtime.ts, its reading of an
 * answer with it), what freezes the built-ins taken as they are then,
 * and `JSON.stringify` as it is before any App module or package could
 * replace it.
 */
export const callModule = "grasp-call.js";

/** The call module's source. */
export const callMain = `import { builtInsHardener } from ${JSON.stringify(hardeningModule)};
import { installCallRuntime, jsonAnswer } from ${JSON.stringify(callRuntimeModule)};

export const runCall = installCallRuntime();
export const hardenBuiltIns = builtInsHardener();
export { jsonAnswer };
export const stringify = JSON.stringify;
`;

/**
 * The call module and the modules it imports, by name. Read from core's
 * static assets: call it before the Loader is asked, so a failed read
 * fails one call, never the isolate's start.
 */
export const callModules = async (
  assets: Fetcher
): Promise<Record<string, string>> => ({
  [hardeningModule]: await hardeningSource(assets),
  [callRuntimeModule]: await callRuntimeSource(assets),
  [callModule]: callMain,
});

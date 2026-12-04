import { callRuntimeSource } from "@grasp-os/compiler";

// What every isolate that evaluates an App's server code loads before any
// of the App's modules: the isolate a function runs in (release-runner.ts)
// and the one its registration is read in as it is sealed
// (app-inspection.ts). The call runtime puts each call's own clock,
// randomness and console in place, and locks what it replaced, so an App
// module that assigns `Date.now` or `Math.random` as it loads fails in
// both: refused as the App is sealed, never first at its live isolate's
// start, where the Loader would keep the failure for every call.

/** The call runtime, as the release's compiler built it (`callRuntimeSource`). */
const callRuntimeModule = "grasp-call-runtime.js";

/**
 * The module an isolate's main module imports first, so it loads before
 * any App module does: the call runtime installed (the runtime's
 * call-runtime.ts, its reading of an answer with it), and `JSON.stringify`
 * as it is before any App module or package could replace it.
 */
export const callModule = "grasp-call.js";

/** The call module's source. */
export const callMain = `import { installCallRuntime, jsonAnswer, keepPrototypes } from ${JSON.stringify(callRuntimeModule)};

export const runCall = installCallRuntime();
export { jsonAnswer, keepPrototypes };
export const stringify = JSON.stringify;
`;

/**
 * The call module and the call runtime it imports, by name. Read from
 * core's static assets: call it before the Loader is asked, so a failed
 * read fails one call, never the isolate's start.
 */
export const callModules = async (
  assets: Fetcher
): Promise<Record<string, string>> => ({
  [callRuntimeModule]: await callRuntimeSource(assets),
  [callModule]: callMain,
});

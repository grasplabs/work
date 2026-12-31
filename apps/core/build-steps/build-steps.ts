/**
 * Core's build, step by step, each run from core's folder: the App
 * compiler, the extractor, pi's code mode sandbox and the SDK docs, each
 * into its own place in the frontend's static files (`../web/dist`, so
 * after the frontend's build, which empties it), and the blueprints, the
 * seal code's version, the frame's bootstrap and the agent's docs into
 * dist/.
 * Each reads only sources and writes only its own files, so they run at
 * once: Vite+ runs `buildSteps` as core's `build` task's dependencies
 * (vite.config.ts), and `lastBuildStep` as `build` itself, after them,
 * only because a Vite+ task needs a command of its own. One after another
 * they took 39 s of the release build on CI, 19 s of it the compiler's and
 * 17 s the docs' (November 2026).
 */
const frontendDist = "../web/dist";

export const buildSteps = {
  compiler: `node ../../packages/compiler/build.ts ${frontendDist}`,
  extractor: `node build-steps/build-extractor.ts ${frontendDist}`,
  codemodeSandbox: `node build-steps/build-codemode-sandbox.ts ${frontendDist}`,
  docs: `node ../docs/build.ts ${frontendDist}/docs`,
  blueprints: "node build-steps/build-blueprints.ts",
  sealCode: "node build-steps/build-seal-code.ts",
  frameBootstrap: "node build-steps/build-frame-bootstrap.ts",
} as const;

/** The step `build` itself runs, once the others have ended. */
export const lastBuildStep = "node build-steps/build-agent-docs.ts";

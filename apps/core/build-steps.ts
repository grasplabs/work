/**
 * Core's build, step by step, each run from core's folder: the App
 * compiler, the extractor and the SDK docs, each into its own place in
 * `dist/web`, what core adds to the frontend's static files, and the
 * blueprints, the seal code's version and the agent's docs into dist/.
 * Each reads only sources and writes only its own files, so they run at
 * once, and beside the frontend's build: none of them writes into the
 * frontend's output (`../web/dist`), which its build empties. Vite+ runs
 * `buildSteps` as the dependencies of core's `build` task
 * (vite.config.ts), and `lastBuildStep` as `build` itself, after them:
 * the agent's docs, then `dist/web` moved into the frontend's output, so
 * only once the frontend is built. One after another the steps took 39 s
 * of the release build on CI, 19 s of it the compiler's and 17 s the
 * docs' (November 2026); after the frontend's, another 60 s.
 */
import { readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

/** What core adds to the frontend's static files, from core's folder. */
const webParts = "dist/web";

export const buildSteps = {
  compiler: `node ../../packages/compiler/build.ts ${webParts}`,
  extractor: `node build-extractor.ts ${webParts}`,
  docs: `node ../docs/build.ts ${webParts}/docs`,
  blueprints: "node build-blueprints.ts",
  sealCode: "node build-seal-code.ts",
} as const;

/** The step `build` itself runs, once the others have ended. */
export const lastBuildStep = "node build-agent-docs.ts && node build-steps.ts";

// `node build-steps.ts`: each of `dist/web`'s folders moves into the
// frontend's output, in place of the one an earlier build put there, beside
// what the frontend's build wrote. Moved, not copied: core's dist/ is part
// of the stack the journeys download (e2e-build in ci.yml), which then
// carries these files once.
if (import.meta.main) {
  const from = path.join(import.meta.dirname, webParts);
  const to = path.join(import.meta.dirname, "../web/dist");
  for (const part of readdirSync(from)) {
    rmSync(path.join(to, part), { force: true, recursive: true });
    renameSync(path.join(from, part), path.join(to, part));
  }
}

import { randomUUID } from "node:crypto";
import path from "node:path";

import type { TestProject } from "vite-plus/test/node";

import { writeAgentDocs } from "../build-agent-docs.ts";
import {
  blueprintsDir,
  testBlueprintsDir,
  testBlueprintsModule,
  writeBlueprints,
} from "../build-blueprints.ts";
import { writeSealCode } from "../build-seal-code.ts";
import { connectBundle } from "./build-connect.ts";
import { testVersionModule } from "./compiler-version.ts";
import { lazyImports } from "./lazy-imports.ts";
import { prebuiltKey, removePrebuilt, restorePrebuilt } from "./prebuilt.ts";
import { runNode } from "./run-node.ts";
import { removeEndedRuns, removeTestRun, testAssets } from "./test-run.ts";

/**
 * What builds core's tests' builds (the App compiler, the extractor,
 * connect's bundle) and keeps them by their inputs' key: the script CI's
 * test-caches job runs on main.
 */
const builder = path.join(
  import.meta.dirname,
  "../../../scripts/build-core-test-prebuilt.ts"
);

const prepare = async (): Promise<void> => {
  removeEndedRuns();
  // The release's built-ins, and one of the tests' own, so the install
  // has a blueprint to write while the release ships none: into the
  // tests' module, never the one core's build ships.
  writeBlueprints([blueprintsDir, testBlueprintsDir], testBlueprintsModule);
  // The guides the agent reads, and the version of the seal's code, as
  // core's build writes them.
  writeAgentDocs();
  writeSealCode();
  // The builds below, kept by their inputs' key (prebuilt.ts). One missing
  // is built by the same script, in a Node process of its own, that saves
  // them on main: never under the test runner's transform, so the tests
  // run the same bytes whether this run restored them or built them.
  const files = {
    assets: testAssets,
    versionModule: testVersionModule,
    connectBundle,
  };
  const key = prebuiltKey();
  if (key !== null && restorePrebuilt(key, files)) {
    return;
  }
  // Outside a git checkout there is no key: this run's own build, under a
  // name no other run looks up, removed once restored.
  const built = key ?? `once-${randomUUID()}`;
  try {
    await runNode([builder, built], { output: "inherit" });
    if (!restorePrebuilt(built, files)) {
      throw new Error(`The build of core's tests under ${built} wasn't kept.`);
    }
  } finally {
    if (key === null) {
      removePrebuilt(built);
    }
  }
};

declare module "vite-plus/test" {
  interface ProvidedContext {
    /** What core imports lazily, which each file's setup loads first (lazy-imports.ts). */
    lazyImports: string[];
  }
}

declare global {
  // Both of core's projects run this setup, in one process: the work is
  // done once per run, by whichever comes first.
  var coreTestSetup: Promise<void> | undefined;
}

/**
 * Embeds the built-in blueprints and the docs' guides the agent reads
 * (build-agent-docs.ts), and puts the run's test assets and connect
 * Worker bundle in place, which the project's config reads when its pool
 * starts: restored, or built by the builder script first. Returns
 * what removes what it wrote for itself; Vitest tears down only once
 * every project's tests are done. A watch run whose config changed tears
 * down and sets up again in this process: forgetting the setup then makes
 * it build again, rather than find its directory gone.
 */
const buildForTests = async (): Promise<() => void> => {
  globalThis.coreTestSetup ??= prepare();
  await globalThis.coreTestSetup;
  return () => {
    globalThis.coreTestSetup = undefined;
    removeTestRun();
  };
};

/**
 * Before any test of a project: hands its files what core imports lazily
 * (lazy-imports.ts), and builds what they run (`buildForTests`).
 */
const setup = async (project: TestProject): Promise<() => void> => {
  project.provide("lazyImports", lazyImports());
  return await buildForTests();
};

export default setup;

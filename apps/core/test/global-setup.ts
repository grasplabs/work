import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import { connectorCatalogSource } from "@grasp-os/runtime/host";
import type { TestProject } from "vite-plus/test/node";

import { writeAgentDocs } from "../build-agent-docs.ts";
import {
  blueprintsDir,
  testBlueprintsDir,
  testBlueprintsModule,
  writeBlueprints,
} from "../build-blueprints.ts";
import buildCodemodeSandbox from "../build-codemode-sandbox.ts";
import { catalogOf } from "../build-connector-catalog.ts";
import buildExtractor from "../build-extractor.ts";
import { writeSealCode } from "../build-seal-code.ts";
import {
  buildTestConnectors,
  bundleConnect,
  connectBundle,
} from "./build-connect.ts";
import { testVersionModule } from "./compiler-version.ts";
import { lazyImports } from "./lazy-imports.ts";
import { prebuiltKey, restorePrebuilt, savePrebuilt } from "./prebuilt.ts";
import { runNode } from "./run-node.ts";
import {
  removeEndedRuns,
  removeTestRun,
  testAssets,
  testRun,
} from "./test-run.ts";

/**
 * Builds the App compiler as core's build does, in a process of its
 * own: what the tests load and measure is then what a release ships, byte
 * for byte. Built in this process, Vite's own code would be the copy the
 * test runner transformed, and some of that ends up in the kit.
 */
const buildAppCompiler = async (
  connectors: readonly ConnectorManifest[]
): Promise<void> => {
  // Core's tests call connect's sample API-key app through an App
  // (resource-connectors-sdk.test.ts), and it isn't a release connector:
  // the test kit's catalog, which App code is type-checked against, lists
  // the contracts of every connector the tests bundle, the release's and
  // the fixtures', made as the release's is (build-connector-catalog.ts).
  const catalog = path.join(testRun, "connector-catalog.ts");
  mkdirSync(testRun, { recursive: true });
  writeFileSync(catalog, connectorCatalogSource(catalogOf(connectors)));
  await runNode(
    [
      path.join(import.meta.dirname, "../../../packages/compiler/build.ts"),
      testAssets,
      testVersionModule,
      catalog,
    ],
    { output: "inherit" }
  );
};

const writeTestAssets = async (
  connectors: readonly ConnectorManifest[]
): Promise<void> => {
  rmSync(testAssets, { recursive: true, force: true });
  cpSync(path.join(import.meta.dirname, "fixtures/assets"), testAssets, {
    recursive: true,
  });
  // The compiler builds in a process of its own, so the extractor and the
  // code mode sandbox build here meanwhile.
  await Promise.all([
    buildAppCompiler(connectors),
    buildExtractor(testAssets),
    buildCodemodeSandbox(testAssets),
  ]);
};

const writeConnectBundle = async (): Promise<void> => {
  mkdirSync(path.dirname(connectBundle), { recursive: true });
  await bundleConnect(connectBundle);
};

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
  // The builds below, reused when their inputs are those of a build kept
  // earlier (prebuilt.ts).
  const files = {
    assets: testAssets,
    versionModule: testVersionModule,
    connectBundle,
  };
  const key = prebuiltKey();
  if (key !== null && restorePrebuilt(key, files)) {
    return;
  }
  // The connectors first, each built and read once (their reads run
  // together): the compiler's catalog is made of their manifests, and
  // connect's bundle carries them. Then at once: the compiler's build and
  // Wrangler's bundle of connect run in processes of their own, and each
  // took over 10 s of a CI runner's start, one after the other.
  const connectors = await buildTestConnectors();
  await Promise.all([writeTestAssets(connectors), writeConnectBundle()]);
  if (key !== null) {
    savePrebuilt(key, files);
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
 * (build-agent-docs.ts), writes the test assets and bundles the connect
 * Worker, which the project's config reads when its pool starts. Returns
 * what removes what it wrote for itself; Vitest tears down only once
 * every project's tests are done. A watch run whose config changed tears
 * down and sets up again in this process: forgetting the setup then makes
 * it build again, rather than find its directory gone.
 */
export const buildForTests = async (): Promise<() => void> => {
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

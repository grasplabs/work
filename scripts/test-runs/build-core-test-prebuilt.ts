// Builds what core's tests run (the App compiler, the extractor, pi's code
// mode sandbox and the connect bundle) and keeps it under its inputs' key
// (apps/core/test/prebuilt.ts), or under the key given. The one way they
// are built: CI's test-caches job runs this on main for the test shards to
// restore, and core's global setup runs it when it has no build of its key
// (apps/core/test/global-setup.ts), so a test runs the same bytes either
// way, never a build made under the test runner's transform.
//
//   node scripts/test-runs/build-core-test-prebuilt.ts [key]
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { connectorCatalogSource } from "@grasp-os/runtime/host";

import buildCodemodeSandbox from "../../apps/core/build-steps/build-codemode-sandbox.ts";
import buildExtractor from "../../apps/core/build-steps/build-extractor.ts";
import {
  buildTestConnectors,
  bundleConnect,
} from "../../apps/core/test/build-connect.ts";
import {
  keepPrebuilt,
  prebuiltFilesIn,
  prebuiltKey,
} from "../../apps/core/test/prebuilt.ts";
import { runNode } from "../../apps/core/test/run-node.ts";
import { catalogOf } from "../../apps/core/typegen/generate-connector-catalog.ts";

const core = path.join(import.meta.dirname, "../../apps/core");

const key = process.argv[2] ?? prebuiltKey();
if (key === null) {
  throw new Error(
    "Outside a git checkout there is no key to keep the build under: name one."
  );
}

await keepPrebuilt(key, async (dir) => {
  const files = prebuiltFilesIn(dir);
  // The connectors first, each built and read once (their reads run
  // together): the compiler's catalog is made of their manifests, and
  // connect's bundle carries them. Then at once: the compiler's build and
  // Wrangler's bundle of connect in processes of their own, each over 10 s
  // of a CI runner's start, and the extractor's in this one.
  const connectors = path.join(dir, "connectors.js");
  const manifests = await buildTestConnectors(connectors);
  // Core's tests call connect's sample API-key app through an App
  // (resource-connectors-sdk.test.ts), and it isn't a release connector:
  // the test kit's catalog, which App code is type-checked against, lists
  // the contracts of every connector the tests bundle, the release's and
  // the fixtures', made as the release's is (generate-connector-catalog.ts).
  const catalog = path.join(dir, "connector-catalog.ts");
  writeFileSync(catalog, connectorCatalogSource(catalogOf(manifests)));
  // The assets core's tests serve: a stand-in frontend and uploads, and
  // the App compiler, the extractor and the code mode sandbox beside them,
  // as core's deploy puts them next to the frontend.
  cpSync(path.join(core, "test/fixtures/assets"), files.assets, {
    recursive: true,
  });
  mkdirSync(path.dirname(files.connectBundle), { recursive: true });
  await Promise.all([
    // In a process of its own, as core's build does: what the tests load
    // and measure is then what a release ships, byte for byte.
    runNode(
      [
        path.join(import.meta.dirname, "../../packages/compiler/build.ts"),
        files.assets,
        files.versionModule,
        catalog,
      ],
      { output: "inherit" }
    ),
    buildExtractor(files.assets),
    buildCodemodeSandbox(files.assets),
    bundleConnect(files.connectBundle, connectors),
  ]);
  rmSync(connectors);
  rmSync(catalog);
});

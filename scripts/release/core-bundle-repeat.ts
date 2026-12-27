/**
 * Bundles core a second time, into another directory, and fails unless
 * every module comes out as the release built it: the same names, the same
 * bytes. Main publishes only a build that ships what the merge queue's
 * build of the commit shipped (release-as-tested, ci.yml), and the admin
 * uploads a Worker again only when what it sends changed: both need core's
 * bundle, chunk names and source maps among it, to be the same whenever and
 * wherever it's built. The second directory sits as deep as the release
 * build's own (build-release.ts), since a source map names its sources
 * relative to its module.
 *
 * Usage: vp run release:core-repeat <release dir> (the `--out` of release:build)
 */
import { rmSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { bundleCore, mainModule } from "../../apps/core/build-steps/bundle.ts";
import { collectModules } from "./hash-lib.ts";
import { verifyRelease } from "./manifest-lib.ts";

const ROOT = path.join(import.meta.dirname, "../..");

const { positionals } = parseArgs({ allowPositionals: true });
const [releaseDir] = positionals;
if (releaseDir === undefined) {
  throw new Error("usage: vp run release:core-repeat <release dir>");
}

const { manifest } = await verifyRelease(path.resolve(releaseDir));
const built = manifest.workers.core;
if (built === undefined) {
  throw new Error("the release has no core");
}
const again = path.join(ROOT, "node_modules/.cache/grasp-os-repeat/core");
try {
  await bundleCore(again);
  const { modules } = await collectModules(again, {
    mainModule,
    sourceMaps: true,
  });
  const releasedHashes = new Map(
    built.modules.map(({ name, sha256 }) => [name, sha256])
  );
  const repeatedHashes = new Map(
    modules.map(({ name, sha256 }) => [name, sha256])
  );
  const differ = [
    ...new Set([...releasedHashes.keys(), ...repeatedHashes.keys()]),
  ]
    .filter((name) => releasedHashes.get(name) !== repeatedHashes.get(name))
    .toSorted();
  if (differ.length > 0) {
    throw new Error(
      `Core bundled again differs from the release in ${differ.length} module(s): ${differ.slice(0, 10).join(", ")}. Its bundle must be the same wherever it's built (scripts/release/core-bundle-repeat.ts).`
    );
  }
  console.info(
    `Core bundled again: all ${modules.length} modules the same as the release's.`
  );
} finally {
  rmSync(path.dirname(again), { recursive: true, force: true });
}

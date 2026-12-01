import type { NpmVersion } from "@grasp-os/shared/packages";
import { describe, expect, it } from "vite-plus/test";

import { pickVersion } from "../src/packages/pick.ts";

// Picking a package's version for a range (packages/pick.ts), pure: how
// much work it takes is counted by how often it reads a release's version,
// never by the clock.

/** Releases `1.0.0` to `1.0.<count - 1>`, each counting the reads of its version. */
const releases = (count: number) => {
  const read = { versions: 0 };
  const all = Array.from({ length: count }, (_, at): NpmVersion => {
    const version = `1.0.${at}`;
    return {
      get version() {
        read.versions += 1;
        return version;
      },
      publishedAt: "2026-01-01T00:00:00.000Z",
      integrity: `sha512-${"A".repeat(86)}==`,
      license: "MIT",
      dependencies: {},
      optionalDependencies: {},
      peerDependencies: {},
      optionalPeers: [],
      bundlesDependencies: false,
      installScripts: [],
      gypfile: false,
      os: [],
      cpu: [],
      deprecated: false,
    };
  });
  return { all, read };
};

describe("picking a version", () => {
  it("looks at the releases about once each when `latest` names one too new to resolve to, however many there are", () => {
    const count = 500;
    const { all, read } = releases(count);

    // The newest is too new: `latest` names a release not among them.
    const picked = pickVersion(all.slice(0, -1), `1.0.${count - 1}`, "^1.0.0");

    expect({
      picked: picked?.version,
      // Sorting them once reads each about twice per comparison level.
      readsPerRelease:
        Math.ceil(read.versions / count) <= 2 * Math.log2(count) + 4,
    }).toStrictEqual({ picked: `1.0.${count - 2}`, readsPerRelease: true });
  });
});

import type { NpmVersion } from "@grasp-os/shared/packages";
import { describe, expect, it } from "vite-plus/test";

import { latestOf, pickVersion } from "../src/packages/pick.ts";

// Picking a package's version for a range (packages/pick.ts), pure: how
// much work it takes is counted by how often it reads a release's version,
// never by the clock.

/** `versions` as usable releases, each counting the reads of its version. */
const releasesOf = (versions: readonly string[]) => {
  const read = { versions: 0 };
  const all = versions.map((version): NpmVersion => ({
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
  }));
  return { all, read };
};

/** What `range` picks among `usable`, `latest` naming the tag. */
const picked = (
  usable: readonly NpmVersion[],
  latest: string,
  range: string
): string | undefined =>
  pickVersion(usable, latestOf(usable, latest), range)?.version;

describe("picking a version", () => {
  it("looks at the releases about once each when `latest` names one too new to resolve to, however many there are", () => {
    const count = 500;
    const { all, read } = releasesOf(
      Array.from({ length: count - 1 }, (_, at) => `1.0.${at}`)
    );

    // The newest is too new: `latest` names a release not among them.
    const version = picked(all, `1.0.${count - 1}`, "^1.0.0");

    expect({
      version,
      // Sorting them once reads each about twice per comparison level.
      readsPerRelease:
        Math.ceil(read.versions / count) <= 2 * Math.log2(count) + 4,
    }).toStrictEqual({ version: `1.0.${count - 2}`, readsPerRelease: true });
  });

  it("moves a stable `latest` too new to resolve to only to a stable release, as pnpm does, never to a prerelease", () => {
    const { all: before } = releasesOf(["1.9.0", "2.0.0-rc.1"]);
    const { all: firstStable } = releasesOf(["1.0.0-rc.1"]);

    expect({
      any: picked(before, "2.0.0", "*"),
      empty: picked(before, "2.0.0", ""),
      onlyCandidate: picked(firstStable, "1.0.0", "*"),
    }).toStrictEqual({
      any: "1.9.0",
      empty: "1.9.0",
      onlyCandidate: undefined,
    });
  });
});

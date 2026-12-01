import { packageErrors } from "@grasp-os/shared/packages";
import { describe, expect, it } from "vite-plus/test";

import {
  createRangeMatcher,
  latestOf,
  pickVersion,
} from "../src/packages/pick.ts";

// Picking a package's version for a range (`packages/pick.ts`), pure: work is
// bounded by counting reads of `release.version`, never by wall-clock timing.

interface TestRelease {
  readonly version: string;
  readonly deprecated: boolean;
}

/** `versions` as usable releases, each counting reads of its `version`. */
const releasesOf = (versions: readonly string[]) => {
  const read = { versions: 0 };
  const all = versions.map((version): TestRelease => ({
    get version() {
      read.versions += 1;
      return version;
    },
    deprecated: false,
  }));
  return { all, read };
};

const picked = (
  usable: readonly TestRelease[],
  latest: string,
  range: string
): string | undefined =>
  pickVersion(
    { usable, tagged: latestOf(usable, latest) },
    [range],
    createRangeMatcher()
  )?.version;

describe("picking a version", () => {
  it("looks at the releases linearly when `latest` names one too new to resolve to, however many there are", () => {
    const count = 500;
    const { all, read } = releasesOf(
      Array.from({ length: count - 1 }, (_, at) => `1.0.${at}`)
    );

    // The newest is too new: `latest` names a release not among them.
    const version = picked(all, `1.0.${count - 1}`, "^1.0.0");

    expect({
      version,
      // Linear walkback: exact scan + one pass over releases, no sort.
      linearReads: read.versions <= 3 * count,
    }).toStrictEqual({ version: `1.0.${count - 2}`, linearReads: true });
  });

  it("sorts usable releases lazily at most once across repeated non-latest picks without mutating the cached array", () => {
    const count = 400;
    const { all, read } = releasesOf(
      Array.from({ length: count }, (_, at) => `1.0.${at}`)
    );
    const meta = {
      usable: all,
      tagged: all.at(-1),
    };
    const matcher = createRangeMatcher();

    // Pick near the top 50 times (none match `latest = 1.0.399`).
    const results = Array.from(
      { length: 50 },
      (_, i) => pickVersion(meta, [`<=1.0.${count - 2 - i}`], matcher)?.version
    );

    expect({
      first: results[0],
      last: results.at(-1),
      cachedUnmutated: all[0]?.version === "1.0.0",
      // One-time decorate reads each version once (~400), plus 2..51 linear hits (~1,325).
      boundedReads: read.versions <= count * 2 + 50 * 60,
    }).toStrictEqual({
      first: `1.0.${count - 2}`,
      last: `1.0.${count - 51}`,
      cachedUnmutated: true,
      boundedReads: true,
    });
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

  it("refuses with package.quota once range checks exceed the matcher limit", () => {
    const matcher = createRangeMatcher(5);
    expect(matcher.meets("1.0.0", "^1.0.0 || ^2.0.0 || ^3.0.0")).toBeTruthy();
    let code: string | undefined;
    try {
      matcher.meets("1.0.0", "^1.0.0 || ^2.0.0 || ^3.0.0");
    } catch (error) {
      code = packageErrors.codeOf(error);
    }
    expect(code).toBe("package.quota");
  });
});

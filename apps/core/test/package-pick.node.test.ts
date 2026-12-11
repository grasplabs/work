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
): string | undefined => {
  const matcher = createRangeMatcher();
  return pickVersion(
    { usable, tagged: latestOf(usable, latest, matcher) },
    [range],
    matcher
  )?.version;
};

const quotaCode = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (error) {
    return packageErrors.codeOf(error);
  }
};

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

  it("refuses with package.quota when comparator tests or distinct range compiles exceed the matcher limit", () => {
    // Single set with 4 comparators: 1 compile (4 * 32 = 128) + 1 parse (1) + 2 tests (8) = 137 <= 138;
    // a 3rd test pushes work to 141 > 138.
    const testMatcher = createRangeMatcher(138);
    const fourComp = ">=1.0.0 <=2.0.0 >=1.1.0 <=1.9.0";
    // Distinct 2-comparator ranges each charge compile cost (2 * 32 = 64):
    // 2 compiles = 128 <= 150, 3rd compile = 192 > 150.
    const compileMatcher = createRangeMatcher(150);

    expect({
      test1: testMatcher.meets("1.5.0", fourComp),
      test2: testMatcher.meets("1.5.0", fourComp),
      test3Quota: quotaCode(() => testMatcher.meets("1.5.0", fourComp)),
      compile1: compileMatcher.valid("^1.0.0"),
      compile2: compileMatcher.valid("^2.0.0"),
      compile3Quota: quotaCode(() => compileMatcher.valid("^3.0.0")),
    }).toStrictEqual({
      test1: true,
      test2: true,
      test3Quota: "package.quota",
      compile1: true,
      compile2: true,
      compile3Quota: "package.quota",
    });
  });

  it("caches parsed long-prerelease versions across range tests and charges parsing, sorting, and latestOf walkback", () => {
    const segs = "a.1.".repeat(28);
    const longPre = (n: number): string =>
      `1.0.1-${segs}r${n + 10_000}`.slice(0, 128);
    const range = `>=1.0.1-${segs}a0`;
    // 57 dotted prerelease identifiers -> weight = 1 + floor(57 / 4) = 15 for
    // both parse and test. Compile (32) + 1 cached parse (15) + 2 tests (30) = 77;
    // 3rd test -> 92 > 77. Without parse caching, the 2nd test would hit 92 > 77.
    const meetsMatcher = createRangeMatcher(77);
    const v0 = longPre(0);
    const twoHits = [
      meetsMatcher.meets(v0, range),
      meetsMatcher.meets(v0, range),
    ];

    // `order` charges ceil(20 / 4) = 5 + 20 * 15 = 305.
    const { all: twenty } = releasesOf(
      Array.from({ length: 20 }, (_, i) => longPre(i))
    );
    const orderOk = createRangeMatcher(305).order(twenty);
    const orderQuota = quotaCode(() => createRangeMatcher(304).order(twenty));

    // `latestOf` walkback parses missing `latest` (15) + 10 releases (150) = 165.
    const { all: ten } = releasesOf(
      Array.from({ length: 10 }, (_, i) => longPre(i))
    );
    const missingLatest = `1.0.1-${segs}zzzz`.slice(0, 128);
    const latestOk = latestOf(ten, missingLatest, createRangeMatcher(165));
    const latestQuota = quotaCode(() =>
      latestOf(ten, missingLatest, createRangeMatcher(164))
    );

    expect({
      twoHits,
      thirdQuota: quotaCode(() => meetsMatcher.meets(v0, range)),
      orderTop: orderOk[0],
      orderQuota,
      latestVersion: latestOk?.version,
      latestQuota,
    }).toStrictEqual({
      twoHits: [true, true],
      thirdQuota: "package.quota",
      orderTop: 19,
      orderQuota: "package.quota",
      latestVersion: longPre(9),
      latestQuota: "package.quota",
    });
  });
});

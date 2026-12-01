import { packageErrors, resolveMaxRangeTests } from "@grasp-os/shared/packages";
import Range from "semver/classes/range";
import type SemVer from "semver/classes/semver";
import parse from "semver/functions/parse";

// Pure semver matching and version picking: npm-pick-manifest's rule, with a
// too-new `latest` moved back as pnpm moves it. Release order is computed
// lazily at most once per resolution without mutating cached arrays, and
// comparator work (testing plus compiling) is capped at `resolveMaxRangeTests`.

interface ReleaseLike {
  readonly version: string;
  readonly deprecated: boolean;
}

export interface RangeMatcher {
  valid: (range: string) => boolean;
  meets: (version: string, range: string) => boolean;
  order: (usable: readonly ReleaseLike[]) => readonly number[];
}

// `new Range` runs ~30-40x slower per comparator than `Range.prototype.test`,
// so compiling a range charges `rangeCompileWeight` units per comparator.
const rangeCompileWeight = 32;

const isWild = (range: string): boolean => range === "*" || range === "";

const isPrerelease = (version: string): boolean => {
  const dash = version.indexOf("-");
  const plus = version.indexOf("+");
  return dash !== -1 && (plus === -1 || dash < plus);
};

/** Per-resolution semver matcher caching compiled `Range`s and lazy sort orders. */
export const createRangeMatcher = (
  limit: number = resolveMaxRangeTests
): RangeMatcher => {
  const cache = new Map<string, { range: Range; comparators: number } | null>();
  const sorted = new Map<readonly ReleaseLike[], readonly number[]>();
  let work = 0;

  const charge = (cost: number): void => {
    work += cost;
    if (work > limit) {
      throw packageErrors.create("package.quota", { limit });
    }
  };

  const compile = (raw: string) => {
    const existing = cache.get(raw);
    if (existing !== undefined) {
      return existing;
    }
    try {
      const range = new Range(raw);
      const comparators = Math.max(
        1,
        range.set.reduce((sum, set) => sum + set.length, 0)
      );
      charge(comparators * rangeCompileWeight);
      const entry = { range, comparators };
      cache.set(raw, entry);
      return entry;
    } catch {
      charge(rangeCompileWeight);
      cache.set(raw, null);
      return null;
    }
  };

  return {
    valid: (range) => isWild(range) || compile(range) !== null,
    meets: (version, range) => {
      if (isWild(range)) {
        charge(1);
        return true;
      }
      const compiled = compile(range);
      if (compiled === null) {
        return false;
      }
      charge(compiled.comparators);
      return compiled.range.test(version);
    },
    order: (usable) => {
      const existing = sorted.get(usable);
      if (existing !== undefined) {
        return existing;
      }
      // Decorate once so `parse` is O(N) instead of O(N log N) during sort.
      const indices = usable
        .map((release, index) => ({
          index,
          deprecated: release.deprecated,
          sv: parse(release.version),
        }))
        .toSorted(
          (a, b) =>
            Number(a.deprecated) - Number(b.deprecated) ||
            (a.sv !== null && b.sv !== null ? b.sv.compare(a.sv) : 0)
        )
        .map((item) => item.index);
      sorted.set(usable, indices);
      return indices;
    },
  };
};

/** Like `meets`, but `*`/`""` only accept a prerelease when it is `latest`. */
export const pickable = (
  version: string,
  range: string,
  taggedVersion: string | undefined,
  matcher: RangeMatcher
): boolean =>
  isWild(range)
    ? !isPrerelease(version) || version === taggedVersion
    : matcher.meets(version, range);

/**
 * The release `latest` names among `usable`, walking back in one linear pass
 * when `latest` is too new: highest `<= latest` of the same stability,
 * non-deprecated before deprecated, same major before an older major.
 */
export const latestOf = <T extends ReleaseLike>(
  usable: readonly T[],
  latest: string | null
): T | undefined => {
  if (latest === null) {
    return undefined;
  }
  const exact = usable.find((release) => release.version === latest);
  if (exact !== undefined) {
    return exact;
  }
  const latestSv = parse(latest);
  if (latestSv === null) {
    return undefined;
  }
  const stable = latestSv.prerelease.length === 0;
  let best: T | undefined;
  let bestSv: SemVer | undefined;
  let bestRank = -1;
  for (const release of usable) {
    const sv = parse(release.version);
    if (
      sv === null ||
      sv.compare(latestSv) > 0 ||
      (sv.prerelease.length === 0) !== stable
    ) {
      continue;
    }
    const rank =
      (release.deprecated ? 0 : 2) + Number(sv.major === latestSv.major);
    if (
      best === undefined ||
      rank > bestRank ||
      (rank === bestRank && bestSv !== undefined && sv.compare(bestSv) > 0)
    ) {
      best = release;
      bestSv = sv;
      bestRank = rank;
    }
  }
  return best;
};

/**
 * Picks npm's version for `ranges`: `meta.tagged` when non-deprecated and in
 * range, else the highest matching release (lazily ordered once per package).
 */
export const pickVersion = <T extends ReleaseLike>(
  meta: { readonly usable: readonly T[]; readonly tagged: T | undefined },
  ranges: readonly string[],
  matcher: RangeMatcher
): T | undefined => {
  const { tagged } = meta;
  if (
    tagged !== undefined &&
    !tagged.deprecated &&
    ranges.every((range) => matcher.meets(tagged.version, range))
  ) {
    return tagged;
  }
  const allWild = ranges.every(isWild);
  for (const index of matcher.order(meta.usable)) {
    const release = meta.usable[index];
    if (release === undefined || (allWild && isPrerelease(release.version))) {
      continue;
    }
    if (ranges.every((range) => matcher.meets(release.version, range))) {
      return release;
    }
  }
  return undefined;
};

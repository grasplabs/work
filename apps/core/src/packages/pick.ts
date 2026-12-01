import { packageErrors, resolveMaxRangeTests } from "@grasp-os/shared/packages";
import Range from "semver/classes/range";
import type SemVer from "semver/classes/semver";
import parse from "semver/functions/parse";

// Pure semver matching and version picking: npm-pick-manifest's rule, with a
// too-new `latest` moved back as pnpm moves it. Release order is computed
// lazily at most once per resolution without mutating cached arrays, and
// comparator-set checks are capped at `resolveMaxRangeTests`.

interface ReleaseLike {
  readonly version: string;
  readonly deprecated: boolean;
}

export interface RangeMatcher {
  meets: (version: string, range: string) => boolean;
  order: (usable: readonly ReleaseLike[]) => readonly number[];
}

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
  const cache = new Map<string, Range>();
  const sorted = new Map<readonly ReleaseLike[], readonly number[]>();
  let tests = 0;

  const charge = (cost: number): void => {
    tests += cost;
    if (tests > limit) {
      throw packageErrors.create("package.quota", { limit });
    }
  };

  return {
    meets: (version, range) => {
      if (isWild(range)) {
        charge(1);
        return true;
      }
      let compiled = cache.get(range);
      if (compiled === undefined) {
        compiled = new Range(range);
        cache.set(range, compiled);
      }
      charge(compiled.set.length);
      return compiled.test(version);
    },
    order: (usable) => {
      const existing = sorted.get(usable);
      if (existing !== undefined) {
        return existing;
      }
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

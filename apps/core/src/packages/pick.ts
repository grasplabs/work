import Range from "semver/classes/range";
import type SemVer from "semver/classes/semver";
import parse from "semver/functions/parse";

// Pure semver matching and version picking: npm-pick-manifest's rule, with a
// too-new `latest` moved back as pnpm moves it. Each package's usable releases
// are sorted lazily at most once, dropping temporary SemVer keys immediately.

export interface VersionedRelease {
  version: string;
  deprecated: boolean;
}

export interface ReleaseSet<T extends VersionedRelease> {
  usable: T[];
  tagged: T | undefined;
  sorted: boolean;
}

export interface RangeMatcher {
  meets: (version: string, range: string) => boolean;
}

const isWild = (range: string): boolean => range === "*" || range === "";

const isPrerelease = (version: string): boolean => {
  const dash = version.indexOf("-");
  if (dash === -1) {
    return false;
  }
  const plus = version.indexOf("+");
  return plus === -1 || dash < plus;
};

/** Per-resolution semver matcher caching compiled `Range` instances. */
export const createRangeMatcher = (): RangeMatcher => {
  const cache = new Map<string, Range>();
  return {
    meets: (version: string, range: string): boolean => {
      if (isWild(range)) {
        return true;
      }
      let compiled = cache.get(range);
      if (compiled === undefined) {
        compiled = new Range(range);
        cache.set(range, compiled);
      }
      return compiled.test(version);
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
export const latestOf = <T extends VersionedRelease>(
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

/** Sorts `set.usable` in place once: non-deprecated first, highest SemVer first. */
const sortOnce = <T extends VersionedRelease>(set: ReleaseSet<T>): void => {
  if (set.sorted) {
    return;
  }
  const keyed = set.usable.map((release) => ({
    release,
    sv: parse(release.version),
  }));
  keyed.sort(
    (a, b) =>
      Number(a.release.deprecated) - Number(b.release.deprecated) ||
      (a.sv !== null && b.sv !== null ? b.sv.compare(a.sv) : 0)
  );
  for (let i = 0; i < keyed.length; i += 1) {
    const item = keyed[i];
    if (item !== undefined) {
      set.usable[i] = item.release;
    }
  }
  set.sorted = true;
};

/**
 * Picks npm's version for `ranges`: `set.tagged` when non-deprecated and in
 * range, else the highest matching release (lazily sorted once per package).
 */
export const pickVersion = <T extends VersionedRelease>(
  set: ReleaseSet<T>,
  ranges: readonly string[],
  matcher: RangeMatcher
): T | undefined => {
  const { tagged } = set;
  if (
    tagged !== undefined &&
    !tagged.deprecated &&
    ranges.every((range) => matcher.meets(tagged.version, range))
  ) {
    return tagged;
  }
  sortOnce(set);
  const allWild = ranges.every(isWild);
  for (const release of set.usable) {
    if (allWild && isPrerelease(release.version)) {
      continue;
    }
    if (ranges.every((range) => matcher.meets(release.version, range))) {
      return release;
    }
  }
  return undefined;
};

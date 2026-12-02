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
  parse: (version: string) => SemVer | null;
  order: (usable: readonly ReleaseLike[]) => readonly number[];
}

// `new Range` runs ~30-40x slower per comparator than `Range.prototype.test`,
// so compiling a range charges `rangeCompileWeight` units per comparator.
const rangeCompileWeight = 32;
/** Bounds cached parsed `SemVer` objects to one full packument (5,000 versions). */
const maxParsedVersions = 5000;

const isWild = (range: string): boolean => range === "*" || range === "";

const preWeight = (sv: SemVer): number =>
  1 + Math.floor(sv.prerelease.length / 4);

const isPrerelease = (version: string): boolean => {
  const dash = version.indexOf("-");
  const plus = version.indexOf("+");
  return dash !== -1 && (plus === -1 || dash < plus);
};

/** Per-resolution semver matcher caching compiled `Range`s, parsed versions, and lazy sort orders. */
export const createRangeMatcher = (
  limit: number = resolveMaxRangeTests
): RangeMatcher => {
  const cache = new Map<string, { range: Range; comparators: number } | null>();
  const parsed = new Map<string, SemVer | null>();
  const sorted = new Map<readonly ReleaseLike[], readonly number[]>();
  let work = 0;

  const charge = (cost: number): void => {
    work += cost;
    if (work > limit) {
      throw packageErrors.create("package.quota", { limit });
    }
  };

  const parseVersion = (version: string): SemVer | null => {
    const sv = parse(version);
    // Parsing cost scales with prerelease identifier count (dot-separated
    // prerelease segments dominate `new SemVer` time on 128-char versions).
    charge(
      sv === null ? Math.max(1, Math.ceil(version.length / 16)) : preWeight(sv)
    );
    return sv;
  };

  const parseCached = (version: string): SemVer | null => {
    const existing = parsed.get(version);
    if (existing !== undefined) {
      return existing;
    }
    if (parsed.size >= maxParsedVersions) {
      parsed.clear();
    }
    const sv = parseVersion(version);
    parsed.set(version, sv);
    return sv;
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
      const sv = parseCached(version);
      // `comparePre` loops over prerelease identifiers, so scale by `preWeight`.
      charge(compiled.comparators * (sv === null ? 1 : preWeight(sv)));
      return sv !== null && compiled.range.test(sv);
    },
    parse: parseVersion,
    order: (usable) => {
      const existing = sorted.get(usable);
      if (existing !== undefined) {
        return existing;
      }
      if (parsed.size + usable.length > maxParsedVersions) {
        parsed.clear();
      }
      charge(Math.ceil(usable.length / 4));
      // Decorate once so `parse` is O(N) instead of O(N log N) during sort.
      const indices = usable
        .map((release, index) => ({
          index,
          deprecated: release.deprecated,
          sv: parseCached(release.version),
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
  latest: string | null,
  matcher?: RangeMatcher
): T | undefined => {
  if (latest === null) {
    return undefined;
  }
  const exact = usable.find((release) => release.version === latest);
  if (exact !== undefined) {
    return exact;
  }
  const parseOne = matcher ? matcher.parse : parse;
  const latestSv = parseOne(latest);
  if (latestSv === null) {
    return undefined;
  }
  const stable = latestSv.prerelease.length === 0;
  let best: T | undefined;
  let bestSv: SemVer | undefined;
  let bestRank = -1;
  for (const release of usable) {
    const sv = parseOne(release.version);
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

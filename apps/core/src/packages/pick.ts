import type { NpmVersion } from "@grasp-os/shared/packages";
import lte from "semver/functions/lte";
import major from "semver/functions/major";
import prerelease from "semver/functions/prerelease";
import rcompare from "semver/functions/rcompare";
import satisfies from "semver/functions/satisfies";

// Which version of a package npm installs for a range, among its usable
// releases (resolve.ts): npm-pick-manifest's rule, with a `latest` too
// new to resolve to moved back as pnpm moves it.

/**
 * Whether `version` meets `range`, the one rule both picking a version
 * and reusing one the graph has go by, so whatever is picked is reused:
 * `*` and an empty range take any version, prereleases too, as npm's
 * `latest` may name one (npm-pick-manifest) and arborist then takes it
 * (`dep-valid`); any other range is semver's, without prereleases unless
 * it names one of the same version.
 */
export const meets = (version: string, range: string): boolean =>
  range === "*" || range === "" || satisfies(version, range);

/**
 * The version `latest` names among `usable` (mature, with an integrity),
 * moved, when it names one too new, as pnpm moves a tag past its minimum
 * release age (`filter_pkg_metadata_by_publish_date`): to the highest
 * usable version no newer than it, not deprecated before deprecated, of
 * its own major and stable or not as it is, else a prerelease of its
 * major below it, else a lower major. Null when none is left.
 */
const latestOf = (
  usable: readonly NpmVersion[],
  latest: string | null
): string | null => {
  if (latest === null || usable.some(({ version }) => version === latest)) {
    return latest;
  }
  const stable = prerelease(latest) === null;
  const tier = (version: string): number => {
    if (!lte(version, latest)) {
      return -1;
    }
    if ((prerelease(version) === null) === stable) {
      return major(version) === major(latest) ? 2 : 0;
    }
    return stable && major(version) === major(latest) ? 1 : -1;
  };
  const [moved] = usable
    .filter(({ version }) => tier(version) >= 0)
    .toSorted(
      (a, b) =>
        Number(a.deprecated) - Number(b.deprecated) ||
        tier(b.version) - tier(a.version) ||
        rcompare(a.version, b.version)
    );
  return moved?.version ?? null;
};

/**
 * The version npm installs for `range` among `usable` (npm-pick-manifest):
 * the one `latest` names (`latestOf`) when it meets the range and isn't
 * deprecated; else the highest the range takes as semver reads it (no
 * prerelease unless it names one of the same version), one not
 * deprecated before one that is. Each step looks at the releases once.
 */
export const pickVersion = (
  usable: readonly NpmVersion[],
  latest: string | null,
  range: string
): NpmVersion | undefined => {
  const tag = latestOf(usable, latest);
  const tagged = usable.find(({ version }) => version === tag);
  if (
    tagged !== undefined &&
    !tagged.deprecated &&
    meets(tagged.version, range)
  ) {
    return tagged;
  }
  const [highest] = usable
    .filter(({ version }) => satisfies(version, range))
    .toSorted(
      (a, b) =>
        Number(a.deprecated) - Number(b.deprecated) ||
        rcompare(a.version, b.version)
    );
  return highest;
};

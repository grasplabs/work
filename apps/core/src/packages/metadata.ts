import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  packageErrors,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type { NpmMetadata } from "@grasp-os/shared/packages";
import Range from "semver/classes/range";
import lte from "semver/functions/lte";
import major from "semver/functions/major";
import prerelease from "semver/functions/prerelease";
import rcompare from "semver/functions/rcompare";

import { whenFree } from "./malware.ts";

// Registry metadata reading, paring, budgeting and version picking for
// flat-first resolution: enforces the 3-day maturity rule, SHA-512 integrity,
// package read cap (`dependencyMaxPackages`), and retained-byte cap
// (`resolveMetadataMaxBytes`).

const metadataConcurrency = 2;
const emptyMap: Record<string, string> = {};
const emptyArr: readonly string[] = [];

/** The fields of a mature, integrity-bearing npm release needed for resolution. */
export interface ParedRelease {
  version: string;
  integrity: string;
  publishedAt: string;
  license: string | null;
  deprecated: boolean;
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  optionalPeers: readonly string[];
}

/** Pared metadata for one npm package: eligible releases and the resolved `latest` tag. */
export interface PackageMeta {
  usable: ParedRelease[];
  tagged?: ParedRelease;
}

/** Registry metadata source: connect's RPC binding or any compatible stub. */
export interface MetadataSource {
  npmMetadata: (name: string) => PromiseLike<NpmMetadata>;
}

/** Semver matching, version picking, and bounded registry reads for one resolution. */
export interface MetadataReader {
  meets: (version: string, range: string) => boolean;
  pickFor: (
    pkg: PackageMeta,
    ranges: readonly string[]
  ) => ParedRelease | undefined;
  read: (name: string) => Promise<PackageMeta>;
  prefetch: (names: readonly string[]) => Promise<void>;
}

const isWild = (range: string): boolean => range === "*" || range === "";

const mapBytes = (map: Record<string, string>): number => {
  let bytes = 0;
  for (const key in map) {
    if (Object.hasOwn(map, key)) {
      bytes += 32 + key.length + (map[key]?.length ?? 0);
    }
  }
  return bytes;
};

/**
 * The release `latest` names among `usable`, walking back when `latest` is
 * too new to resolve to (as pnpm moves a tag past its minimum release age):
 * highest usable release `<= latest` with the same stability (a stable
 * `latest` never falls back to a prerelease), non-deprecated before
 * deprecated, same major before an older major.
 */
const latestOf = (
  usable: readonly ParedRelease[],
  latest: string | null
): ParedRelease | undefined => {
  if (latest === null) {
    return undefined;
  }
  const exact = usable.find((release) => release.version === latest);
  if (exact) {
    return exact;
  }
  const stable = prerelease(latest) === null;
  const wantMajor = major(latest);
  const rank = (release: ParedRelease): number =>
    (release.deprecated ? 0 : 2) + Number(major(release.version) === wantMajor);
  let best: ParedRelease | undefined;
  for (const release of usable) {
    if (
      lte(release.version, latest) &&
      (prerelease(release.version) === null) === stable &&
      (!best ||
        rank(release) > rank(best) ||
        (rank(release) === rank(best) &&
          rcompare(release.version, best.version) < 0))
    ) {
      best = release;
    }
  }
  return best;
};

const pareMeta = (
  raw: NpmMetadata,
  matureBefore: number
): { meta: PackageMeta; bytes: number } => {
  const usable: ParedRelease[] = [];
  let bytes = raw.name.length;
  for (const version of raw.versions) {
    if (
      version.integrity === null ||
      version.publishedAt === null ||
      Date.parse(version.publishedAt) > matureBefore
    ) {
      continue;
    }
    const depsBytes = mapBytes(version.dependencies);
    const optBytes = mapBytes(version.optionalDependencies);
    const peerBytes = mapBytes(version.peerDependencies);
    bytes +=
      96 +
      version.version.length +
      version.integrity.length +
      version.publishedAt.length +
      (version.license?.length ?? 0) +
      depsBytes +
      optBytes +
      peerBytes;
    for (const optionalPeer of version.optionalPeers) {
      bytes += 16 + optionalPeer.length;
    }
    usable.push({
      version: version.version,
      integrity: version.integrity,
      publishedAt: version.publishedAt,
      license: version.license,
      deprecated: version.deprecated,
      dependencies: depsBytes === 0 ? emptyMap : version.dependencies,
      optionalDependencies:
        optBytes === 0 ? emptyMap : version.optionalDependencies,
      peerDependencies: peerBytes === 0 ? emptyMap : version.peerDependencies,
      optionalPeers:
        version.optionalPeers.length === 0 ? emptyArr : version.optionalPeers,
    });
  }
  return { meta: { usable, tagged: latestOf(usable, raw.latest) }, bytes };
};

/**
 * Creates a bounded metadata reader and semver picker scoped to one
 * resolution call so all caches are released as soon as resolution ends.
 */
export const createMetadataReader = (
  connect: MetadataSource,
  matureBefore: number
): MetadataReader => {
  const ranges = new Map<string, Range>();
  const pending = new Map<string, Promise<PackageMeta>>();
  let retainedBytes = 0;

  const meets = (version: string, range: string): boolean => {
    if (isWild(range)) {
      return true;
    }
    let compiled = ranges.get(range);
    if (!compiled) {
      compiled = new Range(range);
      ranges.set(range, compiled);
    }
    return compiled.test(version);
  };

  const pickFor = (
    pkg: PackageMeta,
    list: readonly string[]
  ): ParedRelease | undefined => {
    if (
      pkg.tagged &&
      !pkg.tagged.deprecated &&
      list.every((range) => meets(pkg.tagged?.version ?? "", range))
    ) {
      return pkg.tagged;
    }
    const allWild = list.every(isWild);
    let best: ParedRelease | undefined;
    for (const release of pkg.usable) {
      if (
        !(allWild && prerelease(release.version) !== null) &&
        list.every((range) => meets(release.version, range)) &&
        (!best ||
          (release.deprecated === best.deprecated
            ? rcompare(release.version, best.version) < 0
            : !release.deprecated))
      ) {
        best = release;
      }
    }
    return best;
  };

  const read = async (name: string): Promise<PackageMeta> => {
    const existing = pending.get(name);
    if (existing) {
      return await existing;
    }
    if (pending.size >= dependencyMaxPackages) {
      throw packageErrors.create("package.quota", {
        limit: dependencyMaxPackages,
      });
    }
    const task = (async () => {
      const { meta, bytes } = pareMeta(
        await whenFree(async () => await connect.npmMetadata(name)),
        matureBefore
      );
      if (retainedBytes + bytes > resolveMetadataMaxBytes) {
        throw packageErrors.create("package.quota", {
          limit: resolveMetadataMaxBytes,
        });
      }
      retainedBytes += bytes;
      return meta;
    })();
    pending.set(name, task);
    return await task;
  };

  const prefetch = async (names: readonly string[]): Promise<void> => {
    const remaining = Math.max(0, dependencyMaxPackages - pending.size);
    const toFetch = [...new Set(names)]
      .filter((name) => !pending.has(name))
      .slice(0, remaining);
    for (let at = 0; at < toFetch.length; at += metadataConcurrency) {
      // oxlint-disable-next-line no-await-in-loop -- bounded concurrency, stop on first failed batch
      const settled = await Promise.allSettled(
        toFetch.slice(at, at + metadataConcurrency).map(read)
      );
      if (settled.some((result) => result.status === "rejected")) {
        break;
      }
    }
  };

  return { meets, pickFor, read, prefetch };
};

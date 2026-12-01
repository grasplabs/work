import { kitPeerVersions } from "@grasp-os/compiler";
import type { KitPeerNote } from "@grasp-os/shared/dependencies";
import { kitPeerPackages } from "@grasp-os/shared/packages";
import type { LockedPackage } from "@grasp-os/shared/packages";
import validRange from "semver/ranges/valid";

import type { MetadataReader, PackageMeta, ParedRelease } from "./metadata.ts";

// Lenient peer rules for packages provided by the App page kit (`kitPeers`):
// because App pages always load these from the kit, a peer conflict on one
// never refuses resolution. Instead, peers matching the kit's version take
// precedence over stale peers (unless the source pinned a version directly),
// and the agent receives `peerNotes` for every non-kit package whose peer
// range excludes the kit's version.

const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

/** Sort rank putting kit-compatible peers before stale peers on kit packages. */
export const kitPeerRank = (
  name: string,
  range: string,
  peer: boolean,
  meets: MetadataReader["meets"]
): number => {
  if (!peer || !kitPeerPackages.has(name)) {
    return 0;
  }
  const provided = kitPeerVersions[name];
  return provided !== undefined && meets(provided, range) ? 0 : 1;
};

/**
 * Reuses a kit-lenient version from the prior pass when a stale peer arrives
 * before the kit-compatible peer that selected it, preventing pass oscillation.
 */
export const carriedKitRelease = (
  pkg: PackageMeta,
  name: string,
  range: string,
  priorHard: string | undefined,
  priorKitLenient: boolean,
  meets: MetadataReader["meets"]
): ParedRelease | undefined => {
  if (
    !kitPeerPackages.has(name) ||
    !priorKitLenient ||
    priorHard === undefined ||
    meets(priorHard, range)
  ) {
    return undefined;
  }
  return pkg.usable.find((release) => release.version === priorHard);
};

/**
 * Resolves a disjoint peer conflict on a kit-provided package: returns the
 * replacement release when the incoming peer matches the kit's version and
 * neither the source nor every existing requester did; otherwise `undefined`
 * to keep the existing cluster's release.
 */
export const preferKitRelease = (
  pkg: PackageMeta,
  name: string,
  range: string,
  existingReqs: readonly { from: string; range: string }[],
  reader: Pick<MetadataReader, "meets" | "pickFor">
): ParedRelease | undefined => {
  const provided = kitPeerVersions[name];
  if (
    provided === undefined ||
    existingReqs.some((existing) => existing.from === "the source") ||
    !reader.meets(provided, range) ||
    existingReqs.every((existing) => reader.meets(provided, existing.range))
  ) {
    return undefined;
  }
  return reader.pickFor(pkg, [range]);
};

/**
 * Builds `peerNotes` for every non-kit package in `packages` whose required
 * peer (or linked optional peer) on a kit-provided package excludes the
 * version the kit ships with.
 */
export const kitPeerNotes = (
  packages: Record<string, LockedPackage>,
  releases: ReadonlyMap<string, ParedRelease>,
  meets: MetadataReader["meets"]
): KitPeerNote[] => {
  const notes: KitPeerNote[] = [];
  for (const key of Object.keys(packages).toSorted(byCode)) {
    const locked = packages[key];
    const release = releases.get(key);
    if (!locked || !release || kitPeerPackages.has(locked.name)) {
      continue;
    }
    for (const peer of Object.keys(release.peerDependencies).toSorted(byCode)) {
      const provided = kitPeerVersions[peer];
      const range = release.peerDependencies[peer];
      if (
        provided !== undefined &&
        range !== undefined &&
        (!release.optionalPeers.includes(peer) ||
          Object.hasOwn(locked.dependencies, peer)) &&
        validRange(range) !== null &&
        !meets(provided, range)
      ) {
        notes.push({ package: key, peer, range, provided });
      }
    }
  }
  return notes;
};

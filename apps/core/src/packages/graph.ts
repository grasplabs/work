import { kitPeerVersions } from "@grasp-os/compiler";
import {
  dependencyMaxPackages,
  npmRegistryOrigin,
  packageKey,
} from "@grasp-os/shared/dependencies";
import type { KitPeerNote } from "@grasp-os/shared/dependencies";
import {
  kitPeerPackages,
  packageErrors,
  packageMaturityMs,
} from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import rcompare from "semver/functions/rcompare";
import validRange from "semver/ranges/valid";

import { createMetadataReader } from "./metadata.ts";
import type { MetadataSource, ParedRelease } from "./metadata.ts";
import { createRangeMatcher, pickVersion, pickable } from "./pick.ts";
import type { RangeMatcher } from "./pick.ts";

// Bounded single-pass breadth-first dependency resolver: the graph only grows,
// capped at `dependencyMaxPackages` reads and nodes and `resolveMetadataMaxBytes`
// retained metadata bytes, followed by one bounded two-copy unify step.

const platformScope = "@grasp-os/";

interface Edge {
  name: string;
  range: string;
  from: LockedPackage | undefined;
  peer: boolean;
  optional: boolean;
}

export interface ResolvedGraph {
  lock: GraspLock;
  peerNotes: KitPeerNote[];
}

const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

const edgeFrom = (edge: Edge): string =>
  edge.from === undefined ? "the source" : packageKey(edge.from);

const registryRange = (edge: Edge): Edge => {
  if (validRange(edge.range) === null || edge.name.startsWith(platformScope)) {
    throw packageErrors.create("package.unsupported_source", {
      package: edgeFrom(edge),
      dependency: edge.name,
      spec: edge.range.slice(0, 128),
    });
  }
  return edge;
};

const edgesOf = (version: ParedRelease, from: LockedPackage): Edge[] => {
  const edges = new Map<string, Edge>();
  const add = (
    ranges: Record<string, string>,
    peer: boolean,
    optional: (name: string) => boolean
  ) => {
    for (const [name, range] of Object.entries(ranges)) {
      edges.set(name, { name, range, from, peer, optional: optional(name) });
    }
  };
  add(version.peerDependencies, true, (name) =>
    version.optionalPeers.includes(name)
  );
  add(version.dependencies, false, () => false);
  add(version.optionalDependencies, false, () => true);
  return [...edges.values()].map((edge) =>
    edge.optional ? edge : registryRange(edge)
  );
};

const byName = (edges: Edge[]): Edge[] =>
  edges.toSorted(
    (a, b) =>
      byCode(a.name, b.name) ||
      byCode(edgeFrom(a), edgeFrom(b)) ||
      byCode(a.range, b.range)
  );

const declaredRange = (
  release: ParedRelease | undefined,
  name: string
): string | undefined => {
  if (release === undefined) {
    return undefined;
  }
  if (Object.hasOwn(release.optionalDependencies, name)) {
    return release.optionalDependencies[name];
  }
  if (Object.hasOwn(release.dependencies, name)) {
    return release.dependencies[name];
  }
  return Object.hasOwn(release.peerDependencies, name)
    ? release.peerDependencies[name]
    : undefined;
};

const conflictNeeds = (
  group: readonly Edge[]
): { by: string; range: string }[] => {
  const seen = new Set<string>();
  const needs: { by: string; range: string }[] = [];
  for (const edge of group) {
    if (seen.has(edge.range)) {
      continue;
    }
    seen.add(edge.range);
    needs.push({ by: edgeFrom(edge), range: edge.range.slice(0, 128) });
    if (needs.length >= 8) {
      break;
    }
  }
  return needs;
};

const pruneUnreachable = (
  direct: Record<string, string>,
  packages: Record<string, LockedPackage>
): Record<string, LockedPackage> => {
  const reachable = new Set<string>();
  const queue = Object.entries(direct).map(([n, v]) => `${n}@${v}`);
  while (queue.length > 0) {
    const key = queue.pop();
    if (
      key === undefined ||
      reachable.has(key) ||
      !Object.hasOwn(packages, key)
    ) {
      continue;
    }
    reachable.add(key);
    for (const [dep, ver] of Object.entries(
      packages[key]?.dependencies ?? {}
    )) {
      queue.push(`${dep}@${ver}`);
    }
  }
  return Object.fromEntries(
    Object.entries(packages).filter(([key]) => reachable.has(key))
  );
};

const activeRangesOf = (
  name: string,
  requested: Record<string, string>,
  packages: Record<string, LockedPackage>,
  releases: ReadonlyMap<string, ParedRelease>
): string[] => {
  const ranges = new Set<string>();
  if (Object.hasOwn(requested, name) && requested[name] !== undefined) {
    ranges.add(requested[name]);
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (Object.hasOwn(entry.dependencies, name)) {
      const range = declaredRange(releases.get(key), name);
      if (range !== undefined) {
        ranges.add(range);
      }
    }
  }
  return [...ranges];
};

/** One bounded post-pass step: collapse any non-kit two-copy package if one copy fits every active range. */
const unifyTwoCopies = (
  requested: Record<string, string>,
  direct: Record<string, string>,
  packages: Record<string, LockedPackage>,
  copies: ReadonlyMap<string, LockedPackage[]>,
  releases: ReadonlyMap<string, ParedRelease>,
  tagged: ReadonlyMap<string, string | undefined>,
  matcher: RangeMatcher
): Record<string, LockedPackage> => {
  let unified = false;
  for (const name of [...copies.keys()].toSorted(byCode)) {
    const named = copies.get(name);
    if (
      named === undefined ||
      named.length !== 2 ||
      kitPeerPackages.has(name)
    ) {
      continue;
    }
    const list = activeRangesOf(name, requested, packages, releases);
    const tag = tagged.get(name);
    const winner = named.find((c) =>
      list.every((range) => pickable(c.version, range, tag, matcher))
    );
    if (winner === undefined) {
      continue;
    }
    if (Object.hasOwn(direct, name)) {
      direct[name] = winner.version;
    }
    for (const entry of Object.values(packages)) {
      if (Object.hasOwn(entry.dependencies, name)) {
        entry.dependencies[name] = winner.version;
      }
    }
    unified = true;
  }
  return unified ? pruneUnreachable(direct, packages) : packages;
};

/** Agent-only notes for non-kit packages whose peer range on a kit package excludes the kit's version. */
const kitPeerNotes = (
  packages: Record<string, LockedPackage>,
  releases: ReadonlyMap<string, ParedRelease>,
  matcher: RangeMatcher
): KitPeerNote[] => {
  const notes: KitPeerNote[] = [];
  for (const key of Object.keys(packages).toSorted(byCode)) {
    const locked = packages[key];
    const rel = releases.get(key);
    if (!locked || !rel || kitPeerPackages.has(locked.name)) {
      continue;
    }
    for (const peer of Object.keys(rel.peerDependencies).toSorted(byCode)) {
      if (
        Object.hasOwn(rel.dependencies, peer) ||
        Object.hasOwn(rel.optionalDependencies, peer)
      ) {
        continue;
      }
      const provided = kitPeerVersions[peer];
      const range = rel.peerDependencies[peer];
      if (
        provided !== undefined &&
        range !== undefined &&
        (!rel.optionalPeers.includes(peer) ||
          Object.hasOwn(locked.dependencies, peer)) &&
        validRange(range) !== null &&
        !matcher.meets(provided, range)
      ) {
        notes.push({ package: key, peer, range, provided });
      }
    }
  }
  return notes;
};

/** Resolves `requested` into one exact graph in a single breadth-first pass. */
export const resolveGraph = async (
  connect: MetadataSource,
  requested: Record<string, string>,
  entries: string[]
): Promise<ResolvedGraph> => {
  const matcher = createRangeMatcher();
  const reader = createMetadataReader(connect, Date.now() - packageMaturityMs);
  const direct: Record<string, string> = {};
  const packages: Record<string, LockedPackage> = {};
  const copies = new Map<string, LockedPackage[]>();
  const releases = new Map<string, ParedRelease>();
  const tagged = new Map<string, string | undefined>();
  const shared = new Map<
    string,
    { entry: LockedPackage; by: string; range: string }
  >();
  let added = 0;

  const link = ({ name, from }: Edge, version: string): void => {
    if (from === undefined) {
      direct[name] = version;
    } else {
      from.dependencies[name] = version;
    }
  };

  const addPackage = (
    name: string,
    chosen: ParedRelease,
    next: Edge[],
    peers: Edge[],
    optional: Edge[]
  ): LockedPackage => {
    const key = `${name}@${chosen.version}`;
    if (Object.hasOwn(packages, key) && packages[key] !== undefined) {
      return packages[key];
    }
    const entry: LockedPackage = {
      name,
      version: chosen.version,
      integrity: chosen.integrity,
      license: chosen.license,
      publishedAt: chosen.publishedAt,
      dependencies: {},
    };
    packages[key] = entry;
    releases.set(key, chosen);
    const existing = copies.get(name);
    copies.set(
      name,
      existing === undefined
        ? [entry]
        : [...existing, entry].toSorted((a, b) =>
            rcompare(a.version, b.version)
          )
    );
    added += 1;
    if (added > dependencyMaxPackages) {
      throw packageErrors.create("package.quota", {
        limit: dependencyMaxPackages,
      });
    }
    for (const out of edgesOf(chosen, entry)) {
      if (out.optional) {
        optional.push(out);
      } else if (out.peer) {
        peers.push(out);
      } else {
        next.push(out);
      }
    }
    return entry;
  };

  const inGraph = (edge: Edge): LockedPackage | undefined => {
    const named = copies.get(edge.name) ?? [];
    const own = Object.hasOwn(direct, edge.name)
      ? named.find((e) => e.version === direct[edge.name])
      : undefined;
    if (edge.peer && kitPeerPackages.has(edge.name)) {
      return own ?? named.find((e) => matcher.meets(e.version, edge.range));
    }
    if (own !== undefined && matcher.meets(own.version, edge.range)) {
      return own;
    }
    return named.find((e) => matcher.meets(e.version, edge.range));
  };

  const resolveEdge = async (
    edge: Edge,
    next: Edge[],
    peers: Edge[],
    optional: Edge[]
  ): Promise<LockedPackage> => {
    const found = inGraph(edge);
    if (found !== undefined) {
      return found;
    }
    const meta = await reader.read(edge.name);
    tagged.set(edge.name, meta.tagged?.version);
    const chosen = pickVersion(meta, [edge.range], matcher);
    if (chosen === undefined) {
      throw packageErrors.create("package.unresolvable", {
        package: edge.name,
        range: edge.range.slice(0, 128),
      });
    }
    return addPackage(edge.name, chosen, next, peers, optional);
  };

  const resolvePeerGroup = async (
    name: string,
    group: readonly Edge[],
    next: Edge[],
    peersQueue: Edge[],
    optionalQueue: Edge[]
  ): Promise<void> => {
    if (kitPeerPackages.has(name)) {
      for (const edge of group) {
        // oxlint-disable-next-line no-await-in-loop -- prefetched above
        const resolved = await resolveEdge(
          edge,
          next,
          peersQueue,
          optionalQueue
        );
        link(edge, resolved.version);
      }
      return;
    }
    const existing = shared.get(name);
    if (existing !== undefined) {
      for (const edge of group) {
        if (!matcher.meets(existing.entry.version, edge.range)) {
          throw packageErrors.create("package.conflict", {
            package: name,
            version: existing.entry.version,
            needs: [
              { by: existing.by, range: existing.range.slice(0, 128) },
              { by: edgeFrom(edge), range: edge.range.slice(0, 128) },
            ],
          });
        }
        link(edge, existing.entry.version);
      }
      return;
    }
    const ranges = [...new Set(group.map((e) => e.range))];
    let resolved = (copies.get(name) ?? []).find((entry) =>
      ranges.every((range) => matcher.meets(entry.version, range))
    );
    if (resolved === undefined) {
      const meta = await reader.read(name);
      tagged.set(name, meta.tagged?.version);
      const chosen = pickVersion(meta, ranges, matcher);
      if (chosen === undefined) {
        for (const range of ranges) {
          if (pickVersion(meta, [range], matcher) === undefined) {
            throw packageErrors.create("package.unresolvable", {
              package: name,
              range: range.slice(0, 128),
            });
          }
        }
        throw packageErrors.create("package.conflict", {
          package: name,
          needs: conflictNeeds(group),
        });
      }
      resolved = addPackage(name, chosen, next, peersQueue, optionalQueue);
    }
    const [first] = group;
    if (first !== undefined) {
      shared.set(name, {
        entry: resolved,
        by: edgeFrom(first),
        range: first.range,
      });
    }
    for (const edge of group) {
      link(edge, resolved.version);
    }
  };

  let level = byName(
    Object.entries(requested).map(([name, range]) =>
      registryRange({
        name,
        range,
        from: undefined,
        peer: false,
        optional: false,
      })
    )
  );
  const peers: Edge[] = [];
  const optional: Edge[] = [];

  for (;;) {
    if (level.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- level-by-level BFS
      await reader.prefetch(level.map(({ name }) => name));
      const next: Edge[] = [];
      for (const edge of level) {
        // oxlint-disable-next-line no-await-in-loop -- prefetched above
        const resolved = await resolveEdge(edge, next, peers, optional);
        link(edge, resolved.version);
        if (edge.from === undefined && !kitPeerPackages.has(edge.name)) {
          shared.set(edge.name, {
            entry: resolved,
            by: "the source",
            range: edge.range,
          });
        }
      }
      level = byName(next);
      continue;
    }
    if (peers.length === 0) {
      break;
    }
    const groups = new Map<string, Edge[]>();
    for (const edge of byName(peers.splice(0))) {
      const list = groups.get(edge.name);
      if (list === undefined) {
        groups.set(edge.name, [edge]);
      } else {
        list.push(edge);
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- peer wave prefetch
    await reader.prefetch([...groups.keys()]);
    const next: Edge[] = [];
    for (const [name, group] of groups) {
      // oxlint-disable-next-line no-await-in-loop -- prefetched above
      await resolvePeerGroup(name, group, next, peers, optional);
    }
    level = byName(next);
  }

  for (const edge of optional) {
    const present = inGraph(edge);
    if (present !== undefined) {
      link(edge, present.version);
    }
  }

  const finalPackages = unifyTwoCopies(
    requested,
    direct,
    packages,
    copies,
    releases,
    tagged,
    matcher
  );

  return {
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: Object.fromEntries(
        Object.entries(requested).toSorted(([a], [b]) => byCode(a, b))
      ),
      direct,
      entries,
      packages: finalPackages,
    },
    peerNotes: kitPeerNotes(finalPackages, releases, matcher),
  };
};

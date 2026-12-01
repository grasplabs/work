import { kitPeerVersions } from "@grasp-os/compiler";
import {
  dependencyMaxPackages,
  npmRegistryOrigin,
  packageKey,
} from "@grasp-os/shared/dependencies";
import type { PeerNote } from "@grasp-os/shared/dependencies";
import {
  kitPeerPackages,
  packageErrors,
  packageMaturityMs,
} from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import rcompare from "semver/functions/rcompare";
import validRange from "semver/ranges/valid";

import { createMetadataReader, metadataConcurrency } from "./metadata.ts";
import type { MetadataSource, ParedRelease } from "./metadata.ts";
import { createRangeMatcher, pickVersion, pickable } from "./pick.ts";
import type { RangeMatcher } from "./pick.ts";

// Bounded single-pass breadth-first dependency resolver: the graph only grows,
// capped at `dependencyMaxPackages` reads and nodes, `resolveMetadataMaxBytes`
// retained metadata bytes, and `resolveMaxRangeTests` semver checks, followed
// by one bounded unify pass and post-unify verification.

const platformScope = "@grasp-os/";

interface Edge {
  name: string;
  range: string;
  from: LockedPackage | undefined;
  peer: boolean;
  optional: boolean;
}

interface ResolvedGraph {
  lock: GraspLock;
  peerNotes: PeerNote[];
}

const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

const edgeFrom = (edge: Edge): string =>
  edge.from === undefined ? "the source" : packageKey(edge.from);

const isAlive = (
  edge: Edge,
  packages: ReadonlyMap<string, LockedPackage>
): boolean => edge.from === undefined || packages.has(packageKey(edge.from));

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

const pruneUnreachable = (
  direct: Record<string, string>,
  packages: Map<string, LockedPackage>
): void => {
  const reachable = new Set<string>();
  const queue = Object.entries(direct).map(([n, v]) => `${n}@${v}`);
  while (queue.length > 0) {
    const key = queue.pop();
    if (key === undefined || reachable.has(key) || !packages.has(key)) {
      continue;
    }
    reachable.add(key);
    for (const [dep, ver] of Object.entries(
      packages.get(key)?.dependencies ?? {}
    )) {
      queue.push(`${dep}@${ver}`);
    }
  }
  for (const key of packages.keys()) {
    if (!reachable.has(key)) {
      packages.delete(key);
    }
  }
};

/** One bounded post-pass step: collapse any non-kit multi-copy package if one copy fits every linked range. */
const unifyCopies = (
  direct: Record<string, string>,
  packages: Map<string, LockedPackage>,
  copies: ReadonlyMap<string, LockedPackage[]>,
  linked: ReadonlyMap<string, readonly Edge[]>,
  taggedOf: (name: string) => string | undefined,
  matcher: RangeMatcher
): void => {
  let unified = false;
  for (const name of [...copies.keys()].toSorted(byCode)) {
    const named = copies.get(name);
    if (named === undefined || named.length < 2 || kitPeerPackages.has(name)) {
      continue;
    }
    const ranges = [...new Set((linked.get(name) ?? []).map((e) => e.range))];
    const tag = taggedOf(name);
    const winner = named.find((c) =>
      ranges.every((range) => pickable(c.version, range, tag, matcher))
    );
    if (winner === undefined) {
      continue;
    }
    if (Object.hasOwn(direct, name)) {
      direct[name] = winner.version;
    }
    for (const entry of packages.values()) {
      if (Object.hasOwn(entry.dependencies, name)) {
        entry.dependencies[name] = winner.version;
      }
    }
    unified = true;
  }
  if (unified) {
    pruneUnreachable(direct, packages);
  }
};

const regularDepTargets = (
  linked: ReadonlyMap<string, readonly Edge[]>,
  packages: ReadonlyMap<string, LockedPackage>
): Set<string> => {
  const targets = new Set<string>();
  for (const [name, edges] of linked) {
    for (const edge of edges) {
      if (
        !edge.peer &&
        !edge.optional &&
        edge.from !== undefined &&
        packages.has(packageKey(edge.from))
      ) {
        const ver = edge.from.dependencies[name];
        if (ver !== undefined) {
          targets.add(`${name}@${ver}`);
        }
      }
    }
  }
  return targets;
};

/**
 * Post-unify check: refuses with `package.conflict` only when a surviving
 * required non-kit edge is linked outside its range or a required peer cannot
 * share the App's direct package (and no regular dependency brings its copy).
 */
const verifyGraph = (
  requested: Record<string, string>,
  direct: Record<string, string>,
  packages: ReadonlyMap<string, LockedPackage>,
  linked: ReadonlyMap<string, readonly Edge[]>,
  matcher: RangeMatcher
): void => {
  const regularTargets = regularDepTargets(linked, packages);
  for (const name of [...linked.keys()].toSorted(byCode)) {
    const directVer = Object.hasOwn(direct, name) ? direct[name] : undefined;
    for (const edge of linked.get(name) ?? []) {
      if (
        edge.optional ||
        (edge.peer && kitPeerPackages.has(name)) ||
        !isAlive(edge, packages)
      ) {
        continue;
      }
      const chosen =
        edge.from === undefined ? direct[name] : edge.from.dependencies[name];
      if (chosen === undefined || !matcher.meets(chosen, edge.range)) {
        throw packageErrors.create("package.conflict", {
          package: name,
          ...(chosen === undefined ? {} : { version: chosen }),
          needs: [{ by: edgeFrom(edge), range: edge.range.slice(0, 128) }],
        });
      }
      if (
        edge.peer &&
        directVer !== undefined &&
        chosen !== directVer &&
        !regularTargets.has(`${name}@${chosen}`)
      ) {
        throw packageErrors.create("package.conflict", {
          package: name,
          version: directVer,
          needs: [
            { by: "the source", range: (requested[name] ?? "").slice(0, 128) },
            { by: edgeFrom(edge), range: edge.range.slice(0, 128) },
          ],
        });
      }
    }
  }
};

const kitPeerNotes = (
  packages: ReadonlyMap<string, LockedPackage>,
  releases: ReadonlyMap<string, ParedRelease>,
  matcher: RangeMatcher
): PeerNote[] => {
  const notes: PeerNote[] = [];
  for (const key of [...packages.keys()].toSorted(byCode)) {
    const locked = packages.get(key);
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
        notes.push({ kind: "kit", package: key, peer, range, provided });
      }
    }
  }
  return notes;
};

const loweredDirectNotes = (
  requested: Record<string, string>,
  direct: Record<string, string>,
  initialDirect: ReadonlyMap<string, string>,
  packages: ReadonlyMap<string, LockedPackage>,
  linked: ReadonlyMap<string, readonly Edge[]>,
  taggedOf: (name: string) => string | undefined,
  matcher: RangeMatcher
): PeerNote[] => {
  const notes: PeerNote[] = [];
  for (const name of Object.keys(direct).toSorted(byCode)) {
    const initial = initialDirect.get(name);
    const resolved = direct[name];
    if (
      initial === undefined ||
      resolved === undefined ||
      rcompare(resolved, initial) <= 0
    ) {
      continue;
    }
    const tag = taggedOf(name);
    const seen = new Set<string>();
    const requiredBy: { package: string; range: string }[] = [];
    for (const edge of linked.get(name) ?? []) {
      if (
        edge.from === undefined ||
        !packages.has(packageKey(edge.from)) ||
        pickable(initial, edge.range, tag, matcher)
      ) {
        continue;
      }
      const pkg = packageKey(edge.from);
      const dedupe = `${pkg}\0${edge.range}`;
      if (!seen.has(dedupe)) {
        seen.add(dedupe);
        requiredBy.push({ package: pkg, range: edge.range.slice(0, 128) });
      }
    }
    requiredBy.sort(
      (a, b) => byCode(a.package, b.package) || byCode(a.range, b.range)
    );
    notes.push({
      kind: "lowered",
      package: name,
      requested: (requested[name] ?? "").slice(0, 128),
      newest: initial,
      resolved,
      requiredBy: requiredBy.slice(0, 8),
    });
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
  const initialDirect = new Map<string, string>();
  const packages = new Map<string, LockedPackage>();
  const copies = new Map<string, LockedPackage[]>();
  const releases = new Map<string, ParedRelease>();
  const linked = new Map<string, Edge[]>();
  let added = 0;

  const link = (edge: Edge, version: string): void => {
    if (edge.from === undefined) {
      direct[edge.name] = version;
      initialDirect.set(edge.name, version);
    } else {
      edge.from.dependencies[edge.name] = version;
    }
    const list = linked.get(edge.name) ?? [];
    list.push(edge);
    linked.set(edge.name, list);
  };

  const addPackage = (
    name: string,
    chosen: ParedRelease,
    next: Edge[],
    peers: Edge[],
    optional: Edge[]
  ): LockedPackage => {
    const key = `${name}@${chosen.version}`;
    const existing = packages.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const entry: LockedPackage = {
      name,
      version: chosen.version,
      integrity: chosen.integrity,
      license: chosen.license,
      publishedAt: chosen.publishedAt,
      dependencies: {},
    };
    packages.set(key, entry);
    releases.set(key, chosen);
    copies.set(
      name,
      [...(copies.get(name) ?? []), entry].toSorted((a, b) =>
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
    if (
      own !== undefined &&
      (matcher.meets(own.version, edge.range) ||
        (edge.peer && kitPeerPackages.has(edge.name)))
    ) {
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
    const chosen = pickVersion(
      await reader.read(edge.name),
      [edge.range],
      matcher
    );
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
    if (!kitPeerPackages.has(name)) {
      const ranges = [...new Set(group.map((e) => e.range))];
      if (ranges.length > 1) {
        const named = copies.get(name) ?? [];
        const own = Object.hasOwn(direct, name)
          ? named.find((e) => e.version === direct[name])
          : undefined;
        const fitsAll = (entry: LockedPackage) =>
          ranges.every((range) => matcher.meets(entry.version, range));
        let resolved =
          own !== undefined && fitsAll(own) ? own : named.find(fitsAll);
        if (resolved === undefined) {
          const chosen = pickVersion(await reader.read(name), ranges, matcher);
          if (chosen !== undefined) {
            resolved = addPackage(
              name,
              chosen,
              next,
              peersQueue,
              optionalQueue
            );
          }
        }
        if (resolved !== undefined) {
          for (const edge of group) {
            link(edge, resolved.version);
          }
          return;
        }
      }
    }
    for (const edge of group) {
      // oxlint-disable-next-line no-await-in-loop -- prefetched in batch
      const resolved = await resolveEdge(edge, next, peersQueue, optionalQueue);
      link(edge, resolved.version);
    }
  };

  /** Runs `visit` in canonical order, prefetching at most `metadataConcurrency` uncached names per batch. */
  const visitBatched = async <T>(
    items: readonly T[],
    nameOf: (item: T) => string,
    visit: (item: T) => Promise<void>
  ): Promise<void> => {
    for (let at = 0; at < items.length;) {
      const batch: T[] = [];
      const toPrefetch = new Set<string>();
      while (at < items.length) {
        const item = items[at];
        if (item === undefined) {
          break;
        }
        const name = nameOf(item);
        if (
          !reader.has(name) &&
          !toPrefetch.has(name) &&
          toPrefetch.size >= metadataConcurrency
        ) {
          break;
        }
        if (!reader.has(name)) {
          toPrefetch.add(name);
        }
        batch.push(item);
        at += 1;
      }
      if (toPrefetch.size > 0) {
        // oxlint-disable-next-line no-await-in-loop -- bounded batch prefetch
        await reader.prefetch([...toPrefetch]);
      }
      for (const item of batch) {
        // oxlint-disable-next-line no-await-in-loop -- prefetched above in fixed order
        await visit(item);
      }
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
      const next: Edge[] = [];
      // oxlint-disable-next-line no-await-in-loop -- level-by-level BFS
      await visitBatched(
        level,
        ({ name }) => name,
        async (edge) => {
          const resolved = await resolveEdge(edge, next, peers, optional);
          link(edge, resolved.version);
        }
      );
      level = byName(next);
      continue;
    }
    if (peers.length === 0) {
      break;
    }
    const groups = new Map<string, Edge[]>();
    for (const edge of byName(peers.splice(0))) {
      const list = groups.get(edge.name) ?? [];
      list.push(edge);
      groups.set(edge.name, list);
    }
    const next: Edge[] = [];
    // oxlint-disable-next-line no-await-in-loop -- peer wave BFS
    await visitBatched(
      [...groups.entries()],
      ([name]) => name,
      async ([name, group]) => {
        await resolvePeerGroup(name, group, next, peers, optional);
      }
    );
    level = byName(next);
  }

  for (const edge of optional) {
    const present = inGraph(edge);
    if (present !== undefined) {
      link(edge, present.version);
    }
  }

  unifyCopies(direct, packages, copies, linked, reader.tagged, matcher);
  verifyGraph(requested, direct, packages, linked, matcher);

  return {
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: Object.fromEntries(
        Object.entries(requested).toSorted(([a], [b]) => byCode(a, b))
      ),
      direct,
      entries,
      packages: Object.fromEntries(packages),
    },
    peerNotes: [
      ...kitPeerNotes(packages, releases, matcher),
      ...loweredDirectNotes(
        requested,
        direct,
        initialDirect,
        packages,
        linked,
        reader.tagged,
        matcher
      ),
    ],
  };
};

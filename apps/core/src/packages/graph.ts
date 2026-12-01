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
import validRange from "semver/ranges/valid";

import {
  carriedKitRelease,
  kitPeerNotes,
  kitPeerRank,
  preferKitRelease,
} from "./kit-peers.ts";
import { createMetadataReader } from "./metadata.ts";
import type {
  MetadataReader,
  MetadataSource,
  PackageMeta,
  ParedRelease,
} from "./metadata.ts";

// Flat-first convergent npm dependency graph resolver producing a closed
// `GraspLock` via connect. Direct requests and required peers share one hard
// cluster per package name; regular dependencies join an existing compatible
// cluster and split only when genuinely disjoint. Non-kit peer conflicts and
// parent-child peer splits fail with `package.conflict`; kit-provided packages
// (`kitPeerPackages`) follow `kit-peers.ts`.

const platformScope = "@grasp-os/";
const maxPasses = 8;
const emptyMap: Record<string, string> = {};
const emptyArr: readonly string[] = [];

interface Edge {
  name: string;
  range: string;
  from?: LockedPackage;
  peer: boolean;
  optional: boolean;
}

interface Requirement {
  from: string;
  range: string;
  hard: boolean;
}

interface Cluster {
  meta: PackageMeta;
  release: ParedRelease;
  reqs: Requirement[];
  hard: boolean;
  kitLenient: boolean;
}

interface PriorHint {
  hard?: string;
  kitLenient: boolean;
  versions: readonly string[];
}

interface PassResult {
  direct: Record<string, string>;
  packages: Record<string, LockedPackage>;
  releases: Map<string, ParedRelease>;
  clusters: Map<string, Cluster[]>;
  optionals: Edge[];
  changed: Set<string>;
}

const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);
const fromOf = (edge: Edge): string =>
  edge.from ? packageKey(edge.from) : "the source";
const sorted = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(record).toSorted(([a], [b]) => byCode(a, b))
  );

const registryRange = (edge: Edge): Edge => {
  if (validRange(edge.range) === null || edge.name.startsWith(platformScope)) {
    throw packageErrors.create("package.unsupported_source", {
      package: fromOf(edge),
      dependency: edge.name,
      spec: edge.range.slice(0, 128),
    });
  }
  return edge;
};

const edgesOf = (release: ParedRelease, from: LockedPackage): Edge[] => {
  const out = new Map<string, Edge>();
  const add = (
    ranges: Record<string, string>,
    peer: boolean,
    optional: (name: string) => boolean
  ) => {
    for (const [name, range] of Object.entries(ranges)) {
      out.set(name, { name, range, from, peer, optional: optional(name) });
    }
  };
  add(release.peerDependencies, true, (name) =>
    release.optionalPeers.includes(name)
  );
  add(release.dependencies, false, () => false);
  add(release.optionalDependencies, false, () => true);
  return [...out.values()].map((edge) =>
    edge.optional ? edge : registryRange(edge)
  );
};

const sortEdges = (edges: Edge[], meets: MetadataReader["meets"]): Edge[] =>
  edges.toSorted(
    (a, b) =>
      byCode(a.name, b.name) ||
      kitPeerRank(a.name, a.range, a.peer, meets) -
        kitPeerRank(b.name, b.range, b.peer, meets) ||
      byCode(fromOf(a), fromOf(b)) ||
      byCode(a.range, b.range)
  );

const seedRelease = (
  reader: MetadataReader,
  pkg: PackageMeta,
  name: string,
  range: string,
  hints: readonly string[]
): ParedRelease => {
  const hint = hints.find((version) => reader.meets(version, range));
  const chosen =
    (hint === undefined
      ? undefined
      : pkg.usable.find((release) => release.version === hint)) ??
    reader.pickFor(pkg, [range]);
  if (!chosen) {
    throw packageErrors.create("package.unresolvable", {
      package: name,
      range: range.slice(0, 128),
    });
  }
  return chosen;
};

const joinCluster = (
  reader: MetadataReader,
  cluster: Cluster,
  req: Requirement,
  changed: Set<string>,
  name: string
): ParedRelease | undefined => {
  const next = reader.meets(cluster.release.version, req.range)
    ? cluster.release
    : reader.pickFor(cluster.meta, [
        ...cluster.reqs.map((existing) => existing.range),
        req.range,
      ]);
  if (!next) {
    return undefined;
  }
  if (next !== cluster.release) {
    cluster.release = next;
    changed.add(name);
  }
  cluster.reqs.push(req);
  return next;
};

const placeHard = (
  reader: MetadataReader,
  pkg: PackageMeta,
  edge: Edge,
  list: Cluster[],
  req: Requirement,
  prior: PriorHint | undefined,
  changed: Set<string>
): ParedRelease => {
  const target = list.find((cluster) => cluster.hard);
  if (!target) {
    const carried = edge.peer
      ? carriedKitRelease(
          pkg,
          edge.name,
          edge.range,
          prior?.hard,
          prior?.kitLenient === true,
          reader.meets
        )
      : undefined;
    if (carried) {
      list.unshift({
        meta: pkg,
        release: carried,
        reqs: [],
        hard: true,
        kitLenient: true,
      });
      return carried;
    }
    for (const cluster of list) {
      const hit = joinCluster(reader, cluster, req, changed, edge.name);
      if (hit) {
        cluster.hard = true;
        return hit;
      }
    }
    const release = seedRelease(
      reader,
      pkg,
      edge.name,
      edge.range,
      prior?.versions ?? emptyArr
    );
    list.unshift({
      meta: pkg,
      release,
      reqs: [req],
      hard: true,
      kitLenient: false,
    });
    return release;
  }

  const hit = joinCluster(reader, target, req, changed, edge.name);
  if (hit) {
    return hit;
  }
  const hardReqs = target.reqs.filter((existing) => existing.hard);
  const hardOnly = reader.pickFor(pkg, [
    ...hardReqs.map((existing) => existing.range),
    edge.range,
  ]);
  if (hardOnly) {
    target.release = hardOnly;
    target.reqs = [...hardReqs, req];
    changed.add(edge.name);
    return hardOnly;
  }

  if (kitPeerPackages.has(edge.name) && edge.peer) {
    const kitPick = preferKitRelease(
      pkg,
      edge.name,
      edge.range,
      target.reqs,
      reader
    );
    if (kitPick) {
      target.release = kitPick;
      target.reqs = [req];
      target.kitLenient = true;
      changed.add(edge.name);
    }
    return target.release;
  }

  if (!reader.pickFor(pkg, [edge.range])) {
    throw packageErrors.create("package.unresolvable", {
      package: edge.name,
      range: edge.range.slice(0, 128),
    });
  }
  throw packageErrors.create("package.conflict", {
    dependency: edge.name,
    requirements: [
      ...hardReqs.map(({ from, range }) => ({ package: from, range })),
      { package: req.from, range: edge.range },
    ],
  });
};

const placeEdge = (
  reader: MetadataReader,
  pkg: PackageMeta,
  edge: Edge,
  clusters: Map<string, Cluster[]>,
  prev: ReadonlyMap<string, PriorHint>,
  changed: Set<string>
): ParedRelease => {
  const list = clusters.get(edge.name) ?? [];
  clusters.set(edge.name, list);
  const req: Requirement = {
    from: fromOf(edge),
    range: edge.range,
    hard: edge.from === undefined || edge.peer,
  };
  const prior = prev.get(edge.name);
  if (req.hard) {
    return placeHard(reader, pkg, edge, list, req, prior, changed);
  }
  const reservedHard = prior?.hard;
  for (const cluster of list) {
    if (
      reservedHard !== undefined &&
      (cluster.hard || cluster.release.version === reservedHard) &&
      !reader.meets(reservedHard, edge.range)
    ) {
      continue;
    }
    const hit = joinCluster(reader, cluster, req, changed, edge.name);
    if (hit) {
      return hit;
    }
  }
  const release = seedRelease(
    reader,
    pkg,
    edge.name,
    edge.range,
    prior?.versions ?? emptyArr
  );
  list.push({
    meta: pkg,
    release,
    reqs: [req],
    hard: false,
    kitLenient: false,
  });
  return release;
};

const runPass = async (
  reader: MetadataReader,
  rootEdges: Edge[],
  prev: ReadonlyMap<string, PriorHint>
): Promise<PassResult> => {
  const direct: Record<string, string> = {};
  const packages: Record<string, LockedPackage> = {};
  const releases = new Map<string, ParedRelease>();
  const clusters = new Map<string, Cluster[]>();
  const peers: Edge[] = [];
  const optionals: Edge[] = [];
  const changed = new Set<string>();

  let level = rootEdges;
  for (;;) {
    if (level.length === 0) {
      level = sortEdges(peers.splice(0), reader.meets);
    }
    if (level.length === 0) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- level-by-level BFS prefetch
    await reader.prefetch(level.map((edge) => edge.name));
    const next: Edge[] = [];
    for (const edge of level) {
      // oxlint-disable-next-line no-await-in-loop -- prefetched above
      const meta = await reader.read(edge.name);
      const chosen = placeEdge(reader, meta, edge, clusters, prev, changed);
      const key = `${edge.name}@${chosen.version}`;
      if (edge.from) {
        edge.from.dependencies[edge.name] = chosen.version;
      } else {
        direct[edge.name] = chosen.version;
      }
      if (!Object.hasOwn(packages, key)) {
        if (Object.keys(packages).length >= dependencyMaxPackages) {
          throw packageErrors.create("package.quota", {
            limit: dependencyMaxPackages,
          });
        }
        const entry: LockedPackage = {
          name: edge.name,
          version: chosen.version,
          integrity: chosen.integrity,
          license: chosen.license,
          publishedAt: chosen.publishedAt,
          dependencies: {},
        };
        packages[key] = entry;
        releases.set(key, chosen);
        for (const out of edgesOf(chosen, entry)) {
          if (out.optional) {
            optionals.push(out);
          } else if (out.peer) {
            peers.push(out);
          } else {
            next.push(out);
          }
        }
      }
    }
    level = sortEdges(next, reader.meets);
  }

  for (const [name, prior] of prev) {
    if (prior.hard === undefined) {
      continue;
    }
    const list = clusters.get(name);
    if (!list) {
      continue;
    }
    const hardCluster = list.find((cluster) => cluster.hard);
    if (
      (hardCluster === undefined && list.length > 1) ||
      (hardCluster?.kitLenient === true && hardCluster.reqs.length === 0)
    ) {
      changed.add(name);
    }
  }

  return { direct, packages, releases, clusters, optionals, changed };
};

const checkPeerSplits = (
  packages: Record<string, LockedPackage>,
  releases: ReadonlyMap<string, ParedRelease>,
  clusters: ReadonlyMap<string, Cluster[]>
): void => {
  const reaches = (
    start: string,
    peer: string,
    peerVersion: string,
    consumers: Set<string>
  ): string | undefined => {
    const seen = new Set([start]);
    for (const stack = [start]; stack.length > 0;) {
      const current = stack.pop() ?? "";
      for (const [dep, version] of Object.entries(
        packages[current]?.dependencies ?? emptyMap
      )) {
        if (dep === peer) {
          continue;
        }
        const next = `${dep}@${version}`;
        if (consumers.has(next)) {
          return next;
        }
        if (
          !seen.has(next) &&
          packages[next]?.dependencies[peer] !== peerVersion
        ) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    return undefined;
  };

  for (const [peer, list] of [...clusters].toSorted(([a], [b]) =>
    byCode(a, b)
  )) {
    const peerVersion = list.find((cluster) => cluster.hard)?.release.version;
    if (
      kitPeerPackages.has(peer) ||
      list.length < 2 ||
      peerVersion === undefined
    ) {
      continue;
    }
    const consumers = new Set(
      [...releases]
        .filter(
          ([, release]) =>
            Object.hasOwn(release.peerDependencies, peer) &&
            !release.optionalPeers.includes(peer) &&
            !Object.hasOwn(release.dependencies, peer) &&
            !Object.hasOwn(release.optionalDependencies, peer)
        )
        .map(([key]) => key)
    );
    if (consumers.size === 0) {
      continue;
    }
    for (const parentKey of Object.keys(packages).toSorted(byCode)) {
      const parentVersion = packages[parentKey]?.dependencies[peer];
      if (parentVersion === undefined || parentVersion === peerVersion) {
        continue;
      }
      const child = reaches(parentKey, peer, peerVersion, consumers);
      if (child !== undefined) {
        throw packageErrors.create("package.conflict", {
          dependency: peer,
          parent: parentKey,
          parentVersion,
          child,
          childVersion: peerVersion,
        });
      }
    }
  }
};

const stateKeyOf = (clusters: ReadonlyMap<string, Cluster[]>): string =>
  [...clusters]
    .toSorted(([a], [b]) => byCode(a, b))
    .map(
      ([name, list]) =>
        `${name}:${list.map((cluster) => `${cluster.hard ? "h" : ""}${cluster.release.version}`).join(",")}`
    )
    .join("\n");

const nextHintsOf = (
  clusters: ReadonlyMap<string, Cluster[]>
): Map<string, PriorHint> => {
  const next = new Map<string, PriorHint>();
  for (const [name, list] of clusters) {
    const hardCluster = list.find((cluster) => cluster.hard);
    if (hardCluster?.kitLenient === true && hardCluster.reqs.length === 0) {
      continue;
    }
    next.set(name, {
      hard: hardCluster?.release.version,
      kitLenient: hardCluster?.kitLenient === true,
      versions: [
        ...(hardCluster ? [hardCluster.release.version] : []),
        ...list
          .filter((cluster) => cluster !== hardCluster)
          .map((cluster) => cluster.release.version),
      ],
    });
  }
  return next;
};

/** Resolves `requested` into a closed `GraspLock` plus any kit-peer notes for the agent. */
export const resolveGraph = async (
  env: { CONNECT: MetadataSource },
  requested: Record<string, string>,
  entries: string[]
): Promise<{ lock: GraspLock; peerNotes: KitPeerNote[] }> => {
  const reader = createMetadataReader(
    env.CONNECT,
    Date.now() - packageMaturityMs
  );
  const rootEdges = sortEdges(
    Object.entries(requested).map(([name, range]) =>
      registryRange({ name, range, peer: false, optional: false })
    ),
    reader.meets
  );
  if (rootEdges.length > dependencyMaxPackages) {
    throw packageErrors.create("package.quota", {
      limit: dependencyMaxPackages,
    });
  }

  const seenStates = new Set<string>();
  let prev = new Map<string, PriorHint>();
  for (let pass = 0; ; pass += 1) {
    // oxlint-disable-next-line no-await-in-loop -- bounded by maxPasses
    const res = await runPass(reader, rootEdges, prev);
    for (const edge of res.optionals) {
      const target = res.clusters
        .get(edge.name)
        ?.find((cluster) => cluster.hard);
      if (
        edge.peer &&
        target &&
        validRange(edge.range) !== null &&
        !reader.meets(target.release.version, edge.range)
      ) {
        joinCluster(
          reader,
          target,
          { from: fromOf(edge), range: edge.range, hard: false },
          res.changed,
          edge.name
        );
      }
    }

    if (res.changed.size === 0) {
      for (const edge of res.optionals) {
        if (!edge.from || validRange(edge.range) === null) {
          continue;
        }
        const match = res.clusters
          .get(edge.name)
          ?.find((cluster) =>
            reader.meets(cluster.release.version, edge.range)
          );
        if (match) {
          edge.from.dependencies[edge.name] = match.release.version;
        }
      }
      for (const locked of Object.values(res.packages)) {
        locked.dependencies = sorted(locked.dependencies);
      }
      checkPeerSplits(res.packages, res.releases, res.clusters);
      return {
        lock: {
          lockfileVersion: 2,
          registry: npmRegistryOrigin,
          requested: sorted(requested),
          direct: sorted(res.direct),
          entries,
          packages: sorted(res.packages),
        },
        peerNotes: kitPeerNotes(res.packages, res.releases, reader.meets),
      };
    }

    const state = stateKeyOf(res.clusters);
    if (seenStates.has(state) || pass + 1 >= maxPasses) {
      throw packageErrors.create("package.conflict", {
        reason: "oscillating",
        packages: [...res.changed].toSorted(byCode),
      });
    }
    seenStates.add(state);
    prev = nextHintsOf(res.clusters);
  }
};

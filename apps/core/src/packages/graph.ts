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

import { createMetadataReader } from "./metadata.ts";
import type {
  MetadataReader,
  MetadataSource,
  ParedRelease,
} from "./metadata.ts";
import { createRangeMatcher, pickVersion, pickable } from "./pick.ts";
import type { RangeMatcher } from "./pick.ts";

// Bounded single-pass breadth-first dependency resolver: the graph only grows,
// capped at `dependencyMaxPackages` reads and nodes, `resolveMetadataMaxBytes`
// retained metadata bytes, and `resolveMaxRangeTests` semver comparator work,
// followed by one bounded unify pass and post-unify peer verification.

/** The platform's own scope, never an npm package's. */
const platformScope = "@grasp-os/";
/** Label for direct App requests in error details and canonical edge order. */
const rootSource = "the source";

interface Edge {
  name: string;
  range: string;
  from: LockedPackage | undefined;
  peer: boolean;
  optional: boolean;
}

interface GraphState {
  direct: Record<string, string>;
  packages: Map<string, LockedPackage>;
  /** Each name's copies in the graph, highest version first. */
  copies: Map<string, LockedPackage[]>;
  releases: Map<string, ParedRelease>;
  linked: Map<string, Edge[]>;
}

interface WalkContext {
  state: GraphState;
  reader: MetadataReader;
  matcher: RangeMatcher;
  next: Edge[];
  peers: Edge[];
  optional: Edge[];
}

interface ResolvedGraph {
  lock: GraspLock;
  peerNotes: PeerNote[];
}

export interface ResolveMetrics {
  unifyEdgeVisits: number;
}

interface UnifyLiveness {
  alive: Set<string>;
  inCount: Map<string, number>;
  nameOut: Map<string, Set<string>>;
  selfLoop: Set<string>;
}

interface LoweredRecord {
  name: string;
  previous: string;
  resolved: string;
  edges: Edge[];
}

// By code unit, never a locale's collation: the same order everywhere.
const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

const ownOf = (
  record: Record<string, string>,
  name: string
): string | undefined =>
  Object.hasOwn(record, name) ? record[name] : undefined;

const pushTo = <V>(map: Map<string, V[]>, key: string, value: V): void => {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
};

const edgeFrom = (edge: Edge): string =>
  edge.from === undefined ? rootSource : packageKey(edge.from);

const isAlive = (
  edge: Edge,
  packages: ReadonlyMap<string, LockedPackage>
): boolean => edge.from === undefined || packages.has(packageKey(edge.from));

/** The range an edge asks for, or refused if it isn't a registry semver range. */
const registryRange = (edge: Edge, matcher: RangeMatcher): Edge => {
  if (!matcher.valid(edge.range) || edge.name.startsWith(platformScope)) {
    throw packageErrors.create("package.unsupported_source", {
      package: edgeFrom(edge),
      dependency: edge.name,
      spec: edge.range.slice(0, 128),
    });
  }
  return edge;
};

/**
 * The edges `version` brings, one per name, as npm 7+ reads them: peers, then
 * dependencies, then optional dependencies, each list taking a name from those
 * before it. Optional edges never fetch, so only required edges are validated.
 */
const edgesOf = (
  version: ParedRelease,
  from: LockedPackage,
  matcher: RangeMatcher
): Edge[] => {
  const edges = new Map<string, Edge>();
  for (const [name, range] of Object.entries(version.peerDependencies)) {
    edges.set(name, {
      name,
      range,
      from,
      peer: true,
      optional: version.optionalPeers.includes(name),
    });
  }
  for (const [name, range] of Object.entries(version.dependencies)) {
    edges.set(name, { name, range, from, peer: false, optional: false });
  }
  for (const [name, range] of Object.entries(version.optionalDependencies)) {
    edges.set(name, { name, range, from, peer: false, optional: true });
  }
  return [...edges.values()].map((e) =>
    e.optional ? e : registryRange(e, matcher)
  );
};

/** Canonical order so the same set of edges always produces the same graph. */
const byName = (edges: Edge[]): Edge[] =>
  edges.toSorted(
    (a, b) =>
      byCode(a.name, b.name) ||
      byCode(edgeFrom(a), edgeFrom(b)) ||
      byCode(a.range, b.range)
  );

const link = (state: GraphState, edge: Edge, version: string): void => {
  if (edge.from === undefined) {
    state.direct[edge.name] = version;
  } else {
    edge.from.dependencies[edge.name] = version;
  }
  pushTo(state.linked, edge.name, edge);
};

/**
 * Picks a copy already in the graph: the App's own direct copy first (forced
 * when `alwaysDirect` is true for kit-provided peers), else the highest match.
 */
const pickInGraph = (
  state: GraphState,
  name: string,
  fits: (version: string) => boolean,
  alwaysDirect = false
): LockedPackage | undefined => {
  const named = state.copies.get(name) ?? [];
  const directVer = ownOf(state.direct, name);
  const own =
    directVer === undefined
      ? undefined
      : named.find((e) => e.version === directVer);
  if (own !== undefined && (alwaysDirect || fits(own.version))) {
    return own;
  }
  return named.find((e) => fits(e.version));
};

/**
 * Adds `name@chosen.version` once and queues its outgoing edges: the graph
 * only grows up to `dependencyMaxPackages`, so walking always ends.
 */
const addPackage = (
  ctx: WalkContext,
  name: string,
  chosen: ParedRelease
): LockedPackage => {
  const { state, matcher } = ctx;
  const key = `${name}@${chosen.version}`;
  const existing = state.packages.get(key);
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
  state.packages.set(key, entry);
  state.releases.set(key, chosen);
  state.copies.set(
    name,
    [...(state.copies.get(name) ?? []), entry].toSorted((a, b) =>
      rcompare(a.version, b.version)
    )
  );
  if (state.packages.size > dependencyMaxPackages) {
    throw packageErrors.create("package.quota", {
      limit: dependencyMaxPackages,
    });
  }
  for (const out of edgesOf(chosen, entry, matcher)) {
    if (out.optional) {
      ctx.optional.push(out);
    } else if (out.peer) {
      ctx.peers.push(out);
    } else {
      ctx.next.push(out);
    }
  }
  return entry;
};

const resolveEdge = async (
  ctx: WalkContext,
  edge: Edge,
  wave: readonly string[]
): Promise<LockedPackage> => {
  const found = pickInGraph(
    ctx.state,
    edge.name,
    (v) => ctx.matcher.meets(v, edge.range),
    edge.peer && kitPeerPackages.has(edge.name)
  );
  if (found !== undefined) {
    return found;
  }
  const chosen = pickVersion(
    await ctx.reader.read(edge.name, wave),
    [edge.range],
    ctx.matcher
  );
  if (chosen === undefined) {
    throw packageErrors.create("package.unresolvable", {
      package: edge.name,
      range: edge.range.slice(0, 128),
    });
  }
  return addPackage(ctx, edge.name, chosen);
};

/**
 * Resolves a wave's peers for one name together when multiple non-kit ranges
 * meet, falling back to per-edge resolution if no single release fits them all.
 */
const resolvePeerGroup = async (
  ctx: WalkContext,
  name: string,
  group: readonly Edge[],
  wave: readonly string[]
): Promise<void> => {
  if (!kitPeerPackages.has(name)) {
    const ranges = [...new Set(group.map((e) => e.range))];
    if (ranges.length > 1) {
      let resolved = pickInGraph(ctx.state, name, (v) =>
        ranges.every((range) => ctx.matcher.meets(v, range))
      );
      if (resolved === undefined) {
        const chosen = pickVersion(
          await ctx.reader.read(name, wave),
          ranges,
          ctx.matcher
        );
        if (chosen !== undefined) {
          resolved = addPackage(ctx, name, chosen);
        }
      }
      if (resolved !== undefined) {
        for (const edge of group) {
          link(ctx.state, edge, resolved.version);
        }
        return;
      }
    }
  }
  for (const edge of group) {
    // oxlint-disable-next-line no-await-in-loop -- read ahead in `read()`
    const resolved = await resolveEdge(ctx, edge, wave);
    link(ctx.state, edge, resolved.version);
  }
};

/** Step 1: level-by-level BFS over regular deps, then peer waves, then optionals. */
const walkGraph = async (
  requested: Record<string, string>,
  reader: MetadataReader,
  matcher: RangeMatcher
): Promise<GraphState> => {
  const state: GraphState = {
    direct: {},
    packages: new Map(),
    copies: new Map(),
    releases: new Map(),
    linked: new Map(),
  };
  const ctx: WalkContext = {
    state,
    reader,
    matcher,
    next: [],
    peers: [],
    optional: [],
  };
  let level = byName(
    Object.entries(requested).map(([name, range]) =>
      registryRange(
        { name, range, from: undefined, peer: false, optional: false },
        matcher
      )
    )
  );

  for (;;) {
    if (level.length > 0) {
      const wave = [...new Set(level.map((e) => e.name))];
      ctx.next = [];
      for (const edge of level) {
        // oxlint-disable-next-line no-await-in-loop -- canonical BFS with read-ahead
        const resolved = await resolveEdge(ctx, edge, wave);
        link(state, edge, resolved.version);
      }
      level = byName(ctx.next);
      continue;
    }
    if (ctx.peers.length === 0) {
      break;
    }
    const groups = new Map<string, Edge[]>();
    for (const edge of byName(ctx.peers.splice(0))) {
      pushTo(groups, edge.name, edge);
    }
    const wave = [...groups.keys()];
    ctx.next = [];
    for (const [name, group] of groups) {
      // oxlint-disable-next-line no-await-in-loop -- canonical peer wave with read-ahead
      await resolvePeerGroup(ctx, name, group, wave);
    }
    level = byName(ctx.next);
  }

  for (const edge of ctx.optional) {
    const present = pickInGraph(
      state,
      edge.name,
      (v) => matcher.meets(v, edge.range),
      edge.peer && kitPeerPackages.has(edge.name)
    );
    if (present !== undefined) {
      link(state, edge, present.version);
    }
  }
  return state;
};

/**
 * Builds initial package liveness, non-self incoming edge counts, and the
 * name-level dependency graph in one linear pass (`D + E` edge visits).
 */
const buildLiveness = (
  state: GraphState,
  visit: (count: number) => void
): UnifyLiveness => {
  const alive = new Set<string>(state.packages.keys());
  const inCount = new Map<string, number>();
  const nameOut = new Map<string, Set<string>>();
  const selfLoop = new Set<string>();

  for (const [name, ver] of Object.entries(state.direct)) {
    visit(1);
    const key = `${name}@${ver}`;
    inCount.set(key, (inCount.get(key) ?? 0) + 1);
  }
  for (const [fromKey, pkg] of state.packages) {
    for (const [dep, ver] of Object.entries(pkg.dependencies)) {
      visit(1);
      const toKey = `${dep}@${ver}`;
      if (toKey !== fromKey) {
        inCount.set(toKey, (inCount.get(toKey) ?? 0) + 1);
      }
      if (dep === pkg.name) {
        selfLoop.add(pkg.name);
      } else {
        let outs = nameOut.get(pkg.name);
        if (outs === undefined) {
          outs = new Set();
          nameOut.set(pkg.name, outs);
        }
        outs.add(dep);
      }
    }
  }
  return { alive, inCount, nameOut, selfLoop };
};

/**
 * Iterative Tarjan's SCC over package names in topological order (parents
 * before children), visiting each deduplicated name edge once (`<= E`).
 */
const topologicalSccs = (
  names: readonly string[],
  nameOut: ReadonlyMap<string, ReadonlySet<string>>,
  visit: (count: number) => void
): string[][] => {
  const indexOf = new Map<string, number>();
  const lowOf = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];
  let nextIndex = 0;

  const neighborsOf = (name: string): string[] => {
    const outs = nameOut.get(name);
    return outs === undefined ? [] : [...outs].toSorted(byCode);
  };

  for (const root of names) {
    if (indexOf.has(root)) {
      continue;
    }
    const frames: { node: string; neighbors: string[]; cursor: number }[] = [
      { node: root, neighbors: neighborsOf(root), cursor: 0 },
    ];
    indexOf.set(root, nextIndex);
    lowOf.set(root, nextIndex);
    nextIndex += 1;
    tarjanStack.push(root);
    onStack.add(root);

    while (frames.length > 0) {
      const top = frames.at(-1);
      if (top === undefined) {
        break;
      }
      const next = top.neighbors[top.cursor];
      if (next !== undefined) {
        top.cursor += 1;
        visit(1);
        const nextIdx = indexOf.get(next);
        if (nextIdx === undefined) {
          indexOf.set(next, nextIndex);
          lowOf.set(next, nextIndex);
          nextIndex += 1;
          tarjanStack.push(next);
          onStack.add(next);
          frames.push({
            node: next,
            neighbors: neighborsOf(next),
            cursor: 0,
          });
        } else if (onStack.has(next)) {
          lowOf.set(
            top.node,
            Math.min(lowOf.get(top.node) ?? nextIdx, nextIdx)
          );
        }
        continue;
      }
      frames.pop();
      const nodeLow = lowOf.get(top.node) ?? 0;
      const parent = frames.at(-1);
      if (parent !== undefined) {
        lowOf.set(
          parent.node,
          Math.min(lowOf.get(parent.node) ?? nodeLow, nodeLow)
        );
      }
      if (nodeLow === indexOf.get(top.node)) {
        const component: string[] = [];
        for (;;) {
          const member = tarjanStack.pop();
          if (member === undefined) {
            break;
          }
          onStack.delete(member);
          component.push(member);
          if (member === top.node) {
            break;
          }
        }
        sccs.push(component.toSorted(byCode));
      }
    }
  }
  return sccs.toReversed();
};

/** Removes `seeds` and cascades to any alive package whose `inCount` reaches 0. */
const killCopies = (
  state: GraphState,
  liveness: UnifyLiveness,
  seeds: readonly string[],
  visit: (count: number) => void
): void => {
  const queue = [...seeds];
  while (queue.length > 0) {
    const key = queue.pop();
    if (key === undefined || !liveness.alive.has(key)) {
      continue;
    }
    liveness.alive.delete(key);
    const pkg = state.packages.get(key);
    if (pkg === undefined) {
      continue;
    }
    for (const [dep, ver] of Object.entries(pkg.dependencies)) {
      visit(1);
      const target = `${dep}@${ver}`;
      if (target !== key && liveness.alive.has(target)) {
        const next = (liveness.inCount.get(target) ?? 0) - 1;
        liveness.inCount.set(target, next);
        if (next <= 0) {
          queue.push(target);
        }
      }
    }
  }
};

/**
 * Kills copies inside a cyclic name SCC that are no longer reachable from
 * `direct` or from alive packages outside `sccSet`.
 */
const pruneCyclicScc = (
  state: GraphState,
  liveness: UnifyLiveness,
  scc: readonly string[],
  sccSet: ReadonlySet<string>,
  visit: (count: number) => void
): void => {
  const reached = new Set<string>();
  const queue: string[] = [];
  const seed = (key: string): void => {
    if (liveness.alive.has(key) && !reached.has(key)) {
      reached.add(key);
      queue.push(key);
    }
  };

  for (const name of scc) {
    for (const edge of state.linked.get(name) ?? []) {
      visit(1);
      if (edge.from === undefined) {
        const directVer = ownOf(state.direct, name);
        if (directVer !== undefined) {
          seed(`${name}@${directVer}`);
        }
      } else if (
        !sccSet.has(edge.from.name) &&
        liveness.alive.has(packageKey(edge.from))
      ) {
        const ver = ownOf(edge.from.dependencies, name);
        if (ver !== undefined) {
          seed(`${name}@${ver}`);
        }
      }
    }
  }

  while (queue.length > 0) {
    const key = queue.pop();
    const pkg = key === undefined ? undefined : state.packages.get(key);
    if (pkg === undefined) {
      continue;
    }
    for (const [dep, ver] of Object.entries(pkg.dependencies)) {
      visit(1);
      if (sccSet.has(dep)) {
        seed(`${dep}@${ver}`);
      }
    }
  }

  const dead: string[] = [];
  for (const name of scc) {
    for (const copy of state.copies.get(name) ?? []) {
      const key = packageKey(copy);
      if (liveness.alive.has(key) && !reached.has(key)) {
        dead.push(key);
      }
    }
  }
  if (dead.length > 0) {
    killCopies(state, liveness, dead, visit);
  }
};

const adjustInCount = (
  inCount: Map<string, number>,
  key: string,
  delta: number
): void => {
  inCount.set(key, (inCount.get(key) ?? 0) + delta);
};

const redirectEdges = (
  liveness: UnifyLiveness,
  edges: readonly Edge[],
  name: string,
  winner: LockedPackage,
  visit: (count: number) => void
): void => {
  const winnerKey = packageKey(winner);
  for (const edge of edges) {
    visit(1);
    if (edge.from === undefined) {
      continue;
    }
    const prevVer = ownOf(edge.from.dependencies, name);
    if (prevVer === undefined || prevVer === winner.version) {
      continue;
    }
    const fromKey = packageKey(edge.from);
    const prevKey = `${name}@${prevVer}`;
    edge.from.dependencies[name] = winner.version;
    if (fromKey !== prevKey) {
      adjustInCount(liveness.inCount, prevKey, -1);
    }
    if (fromKey !== winnerKey) {
      adjustInCount(liveness.inCount, winnerKey, 1);
    }
  }
};

/** Attempts to unify one non-kit name using only currently alive copies and edges. */
const unifyName = (
  state: GraphState,
  liveness: UnifyLiveness,
  name: string,
  taggedOf: (name: string) => string | undefined,
  matcher: RangeMatcher,
  visit: (count: number) => void
): { unified: boolean; lowered?: LoweredRecord } => {
  const named = state.copies.get(name);
  if (named === undefined || named.length < 2 || kitPeerPackages.has(name)) {
    return { unified: false };
  }
  const aliveCopies = named.filter((c) => liveness.alive.has(packageKey(c)));
  if (aliveCopies.length < 2) {
    return { unified: false };
  }
  const edges: Edge[] = [];
  for (const edge of state.linked.get(name) ?? []) {
    visit(1);
    if (edge.from === undefined || liveness.alive.has(packageKey(edge.from))) {
      edges.push(edge);
    }
  }
  const ranges = [...new Set(edges.map((e) => e.range))];
  const tag = taggedOf(name);
  const winner = aliveCopies.find((c) =>
    ranges.every((range) => pickable(c.version, range, tag, matcher))
  );
  if (winner === undefined) {
    return { unified: false };
  }

  const previous = ownOf(state.direct, name);
  let lowered: LoweredRecord | undefined;
  if (previous !== undefined && previous !== winner.version) {
    state.direct[name] = winner.version;
    adjustInCount(liveness.inCount, packageKey(winner), 1);
    adjustInCount(liveness.inCount, `${name}@${previous}`, -1);
    if (rcompare(winner.version, previous) > 0) {
      lowered = {
        name,
        previous,
        resolved: winner.version,
        edges: edges.filter(
          (e) =>
            e.from !== undefined && !pickable(previous, e.range, tag, matcher)
        ),
      };
    }
  }
  redirectEdges(liveness, edges, name, winner, visit);
  killCopies(
    state,
    liveness,
    aliveCopies.filter((c) => c !== winner).map((c) => packageKey(c)),
    visit
  );
  return lowered === undefined ? { unified: true } : { unified: true, lowered };
};

/**
 * Step 2: collapses any non-kit multi-copy package when one alive copy fits
 * every surviving linked range, in one topological pass over name SCCs with
 * incremental liveness pruning (no fixed-point loop; at most `5E + 3D` edge
 * visits on acyclic graphs and `9E + 5D` with cycles, where `E` is package
 * edges and `D` is direct edges), and emits `lowered` notes.
 */
const unifyCopies = (
  state: GraphState,
  requested: Record<string, string>,
  taggedOf: (name: string) => string | undefined,
  matcher: RangeMatcher,
  metrics?: ResolveMetrics
): PeerNote[] => {
  const hasMultiCopy = [...state.copies.entries()].some(
    ([name, named]) => named.length >= 2 && !kitPeerPackages.has(name)
  );
  if (!hasMultiCopy) {
    return [];
  }

  const visit = (count: number): void => {
    if (metrics !== undefined) {
      metrics.unifyEdgeVisits += count;
    }
  };
  const liveness = buildLiveness(state, visit);
  const sccs = topologicalSccs(
    [...state.copies.keys()].toSorted(byCode),
    liveness.nameOut,
    visit
  );

  let unified = false;
  const lowered: LoweredRecord[] = [];
  for (const scc of sccs) {
    const isCyclic =
      scc.length > 1 || (scc[0] !== undefined && liveness.selfLoop.has(scc[0]));
    const sccSet = isCyclic ? new Set(scc) : undefined;
    if (unified && sccSet !== undefined) {
      pruneCyclicScc(state, liveness, scc, sccSet, visit);
    }
    let sccUnified = false;
    for (const name of scc) {
      const result = unifyName(state, liveness, name, taggedOf, matcher, visit);
      if (result.unified) {
        unified = true;
        sccUnified = true;
      }
      if (result.lowered !== undefined) {
        lowered.push(result.lowered);
      }
    }
    if (sccUnified && sccSet !== undefined) {
      pruneCyclicScc(state, liveness, scc, sccSet, visit);
    }
  }
  if (unified) {
    for (const key of state.packages.keys()) {
      if (!liveness.alive.has(key)) {
        state.packages.delete(key);
      }
    }
  }

  // Each `(from, name)` pair is linked at most once, so blockers need no deduping.
  return lowered
    .toSorted((a, b) => byCode(a.name, b.name))
    .map(({ name, previous, resolved, edges }) => ({
      kind: "lowered",
      package: name,
      requested: (ownOf(requested, name) ?? "").slice(0, 128),
      newest: previous,
      resolved,
      requiredBy: edges
        .flatMap((edge) =>
          edge.from !== undefined && isAlive(edge, state.packages)
            ? [
                {
                  package: packageKey(edge.from),
                  range: edge.range.slice(0, 128),
                },
              ]
            : []
        )
        .toSorted(
          (a, b) => byCode(a.package, b.package) || byCode(a.range, b.range)
        )
        .slice(0, 8),
    }));
};

/**
 * Step 3: refuses with `package.conflict` whenever a surviving required non-kit
 * peer links a copy other than the App's direct one, unless the peering package
 * is not itself directly requested and every package linking it links that copy
 * (npm would nest the peer under such a parent instead of hoisting it).
 */
const verifyGraph = (
  state: GraphState,
  requested: Record<string, string>
): void => {
  // Reverse index built once: `name@version` -> surviving packages that link it.
  const parentsOf = new Map<string, LockedPackage[]>();
  for (const parent of state.packages.values()) {
    for (const [dep, ver] of Object.entries(parent.dependencies)) {
      pushTo(parentsOf, `${dep}@${ver}`, parent);
    }
  }

  for (const name of Object.keys(state.direct).toSorted(byCode)) {
    const directVer = ownOf(state.direct, name);
    if (directVer === undefined || kitPeerPackages.has(name)) {
      continue;
    }
    for (const edge of state.linked.get(name) ?? []) {
      if (
        !edge.peer ||
        edge.optional ||
        edge.from === undefined ||
        !isAlive(edge, state.packages)
      ) {
        continue;
      }
      const chosen = ownOf(edge.from.dependencies, name);
      if (chosen === undefined) {
        throw new Error(
          `Unlinked required peer ${packageKey(edge.from)} -> ${name}`
        );
      }
      if (chosen === directVer) {
        continue;
      }
      const fromKey = packageKey(edge.from);
      const parents = parentsOf.get(fromKey);
      const parentScoped =
        ownOf(state.direct, edge.from.name) !== edge.from.version &&
        parents !== undefined &&
        parents.length > 0 &&
        parents.every((parent) => ownOf(parent.dependencies, name) === chosen);
      if (!parentScoped) {
        throw packageErrors.create("package.conflict", {
          package: name,
          version: directVer,
          needs: [
            {
              by: rootSource,
              range: (ownOf(requested, name) ?? "").slice(0, 128),
            },
            { by: fromKey, range: edge.range.slice(0, 128) },
          ],
        });
      }
    }
  }
};

/** Step 4: reports non-kit packages whose peer range excludes the kit's version. */
const kitPeerNotes = (state: GraphState, matcher: RangeMatcher): PeerNote[] => {
  const notes: PeerNote[] = [];
  for (const key of [...state.packages.keys()].toSorted(byCode)) {
    const locked = state.packages.get(key);
    const rel = state.releases.get(key);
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
      const range = ownOf(rel.peerDependencies, peer);
      if (
        provided !== undefined &&
        range !== undefined &&
        (!rel.optionalPeers.includes(peer) ||
          Object.hasOwn(locked.dependencies, peer)) &&
        matcher.valid(range) &&
        !matcher.meets(provided, range)
      ) {
        notes.push({ kind: "kit", package: key, peer, range, provided });
      }
    }
  }
  return notes;
};

/** Resolves `requested` into one exact graph in a single breadth-first pass. */
export const resolveGraph = async (
  connect: MetadataSource,
  requested: Record<string, string>,
  entries: string[],
  metrics?: ResolveMetrics
): Promise<ResolvedGraph> => {
  const matcher = createRangeMatcher();
  const reader = createMetadataReader(
    connect,
    Date.now() - packageMaturityMs,
    matcher
  );
  let state: GraphState;
  try {
    state = await walkGraph(requested, reader, matcher);
  } finally {
    await reader.drain();
  }
  const lowered = unifyCopies(
    state,
    requested,
    reader.tagged,
    matcher,
    metrics
  );
  verifyGraph(state, requested);

  return {
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: Object.fromEntries(
        Object.entries(requested).toSorted(([a], [b]) => byCode(a, b))
      ),
      direct: state.direct,
      entries,
      packages: Object.fromEntries(state.packages),
    },
    peerNotes: [...kitPeerNotes(state, matcher), ...lowered],
  };
};

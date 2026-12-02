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
  resolveMaxUnifyPasses,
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
// followed by bounded monotone copy unification and post-unify peer verification.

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

export interface UnifyStats {
  passes: number;
  edgeVisits: number;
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

const pruneUnreachable = (
  direct: Record<string, string>,
  packages: Map<string, LockedPackage>,
  stats: UnifyStats
): void => {
  const reachable = new Set<string>();
  const queue = Object.entries(direct).map(([n, v]) => `${n}@${v}`);
  stats.edgeVisits += queue.length;
  while (queue.length > 0) {
    const key = queue.pop();
    if (key === undefined || reachable.has(key) || !packages.has(key)) {
      continue;
    }
    reachable.add(key);
    const deps = Object.entries(packages.get(key)?.dependencies ?? {});
    stats.edgeVisits += deps.length;
    for (const [dep, ver] of deps) {
      queue.push(`${dep}@${ver}`);
    }
  }
  for (const key of packages.keys()) {
    if (!reachable.has(key)) {
      packages.delete(key);
    }
  }
};

/**
 * Step 2: collapses non-kit multi-copy packages when one surviving copy fits
 * every range from packages reachable at pass start, prunes unreachable
 * copies, and repeats while the previous pass removed at least one copy.
 * Monotone (never adds a copy): passes <= min(extra copies, resolveMaxUnifyPasses),
 * each pass O(D + E); reaching the cap stops early without refusing.
 */
const unifyCopies = (
  state: GraphState,
  requested: Record<string, string>,
  taggedOf: (name: string) => string | undefined,
  matcher: RangeMatcher,
  stats: UnifyStats
): PeerNote[] => {
  const names = [...state.copies.entries()]
    .filter(([name, named]) => named.length >= 2 && !kitPeerPackages.has(name))
    .map(([name]) => name)
    .toSorted(byCode);
  if (names.length === 0) {
    return [];
  }

  const lowered: {
    name: string;
    previous: string;
    resolved: string;
    edges: Edge[];
  }[] = [];

  for (let pass = 0; pass < resolveMaxUnifyPasses; pass += 1) {
    const multiCopy: [string, LockedPackage[]][] = [];
    for (const name of names) {
      const alive = (state.copies.get(name) ?? []).filter((c) =>
        state.packages.has(packageKey(c))
      );
      if (alive.length >= 2) {
        multiCopy.push([name, alive]);
      }
    }
    if (multiCopy.length === 0) {
      break;
    }
    stats.passes += 1;
    const before = state.packages.size;
    let unified = false;

    for (const [name, named] of multiCopy) {
      const linked = state.linked.get(name) ?? [];
      stats.edgeVisits += linked.length;
      const edges = linked.filter((e) => isAlive(e, state.packages));
      const ranges = [...new Set(edges.map((e) => e.range))];
      const tag = taggedOf(name);
      const winner = named.find((c) =>
        ranges.every((range) => pickable(c.version, range, tag, matcher))
      );
      if (winner === undefined) {
        continue;
      }
      const previous = ownOf(state.direct, name);
      if (previous !== undefined) {
        state.direct[name] = winner.version;
        if (rcompare(winner.version, previous) > 0) {
          lowered.push({
            name,
            previous,
            resolved: winner.version,
            edges: edges.filter(
              (e) =>
                e.from !== undefined &&
                !pickable(previous, e.range, tag, matcher)
            ),
          });
        }
      }
      stats.edgeVisits += edges.length;
      for (const edge of edges) {
        if (edge.from !== undefined) {
          edge.from.dependencies[name] = winner.version;
        }
      }
      unified = true;
    }

    if (!unified) {
      break;
    }
    pruneUnreachable(state.direct, state.packages, stats);
    if (state.packages.size >= before) {
      break;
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
  stats?: UnifyStats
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
    stats ?? { passes: 0, edgeVisits: 0 }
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

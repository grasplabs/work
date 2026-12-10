import { kitPeerVersions } from "@grasp-os/compiler";
import {
  dependencyMaxPackages,
  npmRegistryOrigin,
  packageKey,
  packageNameSchema,
} from "@grasp-os/shared/dependencies";
import type { PeerNote } from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import {
  definitelyTyped,
  kitPeerPackages,
  kitTyped,
  lockedKey,
  packageErrors,
  packageMaturityMs,
  resolveMaxUnifyPasses,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  PackageTypesLock,
} from "@grasp-os/shared/packages";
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
  /** The package it leads to: an alias's target. */
  name: string;
  /** The name its package imports it by, where an npm alias names another (`npm:<name>@<range>`). */
  alias?: string;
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
  /** How many of `packages` its walk didn't add, which its quota doesn't count: the code's, for a walk of types (`typesGraph`). */
  given: number;
}

interface WalkContext {
  state: GraphState;
  reader: MetadataReader;
  matcher: RangeMatcher;
  next: Edge[];
  peers: Edge[];
  optional: Edge[];
}

/** An approved graph's types-only part (`PackageTypesLock`). */
type TypesPart = PackageTypesLock;

interface ResolvedGraph {
  lock: GraspLock;
  peerNotes: PeerNote[];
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

/**
 * The edge to `spec` under `name`, as npm reads a dependency: an npm
 * alias (`npm:<target>@<range>`) leads to its target by its range, under
 * `name`; anything else is the range of `name` itself. An alias with no
 * range (`npm:<target>`, `npm:<target>@`) is no range, refused as any
 * other spec is (`registryRange`), never read as any version: what is
 * installed stays said in the lock's request.
 */
const edgeOf = (
  name: string,
  spec: string,
  from: LockedPackage | undefined,
  peer: boolean,
  optional: boolean
): Edge => {
  const at = spec.startsWith("npm:") ? spec.indexOf("@", 5) : -1;
  const ranged = at !== -1 && at + 1 < spec.length;
  const target = ranged ? spec.slice(4, at) : undefined;
  const range = ranged ? spec.slice(at + 1) : spec;
  return target === undefined || target === name
    ? { name, range, from, peer, optional }
    : { name: target, alias: name, range, from, peer, optional };
};

/** The name an edge's package imports it by. */
const localOf = (edge: Edge): string => edge.alias ?? edge.name;

/** What a lock records for `edge` resolved to `version` (`lockedEdgeSchema`): an alias with its target. */
const lockedOf = (edge: Edge, version: string): string =>
  edge.alias === undefined ? version : `${edge.name}@${version}`;

/** The version `direct` gives `name` itself, never an alias of another package. */
const directVersion = (
  direct: Record<string, string>,
  name: string
): string | undefined => {
  const version = ownOf(direct, name);
  return version?.includes("@") === true ? undefined : version;
};

const isAlive = (
  edge: Edge,
  packages: ReadonlyMap<string, LockedPackage>
): boolean => edge.from === undefined || packages.has(packageKey(edge.from));

/**
 * The range an edge asks for, or refused if it isn't a registry semver
 * range, of an npm package (an alias's target too) outside the
 * platform's scope.
 */
const registryRange = (edge: Edge, matcher: RangeMatcher): Edge => {
  if (
    !matcher.valid(edge.range) ||
    edge.name.startsWith(platformScope) ||
    localOf(edge).startsWith(platformScope) ||
    (edge.alias !== undefined &&
      !packageNameSchema.safeParse(edge.name).success)
  ) {
    throw packageErrors.create("package.unsupported_source", {
      package: edgeFrom(edge),
      dependency: localOf(edge),
      spec: (edge.alias === undefined
        ? edge.range
        : `npm:${edge.name}@${edge.range}`
      ).slice(0, 128),
    });
  }
  return edge;
};

/**
 * The edge to the types DefinitelyTyped publishes for `version` of `name`,
 * a package the App asks for (`definitelyTyped`), of its major version as
 * DefinitelyTyped numbers them (its minor too below 1.0), when it names
 * no types of its own: none for the kit's packages, whose types the kit
 * has, or for a package of `@types` itself.
 */
const typesEdge = (version: ParedRelease, name: string): Edge | undefined => {
  if (version.typed || kitTyped(name) || name.startsWith("@types/")) {
    return undefined;
  }
  const [major = "0", minor = "0"] = version.version.split(".");
  return {
    name: definitelyTyped(name),
    range: major === "0" ? `~0.${minor}.0` : `^${major}.0.0`,
    from: undefined,
    peer: false,
    optional: false,
  };
};

/**
 * The edges `version` brings, one per name, as npm 7+ reads them: peers, then
 * dependencies, then optional dependencies, each list taking a name from those
 * before it, a dependency's or an optional one's an npm alias where it names
 * one (`edgeOf`), never a peer's. Optional edges never fetch, so only required
 * edges are validated.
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
    edges.set(name, edgeOf(name, range, from, false, false));
  }
  for (const [name, range] of Object.entries(version.optionalDependencies)) {
    edges.set(name, edgeOf(name, range, from, false, true));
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
      byCode(a.range, b.range) ||
      byCode(localOf(a), localOf(b))
  );

/** Points `edge` at `version` of its package, under the name it is imported by. */
const pointAt = (state: GraphState, edge: Edge, version: string): void => {
  if (edge.from === undefined) {
    state.direct[localOf(edge)] = lockedOf(edge, version);
  } else {
    edge.from.dependencies[localOf(edge)] = lockedOf(edge, version);
  }
};

/** Points `edge` at `version` (`pointAt`), linked under its package's name for unifying its copies. */
const link = (state: GraphState, edge: Edge, version: string): void => {
  pointAt(state, edge, version);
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
  const directVer = directVersion(state.direct, name);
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
  if (state.packages.size - state.given > dependencyMaxPackages) {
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

/**
 * Level-by-level BFS from `start` over `ctx`'s graph, then peer waves, then
 * optionals: step 1, and each walk of step 5.
 */
const walk = async (ctx: WalkContext, start: Edge[]): Promise<void> => {
  const { state, matcher } = ctx;
  let level = byName(start);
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
    // Never fetched, so never refused (`registryRange`): one of or under
    // the platform's scope is left out, as no package of it is the App's.
    if (
      edge.name.startsWith(platformScope) ||
      localOf(edge).startsWith(platformScope)
    ) {
      continue;
    }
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
};

/** A walk of `state`, with nothing queued yet. */
const contextOf = (
  state: GraphState,
  reader: MetadataReader,
  matcher: RangeMatcher
): WalkContext => ({
  state,
  reader,
  matcher,
  next: [],
  peers: [],
  optional: [],
});

/** Step 1: the code graph of what the App asks for (`walk`). */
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
    given: 0,
  };
  await walk(
    contextOf(state, reader, matcher),
    Object.entries(requested).map(([name, spec]) =>
      registryRange(edgeOf(name, spec, undefined, false, false), matcher)
    )
  );
  return state;
};

const pruneUnreachable = (
  direct: Record<string, string>,
  packages: Map<string, LockedPackage>
): void => {
  const reachable = new Set<string>();
  const queue = Object.entries(direct).map(([n, v]) => lockedKey(n, v));
  while (queue.length > 0) {
    const key = queue.pop();
    if (key === undefined || reachable.has(key) || !packages.has(key)) {
      continue;
    }
    reachable.add(key);
    for (const [dep, ver] of Object.entries(
      packages.get(key)?.dependencies ?? {}
    )) {
      queue.push(lockedKey(dep, ver));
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
  matcher: RangeMatcher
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
    const before = state.packages.size;
    let unified = false;

    for (const [name, named] of multiCopy) {
      const edges = (state.linked.get(name) ?? []).filter((e) =>
        isAlive(e, state.packages)
      );
      const ranges = [...new Set(edges.map((e) => e.range))];
      const tag = taggedOf(name);
      const winner = named.find((c) =>
        ranges.every((range) => pickable(c.version, range, tag, matcher))
      );
      if (winner === undefined) {
        continue;
      }
      const previous = directVersion(state.direct, name);
      if (previous !== undefined && rcompare(winner.version, previous) > 0) {
        lowered.push({
          name,
          previous,
          resolved: winner.version,
          edges: edges.filter(
            (e) =>
              e.from !== undefined && !pickable(previous, e.range, tag, matcher)
          ),
        });
      }
      for (const edge of edges) {
        pointAt(state, edge, winner.version);
      }
      unified = true;
    }

    if (!unified) {
      break;
    }
    pruneUnreachable(state.direct, state.packages);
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
      pushTo(parentsOf, lockedKey(dep, ver), parent);
    }
  }

  for (const name of Object.keys(state.direct).toSorted(byCode)) {
    const directVer = directVersion(state.direct, name);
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
        directVersion(state.direct, edge.from.name) !== edge.from.version &&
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

/**
 * A graph to walk one package's types in (step 5): the code graph's
 * packages as they stand after step 3 (its pruned copies gone) and the
 * types-only packages kept so far (`kept`), which its walk may link to and
 * never changes, as only a package a walk adds has its edges walked.
 */
const typesGraph = (
  code: GraphState,
  kept: ReadonlyMap<string, LockedPackage>
): GraphState => {
  const packages = new Map([...code.packages, ...kept]);
  const copies = new Map<string, LockedPackage[]>();
  for (const locked of packages.values()) {
    pushTo(copies, locked.name, locked);
  }
  for (const [name, named] of copies) {
    copies.set(
      name,
      named.toSorted((a, b) => rcompare(a.version, b.version))
    );
  }
  return {
    direct: {},
    packages,
    copies,
    releases: new Map(),
    linked: new Map(),
    given: code.packages.size,
  };
};

/**
 * Why a package's types are left out (`resolveTypes`): what
 * asking again gives the same way, never what may pass next time.
 */
const typesLeftOutFor: ReadonlySet<string> = new Set([
  "package.not_found",
  "package.unresolvable",
  "package.unsupported_source",
  "package.invalid",
  "package.too_large",
  "package.quota",
]);

/** `lock`'s code as a graph to walk its types against (`typesGraph`). */
const codeGraphOf = (lock: GraspLock): GraphState => {
  const copies = new Map<string, LockedPackage[]>();
  for (const locked of Object.values(lock.packages)) {
    pushTo(copies, locked.name, locked);
  }
  return {
    direct: { ...lock.direct },
    packages: new Map(Object.entries(lock.packages)),
    copies,
    releases: new Map(),
    linked: new Map(),
    given: 0,
  };
};

/**
 * Version `version` of package `name` as the registry has it, read
 * through `reader`, the names after it in `wave` read ahead: none where
 * it has none any more, for good.
 */
const releaseOf = async (
  reader: MetadataReader,
  name: string,
  version: string,
  wave: readonly string[]
): Promise<ParedRelease | undefined> => {
  try {
    const { usable } = await reader.read(name, wave);
    return usable.find((release) => release.version === version);
  } catch (error) {
    const why = packageErrors.codeOf(error);
    if (why === undefined || !typesLeftOutFor.has(why)) {
      throw error;
    }
    return undefined;
  }
};

/** Each package's types walked in turn, as `walkTypes` says. */
const typesWalked = async (
  code: GraphState,
  reader: MetadataReader,
  matcher: RangeMatcher
): Promise<TypesPart> => {
  const direct: Record<string, string> = {};
  const kept = new Map<string, LockedPackage>();
  for (const [name, version] of Object.entries(code.direct).toSorted(
    ([a], [b]) => byCode(a, b)
  )) {
    // An alias's code is imported by its own name, which DefinitelyTyped's
    // types for its target never stand for: its target's own types alone.
    const release =
      directVersion(code.direct, name) === undefined
        ? undefined
        : code.releases.get(`${name}@${version}`);
    const edge = release === undefined ? undefined : typesEdge(release, name);
    if (edge !== undefined) {
      const graph = typesGraph(code, kept);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one package's types after another, each against those before
        await walk(contextOf(graph, reader, matcher), [edge]);
        Object.assign(direct, graph.direct);
        for (const [key, locked] of graph.packages) {
          if (!code.packages.has(key)) {
            kept.set(key, locked);
          }
        }
      } catch (error) {
        const why = packageErrors.codeOf(error);
        // Anything else may go another way next time (the registry down,
        // busy): the request fails and is asked again, as the code's would.
        if (why === undefined || !typesLeftOutFor.has(why)) {
          throw error;
        }
        log.warn("packages.types_left_out", {
          package: `${name}@${version}`,
          types: edge.name,
          code: why,
        });
      }
    }
  }
  return { direct, packages: Object.fromEntries(kept) };
};

/**
 * Step 5, for an approved graph, once (core pins it per graph): for each
 * package `lock`'s App asks for that names no types of its own, the types
 * DefinitelyTyped publishes for it (`typesEdge`) and what only they
 * reach, walked against the graph's code, which it may link to and never
 * changes, with bounds of its own (reads, metadata bytes, range tests,
 * the quota). One that can't be had for good (none published, none
 * mature yet, the quota: `typesLeftOutFor`) leaves that package without
 * types; anything that may pass next time (the registry down or busy) is
 * thrown, and nothing is pinned.
 */
export const resolveTypes = async (
  connect: MetadataSource,
  lock: GraspLock
): Promise<TypesPart> => {
  const matcher = createRangeMatcher();
  const reader = createMetadataReader(
    connect,
    Date.now() - packageMaturityMs,
    matcher
  );
  try {
    const code = codeGraphOf(lock);
    // One wave, as a walk's level is: the next ones read while one is
    // taken (`metadataConcurrency`), each charged in this order. An
    // alias's name is no package's, so it is in neither.
    const own = Object.entries(lock.direct).filter(
      ([name]) => directVersion(lock.direct, name) !== undefined
    );
    const wave = own.map(([name]) => name);
    for (const [name, version] of own) {
      // oxlint-disable-next-line no-await-in-loop -- in order, the ones after it read ahead
      const release = await releaseOf(reader, name, version, wave);
      if (release !== undefined) {
        code.releases.set(`${name}@${version}`, release);
      }
    }
    return await typesWalked(code, reader, matcher);
  } finally {
    await reader.drain();
  }
};

/**
 * `types` without the types of each package the App asks for that reach
 * any of `keys` (packages found to be malware), and the types-only
 * packages only they reached: those packages are typed loosely.
 */
export const typesWithout = (
  types: TypesPart,
  found: ReadonlySet<string>
): TypesPart => {
  /** The types-only packages reached from `root`. */
  const reachedFrom = (root: string): string[] => {
    const seen = new Set<string>();
    const queue = [root];
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
      const locked = types.packages[key];
      if (locked !== undefined && !seen.has(key)) {
        seen.add(key);
        queue.push(
          ...Object.entries(locked.dependencies).map(([name, version]) =>
            lockedKey(name, version)
          )
        );
      }
    }
    return [...seen];
  };
  const kept = Object.entries(types.direct)
    .map(([name, version]) => ({
      name,
      version,
      reached: reachedFrom(`${name}@${version}`),
    }))
    .filter(({ reached }) => reached.every((key) => !found.has(key)));
  const reached = new Set(kept.flatMap((root) => root.reached));
  return {
    direct: Object.fromEntries(
      kept.map(({ name, version }) => [name, version])
    ),
    packages: Object.fromEntries(
      Object.entries(types.packages).filter(([key]) => reached.has(key))
    ),
  };
};

/** Resolves `requested` into one exact graph in a single breadth-first pass, and its types-only part (step 5). */
export const resolveGraph = async (
  connect: MetadataSource,
  requested: Record<string, string>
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
  const lowered = unifyCopies(state, requested, reader.tagged, matcher);
  verifyGraph(state, requested);

  return {
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: Object.fromEntries(
        Object.entries(requested).toSorted(([a], [b]) => byCode(a, b))
      ),
      direct: state.direct,
      packages: Object.fromEntries(state.packages),
    },
    peerNotes: [...kitPeerNotes(state, matcher), ...lowered],
  };
};

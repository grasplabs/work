import { actorOf } from "@grasp-os/shared/audit";
import {
  dependencyErrors,
  dependencyMaxFindings,
  dependencyMaxPackages,
  findingGravity,
  npmRegistryOrigin,
  packageKey,
  subjectOfRef,
} from "@grasp-os/shared/dependencies";
import type {
  DependencyFinding,
  DependencyRequest,
} from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import {
  dependencyIntentSchema,
  entryPackage,
  packageErrors,
  packageMaturityMs,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  NpmMetadata,
  NpmVersion,
} from "@grasp-os/shared/packages";
import gte from "semver/functions/gte";
import satisfies from "semver/functions/satisfies";
import maxSatisfying from "semver/ranges/max-satisfying";
import validRange from "semver/ranges/valid";

import type { Acting } from "../auth/identity.ts";
import { latestApprovedLock, refuseMalware } from "./approvals.ts";
import { checkPackages } from "./build.ts";
import { lookalikeFindings } from "./lookalikes.ts";
import { scanPackages, whenFree } from "./malware.ts";
import { propose } from "./requests.ts";
import { builtSubject } from "./subjects.ts";

// Resolving what a source asks for into one exact graph, and proposing it
// for its builder's approval (requests.ts). Every version comes from the
// npm registry's metadata through connect, resolved as npm resolves it:
// its range rules (semver), its preference for the `latest` tag, its
// peers and where its tree has each copy; nothing is fetched or unpacked
// until an approved graph is built (build.ts). What could go wrong, and
// what stops it:
//
// - Sources other than the registry: a range semver can't read (a
//   repository, file, URL, alias or tag) is refused, in the source and in
//   every package's own dependencies (`package.unsupported_source`).
// - A brand-new release, perhaps a compromised one: a version is resolved
//   to only once it has been published for three days, and only with a
//   SHA-512 integrity, which every later fetch is checked against.
// - Someone else's package in the platform's name: the SDK and UI kit are
//   never npm packages, so one in the `@grasp-os/` scope is refused.
// - Known malware: refused before anything is proposed, audited. Every
//   other finding (a lookalike name, an advisory) is shown to the builder.
// - A graph too large to build: fetched and unpacked by its build's own
//   check before it is proposed (`checkPackages`), and refused naming the
//   package to change.

/** Most metadata reads at once: a package's metadata can be tens of MiB in connect's isolate. */
const metadataConcurrency = 2;

/** The platform's own scope, never an npm package's. */
const platformScope = "@grasp-os/";

/** What a package, or the App, asks for of one name. */
interface Edge {
  name: string;
  range: string;
  /** Placed beside the package that asks for it. */
  peer: boolean;
  /** Never installed on its own account. */
  optional: boolean;
}

/** Where a copy may go, as npm's `can-place-dep` answers. */
type Decision = "ok" | "keep" | "replace" | "conflict";

/**
 * A copy of a package where npm's tree has it, or the App's own level (no
 * `entry`). An edge gets the copy npm's lookup finds: in the asking
 * copy's own `node_modules` first, then in each above.
 */
interface Node {
  name: string;
  version: string;
  entry?: LockedPackage;
  edges: Map<string, Edge>;
  children: Map<string, Node>;
  parent?: Node;
  depth: number;
  /** Where npm puts it: `node_modules/a/node_modules/b`. */
  path: string;
}

/** Names and paths in npm's order (`localeCompare`, English). */
const collator = new Intl.Collator("en");
const collate = (a: string, b: string): number => collator.compare(a, b);
const byName = (edges: Iterable<Edge>): Edge[] =>
  [...edges].toSorted((a, b) => collate(a.name, b.name));
const inOrder = (a: Node, b: Node): number =>
  a.depth - b.depth || collate(a.path, b.path);
/**
 * Whether `version` meets `range`, as npm's `dep-valid` reads it: `*` and
 * an empty range take any version, a prerelease too, as `latest` may name
 * one; any other range is semver's, a prerelease only where it names one
 * of the same version.
 */
const meets = (version: string, range: string): boolean =>
  range === "*" || range === "" || satisfies(version, range);
const fits = (copy: Node, edge: Edge): boolean =>
  meets(copy.version, edge.range);
const found = (from: Node | undefined, name: string): Node | undefined =>
  from && (from.children.get(name) ?? found(from.parent, name));
const under = (copy: Node | undefined, at: Node): boolean =>
  copy !== undefined && (copy === at || under(copy.parent, at));
/** The deepest place for `name` from `from`: never inside a package that peers it. */
const nesting = (from: Node, name: string): Node =>
  from.parent && from.edges.get(name)?.peer === true
    ? nesting(from.parent, name)
    : from;

/** The range an edge asks for, or refused if it isn't one. */
const registryRange = (edge: Edge, from: string): Edge => {
  if (validRange(edge.range) === null || edge.name.startsWith(platformScope)) {
    throw packageErrors.create("package.unsupported_source", {
      package: from,
      dependency: edge.name,
      spec: edge.range.slice(0, 128),
    });
  }
  return edge;
};

/**
 * The edges `version` brings, one per name, as npm 7 and later read
 * them: its peers, then its dependencies, then its optional dependencies,
 * each list taking a name from those before it.
 */
const edgesOf = (version: NpmVersion): Map<string, Edge> => {
  const edges = new Map<string, Edge>();
  const add = (
    ranges: Record<string, string>,
    peer: boolean,
    optional: (name: string) => boolean
  ) => {
    for (const [name, range] of Object.entries(ranges)) {
      edges.set(name, { name, range, peer, optional: optional(name) });
    }
  };
  add(version.peerDependencies, true, (name) =>
    version.optionalPeers.includes(name)
  );
  add(version.dependencies, false, () => false);
  add(version.optionalDependencies, false, () => true);
  return edges;
};

/**
 * The exact graph `requested` resolves to, with npm's decisions
 * (`buildIdealTree`) on a tree of copies only this function sees. Copies
 * are taken by depth, then path. An edge no copy it finds meets gets
 * npm's pick, with the peers that go beside it (its peer set); the set
 * goes as high as it fits: it keeps a copy there of its version or one
 * that meets the edge, replaces one when newer and meeting everything
 * using it, else nests. The lock has each `name@version` once, with its
 * shallowest copy's edges, and what the App's edges reach.
 *
 * Where it differs from npm, on purpose:
 * - An optional dependency is never fetched; what only an optional peer
 *   brings is left out, as `--omit=optional` leaves it out.
 * - A peer conflict resolves with a warning, as `--force` does; npm
 *   refuses one with the App's own dependency (`ERESOLVE`).
 * - A tag as what is asked for (`next`) is refused (`registryRange`).
 * - Every copy placed counts towards the cap, a replaced one too, so
 *   resolving always ends, whatever the packages' edges say.
 */
const resolveGraph = async (
  env: Env,
  requested: Record<string, string>,
  entries: string[]
): Promise<GraspLock> => {
  const mature = Date.now() - packageMaturityMs;
  const metadata = new Map<string, Promise<NpmMetadata>>();
  const metadataOf = async (name: string): Promise<NpmMetadata> => {
    const read =
      metadata.get(name) ??
      whenFree(async () => await env.CONNECT.npmMetadata(name));
    metadata.set(name, read);
    return await read;
  };
  const node = (name: string, version: string, edges: Map<string, Edge>) => ({
    name,
    version,
    edges,
    children: new Map<string, Node>(),
    depth: 0,
    path: "",
  });
  /**
   * npm's pick for `range` (npm-pick-manifest, with `before` three days
   * back), not yet placed: among the releases mature with an integrity,
   * the one `latest` names when the range takes it and it isn't
   * deprecated; else the highest the range takes, one not deprecated
   * before one that is.
   */
  const pick = async (name: string, range: string): Promise<Node> => {
    const { versions, latest } = await metadataOf(name);
    const usable = versions.filter(
      ({ integrity, publishedAt }) =>
        integrity !== null &&
        publishedAt !== null &&
        Date.parse(publishedAt) <= mature
    );
    const highest = (among: NpmVersion[]) => {
      const top = maxSatisfying(
        among.map(({ version }) => version),
        range
      );
      return among.find(({ version }) => version === top);
    };
    const tagged = usable.find(({ version }) => version === latest);
    const chosen =
      tagged && !tagged.deprecated && meets(tagged.version, range)
        ? tagged
        : (highest(usable.filter(({ deprecated }) => !deprecated)) ??
          highest(usable));
    if (
      chosen === undefined ||
      chosen.integrity === null ||
      chosen.publishedAt === null
    ) {
      throw packageErrors.create("package.unresolvable", {
        package: name,
        range: range.slice(0, 128),
      });
    }
    const { version, integrity, license, publishedAt } = chosen;
    const entry = { name, version, integrity, license, publishedAt };
    return {
      ...node(name, version, edgesOf(chosen)),
      entry: { ...entry, dependencies: {} },
    };
  };
  const root: Node = node(
    "",
    "",
    new Map(
      Object.entries(requested).map(([name, range]) => [
        name,
        registryRange(
          { name, range, peer: false, optional: false },
          "the source"
        ),
      ])
    )
  );
  /**
   * The copies reached from the App through the edges `follow` takes, by
   * default those that install and the optional ones a copy meets, past
   * none of `skip`.
   */
  const reachable = (
    skip?: Node,
    follow = (copy: Node, edge: Edge) => !edge.optional || fits(copy, edge)
  ): Set<Node> => {
    const reached = new Set([root]);
    for (const at of reached) {
      for (const edge of at.edges.values()) {
        const copy = found(at, edge.name);
        if (copy && copy !== skip && follow(copy, edge)) {
          reached.add(copy);
        }
      }
    }
    return reached;
  };
  /** What is in the tree, until a copy is placed. */
  let tree: Set<Node> | undefined;
  const inTree = (): Set<Node> => (tree ??= reachable());
  const installed = () => reachable(undefined, (_copy, edge) => !edge.optional);
  /** Each edge that finds `copy`, among `from`. */
  const users = (copy: Node, from = inTree()): [Node, Edge][] =>
    [...from].flatMap((at): [Node, Edge][] => {
      const edge = at.edges.get(copy.name);
      return edge &&
        (edge.peer || !edge.optional) &&
        found(at, edge.name) === copy
        ? [[at, edge]]
        : [];
    });
  /** Whether `version` meets every edge to `copy` but from what only it brings. */
  const canReplace = (copy: Node, version: string): boolean =>
    users(copy, reachable(copy, fits)).every(([, edge]) =>
      meets(version, edge.range)
    );
  /**
   * Whether `dep` itself may go at `at` for `edge` (`can-place-dep`): never
   * where it hides a copy something below uses and it doesn't meet; it
   * keeps the copy there of its version, or one that meets the edge,
   * unless newer and meeting everything using it, or older and a peer;
   * at the deepest place it replaces the copy for the package that asked,
   * or, for a peer, one each other user can have nested deeper.
   */
  const check = (
    at: Node,
    dep: Node,
    edge: Edge,
    asking: Node,
    deepest: Node
  ): Decision => {
    const current = at.children.get(dep.name);
    if (current === undefined) {
      const hidden = at === asking ? undefined : found(at.parent, dep.name);
      return hidden &&
        users(hidden).some(
          ([user, use]) =>
            under(user, at) && fits(hidden, use) && !fits(dep, use)
        )
        ? "conflict"
        : "ok";
    }
    if (current.version === dep.version) {
      return "keep";
    }
    const newer = gte(dep.version, current.version);
    if (newer && canReplace(current, dep.version)) {
      return "replace";
    }
    if (fits(current, edge)) {
      return "keep";
    }
    if (edge.peer && !newer && canReplace(current, dep.version)) {
      return "replace";
    }
    const nests = edge.peer
      ? users(current).every(
          ([user, use]) => use === edge || !under(at, nesting(user, dep.name))
        )
      : at === asking;
    return at === deepest && nests ? "replace" : "conflict";
  };
  /** Whether the peers of `dep` in `set` fit beside it at `at`. */
  const peersFit = (
    at: Node,
    dep: Node,
    set: Map<string, Node>,
    asking: Node,
    deepest: Node,
    path: string[]
  ): boolean =>
    [...dep.edges.values()].every((edge) => {
      const peer = set.get(edge.name);
      if (!edge.peer || !peer || path.includes(edge.name)) {
        return true;
      }
      const target = nesting(at, edge.name);
      const below = nesting(deepest, edge.name);
      const decision = check(target, peer, edge, asking, below);
      return (
        decision === "keep" ||
        (decision !== "conflict" &&
          peersFit(target, peer, set, asking, below, [...path, edge.name]))
      );
    });
  /**
   * What `edge` gets with the peers that go beside it (npm's peer set):
   * each for the range `source` asks for it, preferring one that meets
   * the peer's own too, else for the peer's own. An optional peer joins
   * when `source` asks for it or the copy there doesn't meet it, and
   * none that fails.
   */
  const peerSet = async (source: Node, edge: Edge) => {
    const set = new Map<string, Node>();
    const add = async (name: string, range: string, peer?: Edge) => {
      let dep = await pick(name, range);
      if (peer && !fits(dep, peer)) {
        const other = await pick(name, peer.range).catch(() => dep);
        dep = meets(other.version, range) ? other : dep;
      }
      set.set(name, dep);
      for (const next of byName(dep.edges.values())) {
        const own = source.edges.get(next.name);
        const there = found(source, next.name);
        if (
          next.peer &&
          !set.has(next.name) &&
          (own || !next.optional || (there && !fits(there, next)))
        ) {
          // oxlint-disable-next-line no-await-in-loop -- one at a time, as npm
          await add(next.name, own?.range ?? next.range, own && next).catch(
            (error: unknown) => {
              if (!next.optional) {
                throw error;
              }
            }
          );
        }
      }
    };
    await add(edge.name, edge.range);
    return set;
  };
  let queue: Node[] = [];
  const seen = new Set<Node>();
  /** Peer edges left outside their range, with a warning. */
  const conflicted = new Set<Edge>();
  /** Copies placed: every one counts, so nothing can be added past the cap. */
  let placed = 0;
  /**
   * Where `dep` goes for `edge` (`place-dep`): from the deepest place it
   * may go up to the highest where it and its peers fit, else alone where
   * it fits, its peers then outside their range.
   */
  const where = (
    dep: Node,
    edge: Edge,
    set: Map<string, Node>,
    asking: Node,
    start: Node
  ): [Node, Decision] => {
    let [chosen, alone]: ([Node, Decision] | undefined)[] = [];
    for (let at: Node | undefined = start; at; at = at.parent) {
      if (at.parent && at.edges.get(edge.name)?.peer === true) {
        continue;
      }
      const decision = check(at, dep, edge, asking, start);
      alone = decision === "conflict" ? alone : [at, decision];
      if (
        decision === "conflict" ||
        (decision !== "keep" &&
          !peersFit(at, dep, set, asking, start, [edge.name]))
      ) {
        break;
      }
      chosen = [at, decision];
    }
    return chosen ?? alone ?? [root, "conflict"];
  };
  /** `dep` placed at `target`, each edge its own and a registry range. */
  const copyOf = (dep: Node, target: Node): Node => ({
    ...dep,
    edges: new Map(
      [...dep.edges].map(([name, out]) => [
        name,
        { ...(out.optional ? out : registryRange(out, packageKey(dep))) },
      ])
    ),
    children: new Map(),
    parent: target,
    depth: target.depth + 1,
    path: `${target.path}${target.parent ? "/" : ""}node_modules/${dep.name}`,
  });
  /** Places `edge`'s package from `set`, with its peers beside it. */
  const place = (
    asking: Node,
    from: Node,
    edge: Edge,
    set: Map<string, Node>,
    start: Node
  ): void => {
    const dep = set.get(edge.name);
    const now = found(from, edge.name);
    if (!dep || (now && fits(now, edge))) {
      return;
    }
    const [target, decision] = where(dep, edge, set, asking, start);
    if (decision === "conflict") {
      conflicted.add(edge);
    }
    if (decision === "conflict" || decision === "keep") {
      return;
    }
    // A copy of the same version above links to it, never nested in
    // itself again, as npm links one.
    for (let up: Node | undefined = target; up?.parent; up = up.parent) {
      if (packageKey(up) === packageKey(dep)) {
        target.children.set(dep.name, up);
        tree = undefined;
        return;
      }
    }
    const old = target.children.get(dep.name);
    const copy = copyOf(dep, target);
    target.children.set(dep.name, copy);
    tree = undefined;
    placed += 1;
    if (placed > dependencyMaxPackages) {
      throw packageErrors.create("package.quota", {
        limit: dependencyMaxPackages,
      });
    }
    // What now finds it outside its range is taken again.
    queue.push(copy);
    for (const [user, use] of users(copy)) {
      if (use !== edge && !fits(copy, use) && !conflicted.has(use)) {
        if (old) {
          seen.delete(user);
        }
        queue.push(user);
      }
    }
    for (const peer of byName(copy.edges.values())) {
      const member = set.get(peer.name);
      if (peer.peer && member && fits(member, peer)) {
        place(asking, copy, peer, set, nesting(start, peer.name));
      }
    }
  };
  for (
    let at: Node | undefined = root;
    at;
    [at, ...queue] = queue.toSorted(inOrder)
  ) {
    if (seen.has(at) || !inTree().has(at)) {
      continue;
    }
    seen.add(at);
    // What no copy it finds meets: a missing optional peer is fine, and
    // an optional dependency is never fetched.
    const problems = byName(at.edges.values()).filter((edge) => {
      const copy = found(at, edge.name);
      return copy
        ? (edge.peer || !edge.optional) &&
            !conflicted.has(edge) &&
            !fits(copy, edge)
        : !edge.optional;
    });
    // Read ahead, a few at a time; a read that fails fails its pick.
    for (let next = 0; next < problems.length; next += metadataConcurrency) {
      // oxlint-disable-next-line no-await-in-loop -- bounded reads
      await Promise.all(
        problems
          .slice(next, next + metadataConcurrency)
          .map(async ({ name }) => await metadataOf(name).catch(() => null))
      );
    }
    const sets: [Edge, Map<string, Node>][] = [];
    for (const edge of problems) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- read ahead above
        sets.push([edge, await peerSet(at, edge)]);
      } catch (error) {
        // What fails only for an optional peer is dropped, as npm drops it.
        if (!edge.optional && installed().has(at)) {
          throw error;
        }
      }
    }
    for (const [edge, set] of sets) {
      place(at, at, edge, set, nesting(at, edge.name));
    }
  }
  const live = installed();
  const direct: Record<string, string> = {};
  const packages: Record<string, LockedPackage> = {};
  for (const at of [...live].toSorted(inOrder)) {
    const linked: Record<string, string> = {};
    for (const edge of at.edges.values()) {
      const copy = found(at, edge.name);
      if (
        !copy ||
        !live.has(copy) ||
        (edge.optional && !edge.peer && !fits(copy, edge))
      ) {
        continue;
      }
      if (!fits(copy, edge)) {
        log.warn("dependencies.peer_unmet", {
          package: packageKey(at),
          peer: edge.name,
          range: edge.range.slice(0, 128),
          version: copy.version,
        });
      }
      linked[edge.name] = copy.version;
    }
    if (at.entry) {
      packages[packageKey(at)] ??= { ...at.entry, dependencies: linked };
    } else {
      Object.assign(direct, linked);
    }
  }
  return {
    lockfileVersion: 2,
    registry: npmRegistryOrigin,
    requested,
    direct,
    entries,
    packages,
  };
};

/**
 * Resolves what an App's source asks for (`input`) into
 * an exact lock, scans it, and proposes it for a builder's approval, for
 * one of its builders or the chat's agent acting for one; never Grasp
 * staff.
 */
export const resolveDependencies = async (
  env: Env,
  by: Acting,
  input: unknown,
  /** Admits the proposal right before it is stored: throws to refuse it. */
  admit?: () => Promise<void>
): Promise<DependencyRequest> => {
  const intent = dependencyErrors.parse(
    "dependency.invalid",
    dependencyIntentSchema,
    input
  );
  const subject = subjectOfRef(intent);
  await builtSubject(env, by, subject, true);
  // A request adds to what is approved, and takes out only what it names:
  // the lock it proposes covers both.
  const approved = await latestApprovedLock(env, subject);
  const removed = [...new Set(intent.remove)].toSorted();
  const kept = (name: string) => !removed.includes(name);
  const asked = Object.fromEntries(
    intent.dependencies.map(({ name, range }) => [name, range])
  );
  const issues = [
    ...removed
      .filter((name) => !Object.hasOwn(approved?.requested ?? {}, name))
      .map((name) => `remove: ${name} isn't an approved package`),
    ...(intent.entries ?? [])
      .filter((entry) => !Object.hasOwn(asked, entryPackage(entry)))
      .map((entry) => `entries: ${entry} isn't a dependency`),
  ];
  if (issues.length > 0) {
    throw dependencyErrors.create("dependency.invalid", { issues });
  }
  const requested = {
    ...Object.fromEntries(
      Object.entries(approved?.requested ?? {}).filter(([name]) => kept(name))
    ),
    ...asked,
  };
  const entries = [
    ...(approved?.entries ?? []).filter((entry) => kept(entryPackage(entry))),
    ...(intent.entries ?? Object.keys(asked)),
  ].toSorted();
  const lock = await resolveGraph(env, requested, [...new Set(entries)]);
  const refs = Object.values(lock.packages);
  // A scan that can't be read fails the resolve: never proposed as one
  // without findings.
  // Nothing left to scan once every package is removed.
  const { malware, advisories } =
    refs.length === 0
      ? { malware: [], advisories: [] }
      : await scanPackages(env, refs);
  const [first, ...rest] = malware;
  if (first !== undefined) {
    await refuseMalware(
      env,
      by.actor ?? actorOf(by),
      subject,
      [first, ...rest],
      "resolve"
    );
  }
  const findings: DependencyFinding[] = [
    ...lookalikeFindings(refs),
    ...advisories.map(({ advisory, package: ref }) => ({
      kind: "security" as const,
      package: ref,
      severity: advisory.severity,
      id: advisory.id,
      summary: advisory.title,
    })),
  ]
    .toSorted((a, b) => findingGravity[b.severity] - findingGravity[a.severity])
    .slice(0, dependencyMaxFindings);
  // A graph that can't be built never reaches a builder: the agent is told
  // which package to change. Nothing is checked when nothing is added.
  if (intent.dependencies.length > 0) {
    await checkPackages(env, subject, lock, Object.keys(asked));
  }
  await admit?.();
  return await propose(
    env,
    by,
    subject,
    intent.purpose,
    lock,
    findings,
    removed
  );
};

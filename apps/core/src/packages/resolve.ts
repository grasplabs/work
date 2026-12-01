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
import Range from "semver/classes/range";
import gte from "semver/functions/gte";
import rcompare from "semver/functions/rcompare";
import satisfies from "semver/functions/satisfies";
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

/**
 * The most steps one resolution takes, the one bound on its work: a pick
 * and each edge it reads, a range checked against a version, a place
 * weighed, a peer weighed beside it, a step of a lookup or of a walk of
 * the tree, a comparison of names, a copy placed and each edge it copies.
 * Past it the graph is refused as too large, so resolving always ends,
 * in about a second of CPU. The largest real request takes about 61,000
 * steps, a graph of 450 packages about 3.9 million, and 300 libraries
 * each nesting their own copy of 6 shared packages about 21 million.
 */
const workLimit = 50_000_000;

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

/** A version that may be resolved to: mature, with an integrity. */
type Release = NpmVersion & { integrity: string; publishedAt: string };

/** Where a copy may go, as npm's `can-place-dep` answers. */
type Decision = "place" | "keep" | "conflict";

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
  /**
   * The names from the top down to it (`a/b`): npm's location without its
   * `node_modules/` parts, which sorts the same.
   */
  path: string;
}

/**
 * The characters of npm's names in the order npm's English collation
 * (`localeCompare`) gives them: names of only these compare character by
 * character, without a collator, which costs memory to load.
 */
const nameOrder = "_-!.'()@*/~0123456789abcdefghijklmnopqrstuvwxyz";
/** `a` against `b` in `nameOrder`; undefined when a character isn't in it. */
const inNameOrder = (a: string, b: string): number | undefined => {
  for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
    const x = nameOrder.indexOf(a.charAt(at));
    const y = nameOrder.indexOf(b.charAt(at));
    if (x === -1 || y === -1) {
      return undefined;
    }
    if (x !== y) {
      return x - y;
    }
  }
  return a.length - b.length;
};
/**
 * Whether `version` meets `range`, as npm's `dep-valid` reads it: `*` and
 * an empty range take any version, a prerelease too, as `latest` may name
 * one; any other range is semver's, a prerelease only where it names one
 * of the same version.
 */
const meets = (version: string, range: string): boolean =>
  range === "*" || range === "" || satisfies(version, range);
const under = (copy: Node | undefined, at: Node): boolean =>
  copy !== undefined && (copy === at || under(copy.parent, at));
/** The deepest place for `name` from `from`: never inside a package that peers it. */
const nesting = (from: Node, name: string): Node =>
  from.parent && from.edges.get(name)?.peer === true
    ? nesting(from.parent, name)
    : from;

/** `dep` placed at `target`, with edges of its own. */
const copyOf = (dep: Node, target: Node): Node => ({
  ...dep,
  edges: new Map([...dep.edges].map(([name, out]) => [name, { ...out }])),
  children: new Map(),
  parent: target,
  depth: target.depth + 1,
  path: target.parent ? `${target.path}/${dep.name}` : dep.name,
});

/** Past the cap: never caught on the way, whatever else is. */
const overCap = () =>
  packageErrors.create("package.quota", { limit: dependencyMaxPackages });
const isOverCap = (error: unknown): boolean =>
  packageErrors.codeOf(error) === "package.quota";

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
 * The edges `version` of `from` brings, one per name, as npm 7 and later
 * read them: its peers, then its dependencies, then its optional
 * dependencies, each list taking a name from those before it. Those that
 * may install must be registry ranges.
 */
const edgesOf = (version: NpmVersion, from: string): Map<string, Edge> => {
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
  for (const edge of edges.values()) {
    if (!edge.optional) {
      registryRange(edge, from);
    }
  }
  return edges;
};

/**
 * The exact graph `requested` resolves to, with npm's decisions
 * (`buildIdealTree`) on a tree of copies only this function sees. Copies
 * are taken by depth, then path. An edge no copy it finds meets gets
 * npm's pick, with the peers that go beside it (its peer set); the set
 * goes as high as it fits: it keeps a copy there of its version or one
 * that meets the edge, replaces one when newer and meeting everything
 * using it, else nests. The lock has each `name@version` once, with the
 * links of one of its copies, and what the App's edges reach.
 *
 * Where it differs from npm, on purpose:
 * - An optional dependency is never fetched; what only an optional peer
 *   brings is left out, as `--omit=optional` leaves it out.
 * - A peer conflict resolves with a warning, as `--force` does; npm
 *   refuses one with the App's own dependency (`ERESOLVE`).
 * - A tag as what is asked for (`next`) is refused (`registryRange`).
 * - The cap counts each `name@version` once, and each package read; its
 *   work is bounded too (`workLimit`), so resolving always ends, whatever
 *   the edges say.
 */
const resolveGraph = async (
  env: Env,
  requested: Record<string, string>,
  entries: string[]
): Promise<{ lock: GraspLock; findings: DependencyFinding[] }> => {
  const mature = Date.now() - packageMaturityMs;
  let work = 0;
  const spend = (steps = 1): void => {
    work += steps;
    if (work > workLimit) {
      throw overCap();
    }
  };
  /** npm's order of names and paths; a collator only for a character npm's names don't have. */
  let collator: Intl.Collator | undefined;
  const collate = (a: string, b: string): number => {
    spend();
    return (
      inNameOrder(a, b) ?? (collator ??= new Intl.Collator("en")).compare(a, b)
    );
  };
  const byName = (edges: Iterable<Edge>): Edge[] =>
    [...edges].toSorted((a, b) => collate(a.name, b.name));
  const inOrder = (a: Node, b: Node): number =>
    a.depth - b.depth || collate(a.path, b.path);
  /** Whether `copy` meets `edge`, each version against each range read once. */
  const verdicts = new Map<string, boolean>();
  /** The copy npm's lookup finds for `name` from `from`, a step a level. */
  const found = (from: Node | undefined, name: string): Node | undefined => {
    if (from === undefined) {
      return undefined;
    }
    spend();
    return from.children.get(name) ?? found(from.parent, name);
  };
  const fits = (copy: Node, edge: Edge): boolean => {
    spend();
    const asked = `${copy.version} ${edge.range}`;
    const verdict = verdicts.get(asked) ?? meets(copy.version, edge.range);
    verdicts.set(asked, verdict);
    return verdict;
  };
  const metadata = new Map<string, Promise<NpmMetadata>>();
  const metadataOf = async (name: string): Promise<NpmMetadata> => {
    // No more packages are read than the cap lets the graph hold.
    if (!metadata.has(name) && metadata.size >= dependencyMaxPackages) {
      throw overCap();
    }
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
   * before one that is. Each name's usable releases are read once.
   */
  const releases = new Map<string, Release[]>();
  const picked = async (name: string, range: string): Promise<Node> => {
    spend();
    // An optional peer's range is checked here, before anything is read.
    registryRange({ name, range, peer: false, optional: false }, name);
    const { versions, latest } = await metadataOf(name);
    const usable =
      releases.get(name) ??
      versions.filter(
        (release): release is Release =>
          release.integrity !== null &&
          release.publishedAt !== null &&
          Date.parse(release.publishedAt) <= mature
      );
    releases.set(name, usable);
    const tagged = usable.find(({ version }) => version === latest);
    const wanted = new Range(range);
    const [chosen] =
      tagged && !tagged.deprecated && meets(tagged.version, range)
        ? [tagged]
        : usable
            .filter(({ version }) => wanted.test(version))
            .toSorted(
              (a, b) =>
                Number(a.deprecated) - Number(b.deprecated) ||
                rcompare(a.version, b.version)
            );
    if (chosen === undefined) {
      throw packageErrors.create("package.unresolvable", {
        package: name,
        range: range.slice(0, 128),
      });
    }
    const { version, integrity, license, publishedAt } = chosen;
    const entry = { name, version, integrity, license, publishedAt };
    const edges = edgesOf(chosen, packageKey(entry));
    spend(edges.size);
    return {
      ...node(name, version, edges),
      entry: { ...entry, dependencies: {} },
    };
  };
  /** Each range picked once: peer sets ask for the same ones again. */
  const picks = new Map<string, Promise<Node>>();
  const pick = async (name: string, range: string): Promise<Node> => {
    const known = picks.get(`${name} ${range}`) ?? picked(name, range);
    picks.set(`${name} ${range}`, known);
    return await known;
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
        spend();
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
      spend();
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
    spend();
    const current = at.children.get(dep.name);
    if (current === undefined) {
      const hidden = at === asking ? undefined : found(at.parent, dep.name);
      return hidden &&
        users(hidden).some(
          ([user, use]) =>
            under(user, at) && fits(hidden, use) && !fits(dep, use)
        )
        ? "conflict"
        : "place";
    }
    if (current.version === dep.version) {
      return "keep";
    }
    const newer = gte(dep.version, current.version);
    if (newer && canReplace(current, dep.version)) {
      return "place";
    }
    if (fits(current, edge)) {
      return "keep";
    }
    if (edge.peer && !newer && canReplace(current, dep.version)) {
      return "place";
    }
    const nests = edge.peer
      ? users(current).every(
          ([user, use]) => use === edge || !under(at, nesting(user, dep.name))
        )
      : at === asking;
    return at === deepest && nests ? "place" : "conflict";
  };
  /**
   * Whether the peers of `dep` in `set` fit beside it at `at`, each peer
   * checked once: one that didn't fit has ended the check already.
   */
  const peersFit = (
    at: Node,
    dep: Node,
    set: Map<string, Node>,
    asking: Node,
    deepest: Node,
    checked: Set<string>
  ): boolean =>
    [...dep.edges.values()].every((edge) => {
      spend();
      const peer = set.get(edge.name);
      if (!edge.peer || !peer || checked.has(edge.name)) {
        return true;
      }
      checked.add(edge.name);
      const target = nesting(at, edge.name);
      const below = nesting(deepest, edge.name);
      const decision = check(target, peer, edge, asking, below);
      return (
        decision === "keep" ||
        (decision !== "conflict" &&
          peersFit(target, peer, set, asking, below, checked))
      );
    });
  /**
   * What `edge` gets with the peers that go beside it (npm's peer set):
   * each for the range `source` asks for it, preferring one that meets
   * the peer's own too, else for the peer's own. An optional peer joins
   * when `source` asks for it or the copy there doesn't meet it. A peer
   * that can't be picked is left out, as npm leaves it unplaced: its own
   * edge fails later, if the package that needs it is placed.
   */
  const peerSet = async (source: Node, edge: Edge) => {
    const set = new Map<string, Node>();
    const add = async (
      name: string,
      range: string,
      peer?: Edge
    ): Promise<Node> => {
      let dep = await pick(name, range);
      if (peer && !fits(dep, peer)) {
        const other = await pick(name, peer.range).catch(() => dep);
        dep = meets(other.version, range) ? other : dep;
      }
      set.set(name, dep);
      for (const next of byName(dep.edges.values())) {
        spend();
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
              if (isOverCap(error)) {
                throw error;
              }
            }
          );
        }
      }
      return dep;
    };
    return { dep: await add(edge.name, edge.range), set };
  };
  const queue = [root];
  /** Queued in npm's order, after those equal to it. */
  const enqueue = (copy: Node): void => {
    const at = queue.findIndex((queued) => {
      spend();
      return inOrder(copy, queued) < 0;
    });
    queue.splice(at === -1 ? queue.length : at, 0, copy);
  };
  const seen = new Set<Node>();
  /** Peer edges left outside their range, with a warning. */
  const conflicted = new Set<Edge>();
  /** Each `name@version` placed: every one counts towards the cap. */
  const placedVersions = new Set<string>();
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
          !peersFit(at, dep, set, asking, start, new Set([edge.name])))
      ) {
        break;
      }
      chosen = [at, decision];
    }
    return chosen ?? alone ?? [root, "conflict"];
  };
  /** Places `dep` for `edge`, with its peers from `set` beside it. */
  const place = (
    asking: Node,
    from: Node,
    edge: Edge,
    dep: Node,
    set: Map<string, Node>,
    start: Node
  ): void => {
    spend();
    const now = found(from, edge.name);
    if (now && fits(now, edge)) {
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
    spend(dep.edges.size);
    const copy = copyOf(dep, target);
    target.children.set(dep.name, copy);
    tree = undefined;
    placedVersions.add(packageKey(copy));
    if (placedVersions.size > dependencyMaxPackages) {
      throw overCap();
    }
    // What now finds it outside its range is taken again.
    enqueue(copy);
    for (const [user, use] of users(copy)) {
      if (use !== edge && !fits(copy, use) && !conflicted.has(use)) {
        if (old) {
          seen.delete(user);
        }
        enqueue(user);
      }
    }
    for (const peer of byName(copy.edges.values())) {
      const member = set.get(peer.name);
      if (peer.peer && member && fits(member, peer)) {
        place(asking, copy, peer, member, set, nesting(start, peer.name));
      }
    }
  };
  /**
   * The lock of the tree: one set of links per version, of what the App
   * reaches, with a finding where its copies would link differently.
   */
  const lockOf = (): { lock: GraspLock; findings: DependencyFinding[] } => {
    const live = installed();
    /** What `at` links each edge to, and the links outside their range. */
    const linksOf = (at: Node) => {
      const links: Record<string, string> = {};
      const unmet: Edge[] = [];
      for (const edge of at.edges.values()) {
        const copy = found(at, edge.name);
        if (
          copy &&
          live.has(copy) &&
          (!edge.optional || edge.peer || fits(copy, edge))
        ) {
          links[edge.name] = copy.version;
          if (!fits(copy, edge)) {
            unmet.push(edge);
          }
        }
      }
      return { links, unmet };
    };
    // The lock holds one set of links per version: of its copies, one whose
    // links all meet their ranges, then the one most copies agree with,
    // then the shallowest. The App's own level has no entry.
    const copies = [...live].toSorted(inOrder).flatMap((at) => {
      const { links, unmet } = linksOf(at);
      const key = packageKey(at);
      const linked = `${key} ${JSON.stringify(links)}`;
      return at.entry
        ? [{ at, key, entry: at.entry, links, unmet, linked }]
        : [];
    });
    const alike = new Map<string, number>();
    for (const { linked } of copies) {
      alike.set(linked, (alike.get(linked) ?? 0) + 1);
    }
    const score = (copy: (typeof copies)[number]) =>
      (copy.unmet.length === 0 ? copies.length : 0) +
      (alike.get(copy.linked) ?? 0);
    const chosen = new Map<string, (typeof copies)[number]>();
    for (const copy of copies) {
      const before = chosen.get(copy.key);
      if (!before || score(copy) > score(before)) {
        chosen.set(copy.key, copy);
      }
    }
    // What the App reaches through the links kept; what only a copy left
    // out links to is left out too.
    const reached = new Map<string, (typeof copies)[number]>();
    const reach = (links: Record<string, string>): void => {
      for (const [name, version] of Object.entries(links)) {
        const key = `${name}@${version}`;
        const copy = chosen.get(key);
        if (copy && !reached.has(key)) {
          reached.set(key, copy);
          reach(copy.links);
        }
      }
    };
    const direct = linksOf(root).links;
    reach(direct);
    const packages: Record<string, LockedPackage> = {};
    const findings: DependencyFinding[] = [];
    for (const [key, { at, entry, links, unmet }] of reached) {
      packages[key] = { ...entry, dependencies: links };
      for (const edge of unmet) {
        log.warn("dependencies.peer_unmet", {
          package: key,
          peer: edge.name,
          range: edge.range.slice(0, 128),
          version: links[edge.name],
        });
      }
      for (const [name, version] of Object.entries(links)) {
        const other = copies.find(
          (copy) =>
            copy.key === key && (copy.links[name] ?? version) !== version
        )?.links[name];
        if (other !== undefined) {
          findings.push({
            kind: "links",
            package: { name: at.name, version: at.version },
            dependency: name,
            severity: "info",
            id: null,
            summary: `Its copies would link ${name} ${version} and ${other}; the lock links ${version} for all of them.`,
          });
        }
      }
    }
    return {
      lock: {
        lockfileVersion: 2,
        registry: npmRegistryOrigin,
        requested,
        direct,
        entries,
        packages,
      },
      findings,
    };
  };
  /**
   * Whether no copy `edge` finds meets it: a missing optional peer is
   * fine, and an optional dependency is never fetched.
   */
  const isProblem = (at: Node, edge: Edge): boolean => {
    const copy = found(at, edge.name);
    return copy
      ? (edge.peer || !edge.optional) &&
          !conflicted.has(edge) &&
          !fits(copy, edge)
      : !edge.optional;
  };
  for (let at = queue.shift(); at; at = queue.shift()) {
    if (seen.has(at) || !inTree().has(at)) {
      continue;
    }
    seen.add(at);
    const problems = byName(at.edges.values()).filter((edge) =>
      isProblem(at, edge)
    );
    // Read ahead, a few at a time; a read that fails fails its pick.
    for (let next = 0; next < problems.length; next += metadataConcurrency) {
      // oxlint-disable-next-line no-await-in-loop -- bounded reads
      await Promise.all(
        problems
          .slice(next, next + metadataConcurrency)
          .map(async ({ name }) => await metadataOf(name).catch(() => null))
      );
    }
    const sets: [Edge, { dep: Node; set: Map<string, Node> }][] = [];
    for (const edge of problems) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- read ahead above
        sets.push([edge, await peerSet(at, edge)]);
      } catch (error) {
        // What fails only for an optional peer is dropped, as npm drops it.
        if (isOverCap(error) || (!edge.optional && installed().has(at))) {
          throw error;
        }
      }
    }
    for (const [edge, { dep, set }] of sets) {
      place(at, at, edge, dep, set, nesting(at, edge.name));
    }
  }
  return lockOf();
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
  const { lock, findings: resolved } = await resolveGraph(env, requested, [
    ...new Set(entries),
  ]);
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
    ...resolved,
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

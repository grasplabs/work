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
import lte from "semver/functions/lte";
import major from "semver/functions/major";
import prerelease from "semver/functions/prerelease";
import rcompare from "semver/functions/rcompare";
import satisfies from "semver/functions/satisfies";
import validRange from "semver/ranges/valid";

import type { Acting } from "../auth/identity.ts";
import { latestApprovedLock, refuseMalware } from "./approvals.ts";
import { lookalikeFindings } from "./lookalikes.ts";
import { scanPackages, whenFree } from "./malware.ts";
import { propose } from "./requests.ts";
import { builtSubject } from "./subjects.ts";

// Resolving what a source asks for into one exact graph, and proposing it
// for its builder's approval (requests.ts). Every version comes from the
// npm registry's metadata through connect, resolved as npm resolves it:
// its range rules (semver), its preference for the `latest` tag, its
// peers; nothing is fetched or unpacked until an approved graph is built
// (build.ts). What could go wrong, and what stops it:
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

/** Most metadata reads at once: a package's metadata can be tens of MiB in connect's isolate. */
const metadataConcurrency = 2;

/** The platform's own scope, never an npm package's. */
const platformScope = "@grasp-os/";

/** One edge to resolve: a package by range, for a package of the graph or the source. */
interface Edge {
  name: string;
  range: string;
  from: LockedPackage | undefined;
  /**
   * A peer: shared with what the package is used beside, so it resolves
   * to a package of that name the graph has inside its range, else to
   * the App's own, whatever its version, never to another package's.
   */
  peer: boolean;
  /**
   * An optional dependency or peer: never installed on its own account,
   * only linked to a package the graph has for another reason.
   */
  optional: boolean;
}

/** The range an edge asks for, or refused if it isn't one. */
const registryRange = (edge: Edge): Edge => {
  if (validRange(edge.range) === null || edge.name.startsWith(platformScope)) {
    throw packageErrors.create("package.unsupported_source", {
      package: edge.from ? packageKey(edge.from) : "the source",
      dependency: edge.name,
      spec: edge.range.slice(0, 128),
    });
  }
  return edge;
};

/**
 * The edges `version` brings, one per name, as npm 7 and later read
 * them: its peers, then its dependencies, then its optional dependencies,
 * each list taking a name from those before it. Only the edges that may
 * install a package must be registry ranges: an optional one never
 * fetches anything.
 */
const edgesOf = (version: NpmVersion, from: LockedPackage): Edge[] => {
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

/** A range that takes whatever `latest` names, as npm reads `*` and an empty range. */
const anyVersion = (range: string): boolean => range === "*" || range === "";

/** `edges` by name, in a fixed order: the same set gives the same graph, however it was asked. */
const byName = (edges: Edge[]): Edge[] =>
  // By code unit, never a locale's collation: the same order everywhere.
  edges.toSorted((a, b) => Number(a.name > b.name) - Number(a.name < b.name));

/**
 * The version `latest` names among `usable` (mature, with an integrity),
 * moved, when it names one too new, as pnpm moves a tag past its minimum
 * release age (`filter_pkg_metadata_by_publish_date`): to the highest
 * usable version no newer than it, not deprecated before deprecated, of
 * its own major and stable or not as it is, else a prerelease of its
 * major below it, else a lower major. Null when none is left.
 */
const latestOf = (
  usable: readonly NpmVersion[],
  latest: string | null
): string | null => {
  if (latest === null || usable.some(({ version }) => version === latest)) {
    return latest;
  }
  const stable = prerelease(latest) === null;
  const tier = (version: string): number => {
    if (!lte(version, latest)) {
      return -1;
    }
    if ((prerelease(version) === null) === stable) {
      return major(version) === major(latest) ? 2 : 0;
    }
    return stable && major(version) === major(latest) ? 1 : -1;
  };
  const [moved] = usable
    .filter(({ version }) => tier(version) >= 0)
    .toSorted(
      (a, b) =>
        Number(a.deprecated) - Number(b.deprecated) ||
        tier(b.version) - tier(a.version) ||
        rcompare(a.version, b.version)
    );
  return moved?.version ?? null;
};

/**
 * The exact graph `requested` resolves to: level by level, each
 * dependency to a version already in the graph that meets it, else to the
 * version npm would pick (`picked`). Peers wait until no dependency is
 * left, so they find a package something else brings; one the graph lacks
 * is installed, as npm 7 and later install peers. Each level goes by
 * name, so the same set always gives the same graph.
 *
 * Where it differs from npm, on purpose:
 * - An optional dependency or peer is never fetched: both come last, and
 *   are linked only to a package the graph has for another reason (the
 *   App asked for it, or another package brought it), as npm's
 *   `--omit=optional` leaves them out. npm installs an optional
 *   dependency and goes on without it if it fails.
 * - A peer outside its range resolves to the App's own package with a
 *   warning in the log, as pnpm does; npm refuses a conflict with the
 *   root's own dependency (`ERESOLVE`) and warns only deep in a graph.
 * - A tag as what is asked for (`next`) is refused (`registryRange`).
 */
const resolveGraph = async (
  env: Env,
  requested: Record<string, string>,
  entries: string[]
): Promise<GraspLock> => {
  const mature = Date.now() - packageMaturityMs;
  const metadata = new Map<string, Promise<NpmMetadata>>();
  const readMetadata = async (name: string): Promise<NpmMetadata> =>
    await whenFree(async () => await env.CONNECT.npmMetadata(name));
  const metadataOf = async (name: string): Promise<NpmMetadata> => {
    const read = metadata.get(name) ?? readMetadata(name);
    metadata.set(name, read);
    return await read;
  };
  const direct: Record<string, string> = {};
  const packages: Record<string, LockedPackage> = {};
  /**
   * The version of `name` npm installs for `range` (npm-pick-manifest),
   * among those mature with an integrity: the one the `latest` tag names
   * when the range takes it and it isn't deprecated; else the highest the
   * range takes, one not deprecated before one that is. A prerelease only
   * where the range names one of the same version, as semver reads it.
   */
  const picked = (
    { versions, latest }: NpmMetadata,
    name: string,
    range: string
  ): LockedPackage & { edges: NpmVersion } => {
    const usable = versions.filter(
      (candidate) =>
        candidate.integrity !== null &&
        candidate.publishedAt !== null &&
        Date.parse(candidate.publishedAt) <= mature
    );
    const tagged = usable.find(
      (candidate) => candidate.version === latestOf(usable, latest)
    );
    const [chosen] =
      tagged !== undefined &&
      !tagged.deprecated &&
      (anyVersion(range) || satisfies(tagged.version, range))
        ? [tagged]
        : usable
            .filter((candidate) => satisfies(candidate.version, range))
            .toSorted(
              (a, b) =>
                Number(a.deprecated) - Number(b.deprecated) ||
                rcompare(a.version, b.version)
            );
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
    return {
      name,
      version: chosen.version,
      integrity: chosen.integrity,
      license: chosen.license,
      publishedAt: chosen.publishedAt,
      dependencies: {},
      edges: chosen,
    };
  };
  /**
   * The package of the graph `edge` resolves to without installing one:
   * the highest that meets its range; for a peer, else the App's own
   * package of that name, outside its range, with a warning, as pnpm
   * resolves an unmet peer. Never another package's own dependency: a
   * peer is shared with what the package is used beside.
   */
  const inGraph = (edge: Edge): LockedPackage | undefined => {
    const named = Object.values(packages)
      .filter((entry) => entry.name === edge.name)
      .toSorted((a, b) => rcompare(a.version, b.version));
    const meeting = named.find((entry) => satisfies(entry.version, edge.range));
    if (meeting !== undefined || !edge.peer) {
      return meeting;
    }
    const present = named.find((entry) => entry.version === direct[edge.name]);
    if (present !== undefined && edge.from !== undefined) {
      log.warn("dependencies.peer_unmet", {
        package: packageKey(edge.from),
        peer: edge.name,
        range: edge.range.slice(0, 128),
        version: present.version,
      });
    }
    return present;
  };
  const link = ({ name, from }: Edge, version: string): void => {
    if (from === undefined) {
      direct[name] = version;
    } else {
      from.dependencies[name] = version;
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
    if (level.length === 0) {
      level = byName(peers.splice(0));
    }
    if (level.length === 0) {
      break;
    }
    const names = [...new Set(level.map(({ name }) => name))];
    // Read ahead, a few at a time.
    for (let at = 0; at < names.length; at += metadataConcurrency) {
      // oxlint-disable-next-line no-await-in-loop -- bounded reads
      await Promise.all(
        names.slice(at, at + metadataConcurrency).map(metadataOf)
      );
    }
    const next: Edge[] = [];
    for (const edge of level) {
      let resolved = inGraph(edge);
      if (resolved === undefined) {
        const { edges, ...entry } = picked(
          // oxlint-disable-next-line no-await-in-loop -- read ahead above
          await metadataOf(edge.name),
          edge.name,
          edge.range
        );
        packages[packageKey(entry)] = entry;
        if (Object.keys(packages).length > dependencyMaxPackages) {
          throw packageErrors.create("package.quota", {
            limit: dependencyMaxPackages,
          });
        }
        for (const out of edgesOf(edges, entry)) {
          if (out.optional) {
            optional.push(out);
          } else if (out.peer) {
            peers.push(out);
          } else {
            next.push(out);
          }
        }
        resolved = entry;
      }
      link(edge, resolved.version);
    }
    level = byName(next);
  }
  for (const edge of optional) {
    const present = inGraph(edge);
    if (present !== undefined) {
      link(edge, present.version);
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

/**
 * A standalone definition project's lockfile (package-definition-lib.ts):
 * pnpm's `pnpm-lock.yaml`, naming every package the project installs at
 * an exact version with the SHA-512 of its tarball, so a frozen install
 * fetches nothing else and refuses a tarball that isn't the one pinned.
 *
 * Threat model (GRA-723), and how each is closed:
 *
 * - The registry, a mirror or a proxy serves another tarball for a pinned
 *   version: every package carries its integrity, which pnpm checks
 *   against what it fetches. The vendored kit's and the project's own
 *   packages take theirs from the checkout's lockfile, which installed
 *   them; the App's from its own lock, which the platform resolved and
 *   checked.
 * - A dependency of a dependency moves: the whole graph is pinned, the
 *   catalog packages' transitive dependencies included, as the checkout
 *   resolved them. Nothing is left for an install to resolve.
 * - An install resolves past the lockfile: the project is pnpm's, its
 *   package manager pinned (`packageManager`), its installs frozen and
 *   its supply-chain settings written out (pnpm-workspace.yaml), its own
 *   packages linked by `link:`, which npm refuses, and its `preinstall`
 *   failing any install that isn't pnpm's (Yarn's or Bun's, which accept
 *   `link:` and would ignore the lockfile).
 * - The App's lock swaps a package the kit installs: one named at a
 *   version the checkout also pins must carry the same integrity, the
 *   same dependencies, and the exact peer versions the project installs
 *   it with, or packaging is refused (and a lock that names a package
 *   the project pins itself is refused before,
 *   package-definition-lib.ts).
 * - A package is locked by anything but its integrity (a tarball URL, a
 *   git or file resolution): refused, for every package the project
 *   installs.
 * - The lockfile is written from what a package names: names and
 *   versions are schema-checked, and the lockfile is written as JSON,
 *   which YAML reads as it is, so no value can add structure.
 * - A peer met by a version nothing approved: a kit package's peers only
 *   from the kit's own graph, as the checkout met them, never from a
 *   lock's packages; a lock's package's required peers are among its
 *   dependencies, exactly as its lock resolved them. Every met peer is
 *   within its range; a required peer with no version, or a mismatch,
 *   refuses packaging.
 * - Packaging reaches the network: it reads the checkout's lockfile and
 *   the package, nothing else.
 */
import { integritySchema } from "@grasp-os/shared/dependencies";
import type { GraspLock } from "@grasp-os/shared/packages";
import { satisfies } from "semver";
import { parse } from "yaml";
import { z } from "zod";

/** Why the lockfile can't be written, naming what. */
export class LockfileError extends Error {
  override readonly name = "LockfileError";
}

const refuse = (message: string): never => {
  throw new LockfileError(message);
};

const stringRecord = z.record(z.string(), z.string());

/** What the checkout's pnpm-lock.yaml says of each package and snapshot. */
const checkoutLockSchema = z.object({
  lockfileVersion: z.literal("9.0"),
  packages: z.record(
    z.string(),
    z.looseObject({
      resolution: z.looseObject({ integrity: z.string() }),
      peerDependencies: stringRecord.optional(),
      peerDependenciesMeta: z
        .record(z.string(), z.object({ optional: z.boolean().optional() }))
        .optional(),
    })
  ),
  snapshots: z.record(
    z.string(),
    z
      .object({
        dependencies: stringRecord.optional(),
        optionalDependencies: stringRecord.optional(),
      })
      .nullable()
  ),
});

type PackageMeta = z.infer<typeof checkoutLockSchema>["packages"][string];

/** How every package the project installs is locked: its integrity, alone. */
const resolutionSchema = z.strictObject({ integrity: integritySchema });

/** A package's own edges, peers apart, by name: exact versions. */
interface Edges {
  readonly dependencies: Map<string, string>;
  readonly optionalDependencies: Map<string, string>;
}

/** A project directory's manifest, as the lockfile records it. */
export interface Importer {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
}

/** What the lockfile is written from. */
export interface LockfileInput {
  /** The checkout's pnpm-lock.yaml, as text. */
  readonly checkoutLock: string;
  /** Each project directory (`.`, `vendor/@grasp-os/sdk`) and its manifest. */
  readonly importers: Readonly<Record<string, Importer>>;
  /** The App's lock, when it carries one. */
  readonly appLock: GraspLock | undefined;
}

/** `name@version`, a package's key in the lockfile. */
const keyOf = (name: string, version: string): string => `${name}@${version}`;

/**
 * A snapshot's key or an edge's version without the peers pnpm resolved
 * it with: `react-dom@19.3.0(react@19.3.0)` is `react-dom@19.3.0`.
 */
const withoutPeers = (text: string): string => {
  const at = text.indexOf("(");
  return at === -1 ? text : text.slice(0, at);
};

const sortedRecord = <Value>(
  entries: Iterable<[string, Value]>
): Record<string, Value> =>
  Object.fromEntries([...entries].toSorted(([a], [b]) => (a < b ? -1 : 1)));

/**
 * The checkout's packages and their own edges, peers apart: what pnpm
 * resolved each peer to there is the checkout's, not the project's.
 */
const readCheckout = (
  text: string
): {
  meta: Map<string, PackageMeta>;
  edges: Map<string, Edges>;
  peersMet: Map<string, Map<string, Set<string>>>;
} => {
  const read = checkoutLockSchema.safeParse(parse(text));
  if (!read.success) {
    return refuse("The checkout's pnpm-lock.yaml isn't one this reads.");
  }
  const meta = new Map(Object.entries(read.data.packages));
  const edges = new Map<string, Edges>();
  const peersMet = new Map<string, Map<string, Set<string>>>();
  for (const [snapshot, value] of Object.entries(read.data.snapshots)) {
    const key = withoutPeers(snapshot);
    const peers = new Set(Object.keys(meta.get(key)?.peerDependencies ?? {}));
    const own: Edges = edges.get(key) ?? {
      dependencies: new Map(),
      optionalDependencies: new Map(),
    };
    for (const [field, kind] of [
      [value?.dependencies, own.dependencies],
      [value?.optionalDependencies, own.optionalDependencies],
    ] as const) {
      for (const [name, version] of Object.entries(field ?? {})) {
        const exact = withoutPeers(version);
        if (peers.has(name)) {
          const met = peersMet.get(key) ?? new Map<string, Set<string>>();
          met.set(name, (met.get(name) ?? new Set<string>()).add(exact));
          peersMet.set(key, met);
          continue;
        }
        const before = kind.get(name);
        if (before !== undefined && before !== exact) {
          refuse(`${key} depends on two versions of ${name} in the checkout.`);
        }
        kind.set(name, exact);
      }
    }
    edges.set(key, own);
  }
  return { meta, edges, peersMet };
};

/** Whether `a` and `b` are the same edges, by name. */
const sameEdges = (
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>
): boolean =>
  a.size === b.size &&
  [...a].every(([name, version]) => b.get(name) === version);

/**
 * Adds the App's lock's packages to `meta` and `edges`: its integrity and
 * its dependencies, required peers among them, as the lock resolved them.
 * One the checkout also pins must carry its integrity, its own edges,
 * every required peer, and each peer at a version the checkout met it
 * with (`peersMet`), returning each shared package's locked peer edges so
 * `projectLockfile` can verify they match the exact peers emitted in its
 * snapshot.
 */
const addLock = (
  lock: GraspLock,
  { meta, edges, peersMet }: ReturnType<typeof readCheckout>
): Map<string, ReadonlyMap<string, string>> => {
  const sharedPeers = new Map<string, ReadonlyMap<string, string>>();
  for (const entry of Object.values(lock.packages)) {
    const key = keyOf(entry.name, entry.version);
    const lockEdges = Object.entries(entry.dependencies);
    const known = meta.get(key);
    if (known !== undefined) {
      // Already pinned by the checkout: the same tarball, with the same
      // edges, or the project would install a graph this lock didn't
      // resolve.
      if (known.resolution.integrity !== entry.integrity) {
        refuse(`${key} in the App's lock isn't the tarball the kit installs.`);
      }
      const peers = known.peerDependencies ?? {};
      const peerMeta = known.peerDependenciesMeta ?? {};
      const own = edges.get(key)?.dependencies ?? new Map<string, string>();
      const met = peersMet.get(key);
      const lockOwn = new Map(
        lockEdges.filter(([name]) => !Object.hasOwn(peers, name))
      );
      const lockPeers = new Map(
        lockEdges.filter(([name]) => Object.hasOwn(peers, name))
      );
      const missingRequiredPeer = Object.keys(peers).some(
        (name) => peerMeta[name]?.optional !== true && !lockPeers.has(name)
      );
      const differs =
        !sameEdges(lockOwn, own) ||
        missingRequiredPeer ||
        [...lockPeers].some(
          ([name, version]) => met?.get(name)?.has(version) !== true
        );
      if (differs) {
        refuse(
          `${key} in the App's lock depends on other versions than the project installs it with.`
        );
      }
      sharedPeers.set(key, lockPeers);
      continue;
    }
    meta.set(key, { resolution: { integrity: entry.integrity } });
    edges.set(key, {
      dependencies: new Map(lockEdges),
      optionalDependencies: new Map(),
    });
  }
  return sharedPeers;
};

/** Whether `version` is within `range`, prereleases included. */
const within = (version: string, range: string): boolean =>
  satisfies(version, range, { includePrerelease: true });

/** Every package reachable from `roots` through `follow`, by key. */
const reachable = (
  roots: Iterable<string>,
  follow: (key: string) => Iterable<string>
): Set<string> => {
  const seen = new Set<string>();
  const queue = [...roots];
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    if (!seen.has(key)) {
      seen.add(key);
      queue.push(...follow(key));
    }
  }
  return seen;
};

const isLink = (version: string): boolean => version.startsWith("link:");

const registryDependencies = (importer: Importer): [string, string][] =>
  Object.entries({
    ...importer.dependencies,
    ...importer.devDependencies,
  }).filter(([, version]) => !isLink(version));

/**
 * The project's pnpm-lock.yaml, as text: its importers as their manifests
 * name their dependencies, and every package they reach, each with its
 * integrity, its peers met by the project's one version of each.
 */
export const projectLockfile = (input: LockfileInput): string => {
  const checkout = readCheckout(input.checkoutLock);
  const { meta, edges, peersMet } = checkout;
  const sharedPeers =
    input.appLock === undefined
      ? new Map<string, ReadonlyMap<string, string>>()
      : addLock(input.appLock, checkout);
  const importers = Object.entries(input.importers);
  // What the App's lock adds to the root: never what meets the kit's peers.
  const lockDirect = new Set(Object.keys(input.appLock?.direct ?? {}));
  // The kit's own versions, which meet its packages' peers: the vendored
  // packages' and the project's own dependencies, never a lock's.
  const kitVersions = new Map<string, string>();
  for (const [dir, importer] of importers) {
    for (const [name, version] of registryDependencies(importer)) {
      const kit = dir !== "." || !lockDirect.has(name);
      const before = kitVersions.get(name);
      if (kit && before !== undefined && before !== version) {
        refuse(`The kit installs two versions of ${name}.`);
      }
      if (kit) {
        kitVersions.set(name, version);
      }
    }
  }
  const edgesOf = (key: string): Edges => {
    const own = edges.get(key);
    if (own === undefined || !meta.has(key)) {
      return refuse(`${key} is in no lock the project installs from.`);
    }
    return own;
  };
  /**
   * The package an edge names: by its name and version, or, for an alias
   * (`h3-v2: h3@2.0.1-rc.20`), the package its version names.
   */
  const keyOfEdge = ([name, version]: readonly [string, string]): string =>
    meta.has(version) ? version : keyOf(name, version);
  const allEdges = (key: string): string[] =>
    [...edgesOf(key).dependencies, ...edgesOf(key).optionalDependencies].map(
      keyOfEdge
    );
  const roots = importers.flatMap(([, importer]) =>
    registryDependencies(importer).map(([name, version]) =>
      keyOf(name, version)
    )
  );
  const required = reachable(roots, (key) =>
    [...edgesOf(key).dependencies].map(keyOfEdge)
  );
  const all = reachable(roots, allEdges);
  // The kit's own graph: what the checkout installed for it, which alone
  // meets its packages' peers. A lock's package never does.
  const kitAll = reachable(
    [...kitVersions].map(([name, version]) => keyOf(name, version)),
    allEdges
  );
  for (const key of all) {
    const resolution = resolutionSchema.safeParse(meta.get(key)?.resolution);
    if (!resolution.success) {
      refuse(`${key} is locked by something other than its integrity.`);
    }
  }
  /**
   * What meets a kit package's peer: the version the checkout met it
   * with, within the kit's graph; the kit's own version of it agreeing.
   * An optional peer the checkout didn't meet, or met with a version the
   * kit doesn't install, stays unmet; a required one is refused. (The
   * project installs no TypeScript: its checker is the compiler's,
   * `@tsrs/wasm`. So an optional `typescript` peer the checkout met is
   * left unmet.)
   */
  const kitPeer = (
    of: string,
    name: string,
    optional: boolean
  ): string | undefined => {
    const metThere = [...(peersMet.get(of)?.get(name) ?? [])];
    const kit = kitVersions.get(name);
    if (kit !== undefined) {
      if (metThere.length > 0 && !metThere.includes(kit)) {
        if (optional) {
          return undefined;
        }
        return refuse(
          `${of}'s peer ${name} was met at ${metThere.join(", ")} in the checkout, but the kit installs ${kit}.`
        );
      }
      return kit;
    }
    const inKit = metThere.filter((version) =>
      kitAll.has(keyOf(name, version))
    );
    if (inKit.length === 1) {
      return inKit[0];
    }
    if (optional) {
      return undefined;
    }
    return refuse(
      `${of}'s peer ${name} has no one version in the kit to meet it.`
    );
  };
  // A lock's package carries no peers of its own: the lock resolved its
  // required peers as dependencies, so only the kit's packages have any.
  const snapshots = sortedRecord(
    [...all].map((key) => {
      const own = edgesOf(key);
      const { peerDependencies = {}, peerDependenciesMeta = {} } =
        meta.get(key) ?? {};
      const peers: [string, string][] = [];
      for (const [name, range] of Object.entries(peerDependencies)) {
        const version = kitPeer(
          key,
          name,
          peerDependenciesMeta[name]?.optional === true
        );
        if (version !== undefined) {
          if (!within(version, range)) {
            refuse(`${key}'s peer ${name}@${version} isn't within ${range}.`);
          }
          peers.push([name, version]);
        }
      }
      const lockedPeers = sharedPeers.get(key);
      if (
        lockedPeers !== undefined &&
        !sameEdges(lockedPeers, new Map(peers))
      ) {
        refuse(
          `${key} in the App's lock depends on other versions than the project installs it with.`
        );
      }
      const dependencies = sortedRecord([...own.dependencies, ...peers]);
      const optionalDependencies = sortedRecord(own.optionalDependencies);
      return [
        key,
        {
          ...(Object.keys(dependencies).length === 0 ? {} : { dependencies }),
          ...(Object.keys(optionalDependencies).length === 0
            ? {}
            : { optionalDependencies }),
          ...(required.has(key) ? {} : { optional: true }),
        },
      ];
    })
  );
  const importerEntries = (
    dir: string,
    importer: Importer
  ): Record<string, unknown> => {
    // Peers it doesn't depend on itself, installed as pnpm's
    // `autoInstallPeers` does: by their range, at the root's version.
    const peers = Object.fromEntries(
      Object.entries(importer.peerDependencies).filter(
        ([name]) =>
          !Object.hasOwn(importer.dependencies, name) &&
          !Object.hasOwn(importer.devDependencies, name)
      )
    );
    for (const [name, range] of Object.entries(peers)) {
      const version = kitVersions.get(name);
      if (version === undefined || !within(version, range)) {
        refuse(`${dir}'s peer ${name} has no version within ${range}.`);
      }
    }
    const field = (specs: Readonly<Record<string, string>>) =>
      sortedRecord(
        Object.entries(specs).map(([name, specifier]) => [
          name,
          {
            specifier,
            // An exact version, or a link, as written; a peer at the
            // kit's version.
            version: Object.hasOwn(peers, name)
              ? (kitVersions.get(name) ?? specifier)
              : specifier,
          },
        ])
      );
    const dependencies = field({ ...peers, ...importer.dependencies });
    const devDependencies = field(importer.devDependencies);
    return {
      ...(Object.keys(dependencies).length === 0 ? {} : { dependencies }),
      ...(Object.keys(devDependencies).length === 0 ? {} : { devDependencies }),
    };
  };
  const lockfile = {
    lockfileVersion: "9.0",
    settings: { autoInstallPeers: true, excludeLinksFromLockfile: false },
    importers: sortedRecord(
      importers.map(([dir, importer]) => [dir, importerEntries(dir, importer)])
    ),
    packages: sortedRecord([...all].map((key) => [key, meta.get(key)])),
    snapshots,
  };
  // JSON is YAML: written so, nothing a value holds can add structure.
  return `${JSON.stringify(lockfile, null, 2)}\n`;
};

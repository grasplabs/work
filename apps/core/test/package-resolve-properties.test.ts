import { kitPeerVersions } from "@grasp-os/compiler";
import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  graspLockSchema,
  kitPeerPackages,
  packageErrors,
  packageMaturityMs,
  resolveMaxRangeTests,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  NpmMetadata,
  NpmVersion,
} from "@grasp-os/shared/packages";
import Range from "semver/classes/range";
import rcompare from "semver/functions/rcompare";
import satisfies from "semver/functions/satisfies";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { resolveGraph } from "../src/packages/graph.ts";
import type { MetadataSource } from "../src/packages/metadata.ts";
import {
  createRangeMatcher,
  latestOf,
  pickVersion,
} from "../src/packages/pick.ts";
import realFixtureJson from "./fixtures/real-packages.json" with { type: "json" };
import { failure } from "./npm.ts";

// Property-based, real-world fixture, and adversarial tests for the bounded
// single-pass resolver (`src/packages/{graph,metadata,pick}.ts`). Pure against
// an in-memory `MetadataSource`: deterministic PRNG (never `Math.random`), no
// wall-clock assertions, work bounded by operation/read counts, all promises
// settled.

const sha512 = `sha512-${"A".repeat(86)}==`;
const matureAt = "2026-01-01T00:00:00.000Z";
const futureAt = "2099-01-01T00:00:00.000Z";

const compactVersionSchema = z.object({
  v: z.string(),
  at: z.string(),
  d: z.record(z.string(), z.string()).optional(),
  od: z.record(z.string(), z.string()).optional(),
  p: z.record(z.string(), z.string()).optional(),
  op: z.array(z.string()).optional(),
  dep: z.boolean().optional(),
});

const realFixtureSchema = z.object({
  now: z.string(),
  requests: z.record(
    z.string(),
    z.object({
      requested: z.record(z.string(), z.string()),
      direct: z.record(z.string(), z.string()),
      packageCount: z.number(),
    })
  ),
  packages: z.record(
    z.string(),
    z.object({
      latest: z.string().nullable(),
      versions: z.array(compactVersionSchema),
    })
  ),
});

const realFixture = realFixtureSchema.parse(realFixtureJson);

const release = (
  version: string,
  extra: Partial<NpmVersion> = {}
): NpmVersion => ({
  version,
  publishedAt: matureAt,
  integrity: sha512,
  license: "MIT",
  dependencies: {},
  optionalDependencies: {},
  peerDependencies: {},
  optionalPeers: [],
  bundlesDependencies: false,
  installScripts: [],
  gypfile: false,
  os: [],
  cpu: [],
  deprecated: false,
  ...extra,
});

const metaOf = (
  name: string,
  versions: NpmVersion[],
  latest: string | null = versions.at(-1)?.version ?? null
): NpmMetadata => ({ name, latest, versions });

const registryOf = (catalog: ReadonlyMap<string, NpmMetadata>) => {
  const reads: string[] = [];
  const connect: MetadataSource = {
    npmMetadata: async (name: string): Promise<NpmMetadata> => {
      reads.push(name);
      const found = catalog.get(name);
      if (found === undefined) {
        throw packageErrors.create("package.not_found", { package: name });
      }
      return await Promise.resolve(found);
    },
  };
  return { connect, reads };
};

/**
 * Reverses completion order of every concurrent pair of fetches using
 * microtasks only (no timers; every promise settles).
 */
const reversedFetchRegistryOf = (catalog: ReadonlyMap<string, NpmMetadata>) => {
  const reads: string[] = [];
  let releaseFirst: ((value: boolean) => void) | undefined;
  const connect: MetadataSource = {
    npmMetadata: async (name: string): Promise<NpmMetadata> => {
      reads.push(name);
      const found = catalog.get(name);
      if (found === undefined) {
        throw packageErrors.create("package.not_found", { package: name });
      }
      if (releaseFirst === undefined) {
        const deferred = Promise.withResolvers<boolean>();
        releaseFirst = deferred.resolve;
        queueMicrotask(() => {
          if (releaseFirst === deferred.resolve) {
            releaseFirst = undefined;
            deferred.resolve(true);
          }
        });
        await deferred.promise;
      } else {
        const wake = releaseFirst;
        releaseFirst = undefined;
        queueMicrotask(() => {
          wake(true);
        });
      }
      return found;
    },
  };
  return { connect, reads };
};

const meetsRange = (version: string, range: string): boolean =>
  range === "*" || range === "" || satisfies(version, range);

const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

const withFixedNow = async <T>(
  nowIso: string,
  run: () => Promise<T>
): Promise<T> => {
  const realNow = Date.now;
  const fixed = Date.parse(nowIso);
  Date.now = () => fixed;
  try {
    return await run();
  } finally {
    Date.now = realNow;
  }
};

/** Counts `Range.prototype.test` calls during `run` without touching production code. */
const countingRangeTests = async <T>(
  run: () => Promise<T>
): Promise<{ result: T; rangeTests: number }> => {
  let rangeTests = 0;
  // oxlint-disable-next-line typescript/unbound-method -- bound via .call(this) in spy below
  const original = Range.prototype.test;
  const spy = vi.spyOn(Range.prototype, "test").mockImplementation(function spy(
    this: Range,
    version
  ) {
    rangeTests += 1;
    return original.call(this, version);
  });
  try {
    const result = await run();
    return { result, rangeTests };
  } finally {
    spy.mockRestore();
  }
};

const expandFixtureCatalog = (): Map<string, NpmMetadata> => {
  const map = new Map<string, NpmMetadata>();
  for (const [name, entry] of Object.entries(realFixture.packages)) {
    map.set(
      name,
      metaOf(
        name,
        entry.versions.map((ver) =>
          release(ver.v, {
            publishedAt: ver.at,
            dependencies: ver.d ?? {},
            optionalDependencies: ver.od ?? {},
            peerDependencies: ver.p ?? {},
            optionalPeers: ver.op ?? [],
            deprecated: ver.dep === true,
          })
        ),
        entry.latest
      )
    );
  }
  return map;
};

/** Deterministic Park-Miller LCG (never uses `Math.random`). */
const prng = (seed: number) => {
  let state = (Math.abs(Math.trunc(seed)) % 2_147_483_646) + 1;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

const checkPackageEdges = (
  locked: LockedPackage,
  rel: NpmVersion
): string[] => {
  const violations: string[] = [];
  for (const [dep, range] of Object.entries(rel.dependencies)) {
    if (Object.hasOwn(rel.optionalDependencies, dep)) {
      continue;
    }
    const chosen = locked.dependencies[dep];
    if (chosen === undefined || !meetsRange(chosen, range)) {
      violations.push(`dep:${locked.name}@${locked.version}->${dep}:${range}`);
    }
  }
  for (const [peer, range] of Object.entries(rel.peerDependencies)) {
    if (
      Object.hasOwn(rel.dependencies, peer) ||
      Object.hasOwn(rel.optionalDependencies, peer)
    ) {
      continue;
    }
    const chosen = locked.dependencies[peer];
    if (rel.optionalPeers.includes(peer)) {
      if (
        chosen !== undefined &&
        !kitPeerPackages.has(peer) &&
        !meetsRange(chosen, range)
      ) {
        violations.push(
          `opt-peer:${locked.name}@${locked.version}->${peer}:${range}`
        );
      }
      continue;
    }
    if (chosen === undefined) {
      violations.push(`peer-missing:${locked.name}@${locked.version}->${peer}`);
    } else if (!kitPeerPackages.has(peer) && !meetsRange(chosen, range)) {
      violations.push(
        `peer-range:${locked.name}@${locked.version}->${peer}:${range}`
      );
    }
  }
  for (const [opt, range] of Object.entries(rel.optionalDependencies)) {
    const chosen = locked.dependencies[opt];
    if (chosen !== undefined && !meetsRange(chosen, range)) {
      violations.push(
        `opt-dep:${locked.name}@${locked.version}->${opt}:${range}`
      );
    }
  }
  return violations;
};

const invariantsOf = (
  lock: GraspLock,
  catalog: ReadonlyMap<string, NpmMetadata>,
  matureBefore: number
): string[] => {
  graspLockSchema.parse(lock);
  const violations: string[] = [];
  if (Object.keys(lock.packages).length > dependencyMaxPackages) {
    violations.push("over-cap");
  }

  for (const [name, range] of Object.entries(lock.requested)) {
    const version = lock.direct[name];
    if (version === undefined || !meetsRange(version, range)) {
      violations.push(`direct:${name}:${range}`);
    }
  }

  for (const locked of Object.values(lock.packages)) {
    if (Date.parse(locked.publishedAt) > matureBefore) {
      violations.push(`immature:${locked.name}@${locked.version}`);
    }
    if (!locked.integrity.startsWith("sha512-")) {
      violations.push(`integrity:${locked.name}@${locked.version}`);
    }
    const rel = catalog
      .get(locked.name)
      ?.versions.find((v) => v.version === locked.version);
    if (rel === undefined) {
      violations.push(`missing-rel:${locked.name}@${locked.version}`);
      continue;
    }
    violations.push(...checkPackageEdges(locked, rel));
  }
  return violations;
};

const mainEdgeList = (
  rel: NpmVersion,
  from: LockedPackage
): {
  name: string;
  range: string;
  from: LockedPackage | undefined;
  peer: boolean;
  optional: boolean;
}[] => {
  const map = new Map<
    string,
    {
      name: string;
      range: string;
      from: LockedPackage | undefined;
      peer: boolean;
      optional: boolean;
    }
  >();
  for (const [name, range] of Object.entries(rel.peerDependencies)) {
    map.set(name, {
      name,
      range,
      from,
      peer: true,
      optional: rel.optionalPeers.includes(name),
    });
  }
  for (const [name, range] of Object.entries(rel.dependencies)) {
    map.set(name, { name, range, from, peer: false, optional: false });
  }
  for (const [name, range] of Object.entries(rel.optionalDependencies)) {
    map.set(name, { name, range, from, peer: false, optional: true });
  }
  return [...map.values()];
};

/**
 * Faithful in-memory reference of `origin/main`'s BFS resolver: used by
 * property tests to guarantee we never refuse a request when `main` would
 * have produced a valid lock.
 */
const resolveMainReference = (
  catalog: ReadonlyMap<string, NpmMetadata>,
  requested: Record<string, string>,
  matureBefore: number
): { valid: boolean } => {
  const matcher = createRangeMatcher();
  const direct: Record<string, string> = {};
  const packages: Record<string, LockedPackage> = {};
  const copies = new Map<string, LockedPackage[]>();
  const metaCache = new Map<
    string,
    { usable: NpmVersion[]; tagged: NpmVersion | undefined }
  >();
  let added = 0;

  const usableOf = (name: string) => {
    const cached = metaCache.get(name);
    if (cached !== undefined) {
      return cached;
    }
    const raw = catalog.get(name);
    if (raw === undefined) {
      return null;
    }
    const usable = raw.versions.filter(
      (v) =>
        v.integrity !== null &&
        v.publishedAt !== null &&
        Date.parse(v.publishedAt) <= matureBefore
    );
    const meta = { usable, tagged: latestOf(usable, raw.latest) };
    metaCache.set(name, meta);
    return meta;
  };

  const inGraph = (edge: {
    name: string;
    range: string;
    peer: boolean;
  }): LockedPackage | undefined => {
    const named = copies.get(edge.name) ?? [];
    const own = named.find((e) => e.version === direct[edge.name]);
    const meeting =
      own !== undefined && meetsRange(own.version, edge.range)
        ? own
        : named.find((e) => meetsRange(e.version, edge.range));
    if (meeting !== undefined || !edge.peer) {
      return meeting;
    }
    return own;
  };

  let level: {
    name: string;
    range: string;
    from: LockedPackage | undefined;
    peer: boolean;
    optional: boolean;
  }[] = Object.entries(requested)
    .map(([name, range]) => ({
      name,
      range,
      from: undefined,
      peer: false,
      optional: false,
    }))
    .toSorted((a, b) => byCode(a.name, b.name));
  const peers: typeof level = [];
  const optional: typeof level = [];

  for (;;) {
    if (level.length === 0) {
      level = peers.splice(0).toSorted((a, b) => byCode(a.name, b.name));
    }
    if (level.length === 0) {
      break;
    }
    const next: typeof level = [];
    for (const edge of level) {
      let resolved = inGraph(edge);
      if (resolved === undefined) {
        const meta = usableOf(edge.name);
        const chosen =
          meta === null ? undefined : pickVersion(meta, [edge.range], matcher);
        if (
          chosen === undefined ||
          chosen.integrity === null ||
          chosen.publishedAt === null
        ) {
          return { valid: false };
        }
        const key = `${edge.name}@${chosen.version}`;
        resolved = packages[key];
        if (resolved === undefined) {
          const entry: LockedPackage = {
            name: edge.name,
            version: chosen.version,
            integrity: chosen.integrity,
            license: chosen.license,
            publishedAt: chosen.publishedAt,
            dependencies: {},
          };
          packages[key] = entry;
          copies.set(
            edge.name,
            [...(copies.get(edge.name) ?? []), entry].toSorted((a, b) =>
              rcompare(a.version, b.version)
            )
          );
          added += 1;
          if (added > dependencyMaxPackages) {
            return { valid: false };
          }
          for (const out of mainEdgeList(chosen, entry)) {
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
      }
      if (edge.from === undefined) {
        direct[edge.name] = resolved.version;
      } else {
        edge.from.dependencies[edge.name] = resolved.version;
      }
    }
    level = next.toSorted((a, b) => byCode(a.name, b.name));
  }
  for (const edge of optional) {
    const present = inGraph(edge);
    if (present !== undefined && edge.from !== undefined) {
      edge.from.dependencies[edge.name] = present.version;
    }
  }
  const lock: GraspLock = {
    lockfileVersion: 2,
    registry: "https://registry.npmjs.org",
    requested,
    direct,
    entries: Object.keys(requested),
    packages,
  };
  return { valid: invariantsOf(lock, catalog, matureBefore).length === 0 };
};

/**
 * Generates a seeded synthetic catalog with sub-major ranges (able to trigger
 * R1-type conflicts) and non-uniform per-version edges by default.
 */
const generateGraph = (
  seed: number,
  pkgCount: number,
  versionsPerPkg: number,
  options: {
    allowPeerConflict?: boolean;
    uniformEdges?: boolean;
  } = {}
) => {
  const rand = prng(seed);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(rand() * items.length)];
    if (item === undefined) {
      throw new Error("Empty pick");
    }
    return item;
  };
  const names = Array.from({ length: pkgCount }, (_, idx) => `p${idx}`);
  const majors = Math.max(2, Math.min(3, Math.ceil(versionsPerPkg / 2)));
  const versionNums: string[] = [];
  for (let i = 0; i < versionsPerPkg; i += 1) {
    const maj = (i % majors) + 1;
    const min = Math.floor(i / majors);
    versionNums.push(`${maj}.${min}.0`);
  }
  versionNums.sort();
  // Sub-major, exact, tilde, upper-bounded, and multi-major ranges so R1/R1*/R3
  // conflicts (e.g. `^1.0.0` vs `1.0.0` or `>=1.0.0 <1.2.0`) occur naturally.
  const rangePool = [
    "1.0.0",
    "1.1.0",
    "~1.0.0",
    "^1.0.0",
    "^1.1.0",
    ">=1.0.0 <1.2.0",
    "^2.0.0",
    "2.0.0",
    "^1.0.0 || ^2.0.0",
    ">=1.0.0",
    "*",
    ...(majors >= 3 ? ["^3.0.0", "3.0.0", "^2.0.0 || ^3.0.0"] : []),
  ];

  const makeEdges = (selfName: string) => {
    const dependencies: Record<string, string> = {};
    const peerDependencies: Record<string, string> = {};
    const optionalPeers: string[] = [];
    const optionalDependencies: Record<string, string> = {};
    const edgeCount = Math.floor(rand() * 4);
    for (let d = 0; d < edgeCount; d += 1) {
      const target = pick(names);
      if (target === selfName && rand() < 0.7) {
        continue;
      }
      const roll = rand();
      const range = pick(rangePool);
      if (roll < 0.52) {
        dependencies[target] = range;
      } else if (roll < 0.84) {
        peerDependencies[target] =
          options.allowPeerConflict === false ? ">=1.0.0" : range;
        if (rand() < 0.3) {
          optionalPeers.push(target);
        }
      } else {
        optionalDependencies[target] = range;
      }
    }
    return {
      dependencies,
      peerDependencies,
      optionalPeers,
      optionalDependencies,
    };
  };

  const catalog = new Map<string, NpmMetadata>();
  for (let i = 0; i < pkgCount; i += 1) {
    const name = names[i] ?? `p${i}`;
    const sharedEdges =
      options.uniformEdges === true ? makeEdges(name) : undefined;
    const versions = versionNums.map((ver, vIdx) => {
      const edges = sharedEdges ?? makeEdges(name);
      return release(ver, {
        publishedAt:
          vIdx === versionNums.length - 1 && rand() < 0.1 ? futureAt : matureAt,
        deprecated: vIdx === 1 && rand() < 0.15,
        ...edges,
      });
    });
    const latest = versions.at(-1)?.version ?? "1.0.0";
    catalog.set(name, metaOf(name, versions, latest));
  }

  const rootCount = 1 + Math.floor(rand() * Math.min(4, pkgCount));
  const requested: Record<string, string> = {};
  for (let r = 0; r < rootCount; r += 1) {
    const name = names[r] ?? `p${r}`;
    requested[name] = pick(rangePool);
  }
  return { catalog, requested };
};

/**
 * Exact backtracking oracle for small graphs with non-uniform per-version
 * edges: checks whether ANY closed graph exists (allowing multiple copies of a
 * name when consumers have disjoint ranges) where every direct request,
 * regular dep, and required peer is satisfied by a mature release.
 */
const backtrackHasValidLock = (
  catalog: ReadonlyMap<string, NpmMetadata>,
  requested: Record<string, string>,
  matureBefore: number
): boolean => {
  const usableCache = new Map<string, NpmVersion[]>();
  const usableOf = (name: string): NpmVersion[] => {
    const cached = usableCache.get(name);
    if (cached !== undefined) {
      return cached;
    }
    const list = (catalog.get(name)?.versions ?? []).filter(
      (v) =>
        v.integrity !== null &&
        v.publishedAt !== null &&
        Date.parse(v.publishedAt) <= matureBefore
    );
    usableCache.set(name, list);
    return list;
  };

  // Memoize per `name@version` whether its required subtree is satisfiable.
  const canNode = (
    name: string,
    rel: NpmVersion,
    ancestors: ReadonlySet<string>,
    memo: Map<string, boolean>
  ): boolean => {
    const key = `${name}@${rel.version}`;
    if (ancestors.has(key)) {
      return true;
    }
    const cached = memo.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const nextAnc = new Set([...ancestors, key]);
    const reqEdges: [string, string][] = [];
    for (const [dep, range] of Object.entries(rel.dependencies)) {
      if (!Object.hasOwn(rel.optionalDependencies, dep)) {
        reqEdges.push([dep, range]);
      }
    }
    for (const [peer, range] of Object.entries(rel.peerDependencies)) {
      if (
        !Object.hasOwn(rel.dependencies, peer) &&
        !Object.hasOwn(rel.optionalDependencies, peer) &&
        !rel.optionalPeers.includes(peer)
      ) {
        reqEdges.push([peer, range]);
      }
    }
    for (const [target, range] of reqEdges) {
      const ok = usableOf(target).some(
        (cand) =>
          meetsRange(cand.version, range) &&
          canNode(target, cand, nextAnc, memo)
      );
      if (!ok) {
        return false;
      }
    }
    memo.set(key, true);
    return true;
  };

  const memo = new Map<string, boolean>();
  for (const [name, range] of Object.entries(requested)) {
    const ok = usableOf(name).some(
      (cand) =>
        meetsRange(cand.version, range) && canNode(name, cand, new Set(), memo)
    );
    if (!ok) {
      return false;
    }
  }
  return true;
};

describe("real-world saved requests and full version lists", () => {
  const catalog = expandFixtureCatalog();

  it("resolves all 28 saved real requests with exact locks, unified three@0.170.0 + lowered note, and order independence", async () => {
    const summary = await withFixedNow(realFixture.now, async () => {
      const matureBefore = Date.parse(realFixture.now) - packageMaturityMs;
      const entries = Object.entries(realFixture.requests);
      return await Promise.all(
        entries.map(async ([name, expected]) => {
          const { connect, reads } = registryOf(catalog);
          const { lock, peerNotes } = await resolveGraph(
            connect,
            expected.requested,
            Object.keys(expected.requested)
          );
          const reversed = Object.fromEntries(
            Object.entries(expected.requested).toReversed()
          );
          const { connect: revConnect } = reversedFetchRegistryOf(catalog);
          const rev = await resolveGraph(
            revConnect,
            reversed,
            Object.keys(expected.requested)
          );
          return {
            name,
            directMatch:
              JSON.stringify(lock.direct) === JSON.stringify(expected.direct),
            countMatch:
              Object.keys(lock.packages).length === expected.packageCount,
            notes: peerNotes,
            readsBounded: reads.length <= dependencyMaxPackages,
            orderIndependent: JSON.stringify(rev.lock) === JSON.stringify(lock),
            violations: invariantsOf(lock, catalog, matureBefore),
            threeCopies:
              name === "three"
                ? Object.keys(lock.packages).filter((k) =>
                    k.startsWith("three@")
                  )
                : undefined,
          };
        })
      );
    });

    const problems = summary.filter(
      (row) =>
        !row.directMatch ||
        !row.countMatch ||
        (row.name !== "three" && row.notes.length !== 0) ||
        !row.readsBounded ||
        !row.orderIndependent ||
        row.violations.length > 0
    );
    const threeRow = summary.find((row) => row.name === "three");
    const threeNote = threeRow?.notes[0];

    expect({
      total: summary.length,
      problems,
      threeCopies: threeRow?.threeCopies,
      threeNotesCount: threeRow?.notes.length,
      threeLowered:
        threeNote?.kind === "lowered"
          ? {
              package: threeNote.package,
              requested: threeNote.requested,
              newest: threeNote.newest,
              resolved: threeNote.resolved,
              hasRequiredBy: threeNote.requiredBy.length > 0,
            }
          : undefined,
    }).toStrictEqual({
      total: 28,
      problems: [],
      threeCopies: ["three@0.170.0"],
      threeNotesCount: 1,
      threeLowered: {
        package: "three",
        requested: "*",
        newest: "0.187.0",
        resolved: "0.170.0",
        hasRequiredBy: true,
      },
    });
  });

  it("picks versions accurately across full real version lists (three, recharts, @tanstack/react-query)", async () => {
    const matureBefore = Date.parse(realFixture.now) - packageMaturityMs;
    const metaFor = (name: string) => {
      const raw = catalog.get(name);
      if (raw === undefined) {
        throw new Error(`Missing ${name}`);
      }
      const usable = raw.versions.filter(
        (v) =>
          v.integrity !== null &&
          v.publishedAt !== null &&
          Date.parse(v.publishedAt) <= matureBefore
      );
      return { usable, tagged: latestOf(usable, raw.latest) };
    };
    const matcher = createRangeMatcher();
    const threeMeta = metaFor("three");
    const rechartsMeta = metaFor("recharts");
    const queryMeta = metaFor("@tanstack/react-query");

    const threeResolved = await withFixedNow(
      realFixture.now,
      async () =>
        await resolveGraph(registryOf(catalog).connect, { three: "^0.160.0" }, [
          "three",
        ])
    );

    expect({
      fullListsPresent:
        (catalog.get("three")?.versions.length ?? 0) > 300 &&
        (catalog.get("recharts")?.versions.length ?? 0) > 300 &&
        (catalog.get("@tanstack/react-query")?.versions.length ?? 0) > 500,
      // `recharts` latest 3.11.3 is immature at realFixture.now -> walks back to 3.11.2.
      rechartsLatest: pickVersion(rechartsMeta, ["*"], matcher)?.version,
      // Every 2.x release of `recharts` is deprecated -> falls back to highest deprecated 2.x.
      rechartsDeprecatedV2: pickVersion(rechartsMeta, ["^2.0.0"], matcher)
        ?.deprecated,
      threeWild: pickVersion(threeMeta, ["*"], matcher)?.version,
      three0160: threeResolved.lock.direct.three,
      queryV4: pickVersion(queryMeta, ["^4.0.0"], matcher)?.version,
      queryV5: pickVersion(queryMeta, ["*"], matcher)?.version,
    }).toStrictEqual({
      fullListsPresent: true,
      rechartsLatest: "3.11.2",
      rechartsDeprecatedV2: true,
      threeWild: "0.187.0",
      three0160: "0.160.1",
      queryV4: "4.44.0",
      queryV5: "5.108.4",
    });
  });
});

describe("copy-then-verify peer resolution (R1, R1*, R2, R3)", () => {
  const fixedNow = "2026-06-01T00:00:00.000Z";

  it("(R1 & R1*) unifies transitive peer narrowings to one copy instead of refusing", async () => {
    const r1Catalog = new Map<string, NpmMetadata>([
      ["y", metaOf("y", [release("1.0.0"), release("1.5.0")])],
      [
        "z",
        metaOf("z", [release("1.0.0", { peerDependencies: { y: "1.0.0" } })]),
      ],
      [
        "a",
        metaOf("a", [
          release("1.0.0", { peerDependencies: { y: "^1", z: "^1" } }),
        ]),
      ],
    ]);
    const r1StarCatalog = new Map<string, NpmMetadata>([
      ["y", metaOf("y", [release("1.5.0"), release("2.0.0")])],
      ["z", metaOf("z", [release("1.0.0", { peerDependencies: { y: "^1" } })])],
      [
        "a",
        metaOf("a", [
          release("1.0.0", { peerDependencies: { y: "*", z: "^1" } }),
        ]),
      ],
    ]);

    const [r1, r1Star] = await withFixedNow(fixedNow, async () => [
      await resolveGraph(registryOf(r1Catalog).connect, { a: "^1" }, ["a"]),
      await resolveGraph(registryOf(r1StarCatalog).connect, { a: "^1" }, ["a"]),
    ]);

    expect({
      r1YCopies: Object.keys(r1.lock.packages).filter((k) =>
        k.startsWith("y@")
      ),
      r1ADepY: r1.lock.packages["a@1.0.0"]?.dependencies.y,
      r1ZDepY: r1.lock.packages["z@1.0.0"]?.dependencies.y,
      r1StarYCopies: Object.keys(r1Star.lock.packages).filter((k) =>
        k.startsWith("y@")
      ),
      r1StarADepY: r1Star.lock.packages["a@1.0.0"]?.dependencies.y,
      r1StarZDepY: r1Star.lock.packages["z@1.0.0"]?.dependencies.y,
    }).toStrictEqual({
      r1YCopies: ["y@1.0.0"],
      r1ADepY: "1.0.0",
      r1ZDepY: "1.0.0",
      r1StarYCopies: ["y@1.5.0"],
      r1StarADepY: "1.5.0",
      r1StarZDepY: "1.5.0",
    });
  });

  it("(R3) lowers a broad direct request to satisfy a required peer and emits a lowered agent note", async () => {
    const catalog = new Map<string, NpmMetadata>([
      ["engine", metaOf("engine", [release("1.1.0"), release("2.0.0")])],
      [
        "binding",
        metaOf("binding", [
          release("1.0.0", { peerDependencies: { engine: "^1" } }),
        ]),
      ],
    ]);

    const res = await withFixedNow(
      fixedNow,
      async () =>
        await resolveGraph(
          registryOf(catalog).connect,
          { engine: "*", binding: "^1" },
          ["engine", "binding"]
        )
    );

    expect({
      direct: res.lock.direct,
      engineCopies: Object.keys(res.lock.packages).filter((k) =>
        k.startsWith("engine@")
      ),
      bindingDep: res.lock.packages["binding@1.0.0"]?.dependencies,
      peerNotes: res.peerNotes,
    }).toStrictEqual({
      direct: { binding: "1.0.0", engine: "1.1.0" },
      engineCopies: ["engine@1.1.0"],
      bindingDep: { engine: "1.1.0" },
      peerNotes: [
        {
          kind: "lowered",
          package: "engine",
          requested: "*",
          newest: "2.0.0",
          resolved: "1.1.0",
          requiredBy: [{ package: "binding@1.0.0", range: "^1" }],
        },
      ],
    });
  });

  it("(R2) keeps two copies when disjoint non-direct peers each stay in range for their own consumers", async () => {
    const catalog = new Map<string, NpmMetadata>([
      ["engine", metaOf("engine", [release("1.0.0"), release("2.0.0")])],
      [
        "lib",
        metaOf("lib", [
          release("1.0.0", { peerDependencies: { engine: "^1" } }),
          release("2.0.0", { peerDependencies: { engine: "^2" } }),
        ]),
      ],
      [
        "wrapper",
        metaOf("wrapper", [release("1.0.0", { dependencies: { lib: "^1" } })]),
      ],
    ]);

    const res = await withFixedNow(
      fixedNow,
      async () =>
        await resolveGraph(
          registryOf(catalog).connect,
          { lib: "^2", wrapper: "^1" },
          ["lib", "wrapper"]
        )
    );

    expect({
      engineCopies: Object.keys(res.lock.packages)
        .filter((k) => k.startsWith("engine@"))
        .toSorted(),
      lib2: res.lock.packages["lib@2.0.0"]?.dependencies,
      lib1: res.lock.packages["lib@1.0.0"]?.dependencies,
    }).toStrictEqual({
      engineCopies: ["engine@1.0.0", "engine@2.0.0"],
      lib2: { engine: "2.0.0" },
      lib1: { engine: "1.0.0" },
    });
  });
});

describe("adversarial inputs and work bounds (B1, B2, W4, W5)", () => {
  it("(B1) resolves 248 dependencies onto a 5,000-version package with 12-branch ranges within a tight operation bound", async () => {
    const xVersions = Array.from({ length: 5000 }, (_, i) =>
      release(`1.0.${i}`)
    );
    const catalog = new Map<string, NpmMetadata>([
      ["x", metaOf("x", xVersions, "1.0.4999")],
    ]);
    const hubDeps: Record<string, string> = {};
    const neverMatch = Array.from(
      { length: 11 },
      (_, k) => `0.0.${k + 1}`
    ).join(" || ");
    for (let i = 0; i < 248; i += 1) {
      const name = `p${String(i).padStart(3, "0")}`;
      hubDeps[name] = "^1.0.0";
      catalog.set(
        name,
        metaOf(name, [
          release("1.0.0", {
            dependencies: { x: `${neverMatch} || <=1.0.${4998 - i}` },
          }),
        ])
      );
    }
    catalog.set(
      "hub",
      metaOf("hub", [release("1.0.0", { dependencies: hubDeps })])
    );

    const { connect, reads } = registryOf(catalog);
    const { result, rangeTests } = await countingRangeTests(
      async () =>
        await withFixedNow(
          "2026-06-01T00:00:00.000Z",
          async () => await resolveGraph(connect, { hub: "^1.0.0" }, ["hub"])
        )
    );

    expect({
      packages: Object.keys(result.lock.packages).length,
      xCopies: Object.keys(result.lock.packages).filter((k) =>
        k.startsWith("x@")
      ),
      reads: reads.length,
      boundedRangeTests: rangeTests < 150_000,
    }).toStrictEqual({
      packages: 250,
      xCopies: ["x@1.0.4751"],
      reads: 250,
      boundedRangeTests: true,
    });
  });

  it("(B2) resolves 290 densely linked q-packages and 100 peer/regular s-packages linearly in edge count", async () => {
    const catalog = new Map<string, NpmMetadata>();
    const hubPeers: Record<string, string> = {};
    const sDeps: Record<string, string> = {};
    for (let j = 0; j < 100; j += 1) {
      const sName = `s${String(j).padStart(2, "0")}`;
      catalog.set(sName, metaOf(sName, [release("1.0.0"), release("2.0.0")]));
      hubPeers[sName] = "^2.0.0";
      sDeps[sName] = "^1.0.0";
    }
    for (let k = 0; k < 290; k += 1) {
      const qName = `q${String(k).padStart(3, "0")}`;
      const deps: Record<string, string> = { ...sDeps };
      const limit = Math.min(290, k + 1 + 150);
      for (let m = k + 1; m < limit; m += 1) {
        deps[`q${String(m).padStart(3, "0")}`] = "^1.0.0";
      }
      catalog.set(
        qName,
        metaOf(qName, [release("1.0.0", { dependencies: deps })])
      );
    }
    catalog.set(
      "hub",
      metaOf("hub", [
        release("1.0.0", {
          dependencies: { q000: "^1.0.0" },
          peerDependencies: hubPeers,
        }),
      ])
    );

    const { connect, reads } = registryOf(catalog);
    const { result, rangeTests } = await countingRangeTests(
      async () =>
        await withFixedNow(
          "2026-06-01T00:00:00.000Z",
          async () => await resolveGraph(connect, { hub: "^1.0.0" }, ["hub"])
        )
    );

    expect({
      packages: Object.keys(result.lock.packages).length,
      reads: reads.length,
      boundedRangeTests: rangeTests < 150_000,
    }).toStrictEqual({
      packages: 491,
      reads: 391,
      boundedRangeTests: true,
    });
  });

  it("(W4) stops a 490-range peer group over 5,000 versions at the range-test cap with package.quota", async () => {
    const xVersions = Array.from({ length: 5000 }, (_, i) =>
      release(`1.0.${i}`)
    );
    const catalog = new Map<string, NpmMetadata>([
      ["x", metaOf("x", xVersions, "1.0.4999")],
    ]);
    const hubDeps: Record<string, string> = {};
    for (let i = 0; i < 490; i += 1) {
      const name = `p${String(i).padStart(3, "0")}`;
      hubDeps[name] = "^1.0.0";
      const range = i === 489 ? "<=1.0.0" : `>=1.0.0 <=1.0.${5000 + i}`;
      catalog.set(
        name,
        metaOf(name, [release("1.0.0", { peerDependencies: { x: range } })])
      );
    }
    catalog.set(
      "hub",
      metaOf("hub", [release("1.0.0", { dependencies: hubDeps })])
    );

    const { connect } = registryOf(catalog);
    const { result: err, rangeTests } = await countingRangeTests(
      async () =>
        await withFixedNow(
          "2026-06-01T00:00:00.000Z",
          async () =>
            await failure(resolveGraph(connect, { hub: "^1.0.0" }, ["hub"]))
        )
    );

    expect({
      code: err.code,
      bounded: rangeTests <= resolveMaxRangeTests,
    }).toStrictEqual({
      code: "package.quota",
      bounded: true,
    });
  });

  it("(W5) stops 430 packages peering 60 x 1,800-version names with 23-alternative ranges at the cap with package.quota", async () => {
    const catalog = new Map<string, NpmMetadata>();
    const targetVersions = Array.from({ length: 1800 }, (_, i) =>
      release(`1.0.${i}`)
    );
    for (let t = 0; t < 60; t += 1) {
      const tName = `y${String(t).padStart(2, "0")}`;
      catalog.set(tName, metaOf(tName, targetVersions, "1.0.1799"));
    }
    const hubDeps: Record<string, string> = {};
    for (let i = 0; i < 430; i += 1) {
      const pName = `p${String(i).padStart(3, "0")}`;
      hubDeps[pName] = "^1.0.0";
      const peerDependencies: Record<string, string> = {};
      const never = Array.from(
        { length: 22 },
        (_, k) => `0.${k}.${i + 1}`
      ).join(" || ");
      const range = i === 429 ? "<=1.0.0" : `${never} || >=1.0.0`;
      for (let t = 0; t < 60; t += 1) {
        peerDependencies[`y${String(t).padStart(2, "0")}`] = range;
      }
      catalog.set(
        pName,
        metaOf(pName, [release("1.0.0", { peerDependencies })])
      );
    }
    catalog.set(
      "hub",
      metaOf("hub", [release("1.0.0", { dependencies: hubDeps })])
    );

    const { connect } = registryOf(catalog);
    const { result: err, rangeTests } = await countingRangeTests(
      async () =>
        await withFixedNow(
          "2026-06-01T00:00:00.000Z",
          async () =>
            await failure(resolveGraph(connect, { hub: "^1.0.0" }, ["hub"]))
        )
    );

    // Charging comparator-set count (23 per range) stops well under 70k calls.
    expect({
      code: err.code,
      boundedCalls: rangeTests <= Math.ceil(resolveMaxRangeTests / 23) + 1000,
    }).toStrictEqual({
      code: "package.quota",
      boundedCalls: true,
    });
  });

  it("resolves a chain of 10 packages linked by optional peers without refusing", async () => {
    const catalog = new Map<string, NpmMetadata>();
    const requested: Record<string, string> = {};
    for (let i = 0; i < 10; i += 1) {
      const name = `c${i}`;
      requested[name] = "*";
      const next = i < 9 ? `c${i + 1}` : undefined;
      catalog.set(
        name,
        metaOf(name, [
          release("1.0.0", {
            peerDependencies: next === undefined ? {} : { [next]: "^1.0.0" },
            optionalPeers: next === undefined ? [] : [next],
          }),
          release("2.0.0", {
            peerDependencies: next === undefined ? {} : { [next]: "^1.0.0" },
            optionalPeers: next === undefined ? [] : [next],
          }),
        ])
      );
    }

    const { connect } = registryOf(catalog);
    const { lock } = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () => await resolveGraph(connect, requested, Object.keys(requested))
    );

    expect(Object.keys(lock.packages)).toHaveLength(10);
  });

  it("resolves optional-peer narrowing traps like {p1:'*', p3:'^2||^3'} without refusing", async () => {
    const catalog = new Map<string, NpmMetadata>([
      [
        "p1",
        metaOf("p1", [release("1.0.0"), release("1.5.0"), release("2.0.0")]),
      ],
      [
        "p3",
        metaOf("p3", [
          release("1.0.0", {
            peerDependencies: { p1: ">=1.1.0 <3" },
            optionalPeers: ["p1"],
          }),
          release("2.1.0", {
            peerDependencies: { p1: "1.0.0" },
            optionalPeers: ["p1"],
          }),
        ]),
      ],
    ]);

    const { connect } = registryOf(catalog);
    const { lock } = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () =>
        await resolveGraph(connect, { p1: "*", p3: "^2 || ^3" }, ["p1", "p3"])
    );

    expect({
      direct: lock.direct,
      p3Deps: lock.packages["p3@2.1.0"]?.dependencies,
    }).toStrictEqual({
      direct: { p1: "2.0.0", p3: "2.1.0" },
      p3Deps: {},
    });
  });

  it("handles cycles and complete cliques cleanly within linear read bounds", async () => {
    const catalog = new Map<string, NpmMetadata>();
    const cliqueNames = Array.from({ length: 12 }, (_, i) => `k${i}`);
    for (const name of cliqueNames) {
      const deps: Record<string, string> = {};
      for (const other of cliqueNames) {
        deps[other] = "^1.0.0";
      }
      catalog.set(
        name,
        metaOf(name, [release("1.0.0", { dependencies: deps })])
      );
    }

    const { connect, reads } = registryOf(catalog);
    const { lock } = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () => await resolveGraph(connect, { k0: "^1.0.0" }, ["k0"])
    );

    expect({
      packages: Object.keys(lock.packages).length,
      reads: reads.length,
    }).toStrictEqual({
      packages: 12,
      reads: 12,
    });
  });
});

describe("property-based invariants, backtracking oracle, and parity with main", () => {
  const fixedNow = "2026-06-01T00:00:00.000Z";
  const matureBefore = Date.parse(fixedNow) - packageMaturityMs;

  it("matches the backtracking oracle and never refuses a request where main produces a valid lock across 120 small non-uniform graphs", async () => {
    const results = await withFixedNow(
      fixedNow,
      async () =>
        await Promise.all(
          Array.from({ length: 120 }, async (_, i) => {
            const { catalog, requested } = generateGraph(3000 + i, 5, 4);
            const oracleSolvable = backtrackHasValidLock(
              catalog,
              requested,
              matureBefore
            );
            const mainRef = resolveMainReference(
              catalog,
              requested,
              matureBefore
            );
            const { connect } = registryOf(catalog);
            try {
              const { lock } = await resolveGraph(
                connect,
                requested,
                Object.keys(requested)
              );
              const violations = invariantsOf(lock, catalog, matureBefore);
              return {
                seed: 3000 + i,
                resolved: true,
                mainValid: mainRef.valid,
                violations,
                // Must never resolve an unsatisfiable graph.
                unsound: !oracleSolvable,
                regressionAgainstMain: false,
              };
            } catch (error) {
              const code = packageErrors.codeOf(error);
              return {
                seed: 3000 + i,
                resolved: false,
                mainValid: mainRef.valid,
                violations:
                  code === "package.conflict" || code === "package.unresolvable"
                    ? []
                    : [`unexpected:${String(code)}`],
                unsound: false,
                // Must never refuse a satisfiable request when main produced a valid lock.
                regressionAgainstMain: oracleSolvable && mainRef.valid,
              };
            }
          })
        )
    );

    const bad = results.filter(
      (r) => r.unsound || r.regressionAgainstMain || r.violations.length > 0
    );
    expect({
      bad,
      resolvedCount: results.filter((r) => r.resolved).length > 30,
      refusedCount: results.filter((r) => !r.resolved).length > 5,
    }).toStrictEqual({
      bad: [],
      resolvedCount: true,
      refusedCount: true,
    });
  });

  it("satisfies range soundness, order/fetch independence, and zero regressions vs main across 60 large non-uniform graphs (32 names x 12 versions)", async () => {
    const outcomes = await withFixedNow(
      fixedNow,
      async () =>
        await Promise.all(
          Array.from({ length: 60 }, async (_, i) => {
            const { catalog, requested } = generateGraph(5000 + i, 32, 12);
            const mainRef = resolveMainReference(
              catalog,
              requested,
              matureBefore
            );
            const reversed = Object.fromEntries(
              Object.entries(requested).toReversed()
            );
            const { connect, reads } = registryOf(catalog);
            const { connect: revConnect } = reversedFetchRegistryOf(catalog);
            try {
              const { lock } = await resolveGraph(
                connect,
                requested,
                Object.keys(requested)
              );
              const rev = await resolveGraph(
                revConnect,
                reversed,
                Object.keys(requested)
              );
              return {
                seed: 5000 + i,
                kind: "resolved" as const,
                readsBounded: reads.length <= dependencyMaxPackages,
                deterministic:
                  JSON.stringify(rev.lock) === JSON.stringify(lock),
                violations: invariantsOf(lock, catalog, matureBefore),
                regressionAgainstMain: false,
              };
            } catch (error) {
              const code = packageErrors.codeOf(error);
              const revErr = await failure(
                resolveGraph(revConnect, reversed, Object.keys(requested))
              );
              return {
                seed: 5000 + i,
                kind: "refused" as const,
                readsBounded: reads.length <= dependencyMaxPackages,
                deterministic: revErr.code === code,
                violations:
                  code === "package.conflict" || code === "package.unresolvable"
                    ? []
                    : [`unexpected:${String(code)}`],
                regressionAgainstMain: mainRef.valid,
              };
            }
          })
        )
    );

    const bad = outcomes.filter(
      (o) =>
        !o.readsBounded ||
        !o.deterministic ||
        o.violations.length > 0 ||
        o.regressionAgainstMain
    );
    expect({
      bad,
      hasResolved: outcomes.some((o) => o.kind === "resolved"),
      hasRefused: outcomes.some((o) => o.kind === "refused"),
    }).toStrictEqual({
      bad: [],
      hasResolved: true,
      hasRefused: true,
    });
  });
});

describe("caps, determinism at budget edge, kit peer rule, and conflict refusal", () => {
  it("enforces the 500-read cap before fetching the 501st package", async () => {
    const catalog = new Map<string, NpmMetadata>();
    const requested: Record<string, string> = {};
    for (let i = 0; i < dependencyMaxPackages + 5; i += 1) {
      const name = `pkg-${String(i).padStart(4, "0")}`;
      catalog.set(name, metaOf(name, [release("1.0.0")]));
      requested[name] = "^1.0.0";
    }

    const { connect, reads } = registryOf(catalog);
    const err = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () =>
        await failure(resolveGraph(connect, requested, Object.keys(requested)))
    );

    expect({
      code: err.code,
      reads: reads.length,
    }).toStrictEqual({
      code: "package.quota",
      reads: dependencyMaxPackages,
    });
  });

  it("refuses over the metadata byte budget deterministically regardless of fetch completion order", async () => {
    // Each package has 5,000 releases with 20 deps (~11.45 MB estimated), so 5 exceed 48 MiB.
    const bigVersions = (tag: number): NpmVersion[] => {
      const deps: Record<string, string> = {};
      for (let d = 0; d < 20; d += 1) {
        deps[`shared-dep-${d}`] = "^1.0.0";
      }
      return Array.from({ length: 5000 }, (_, i) =>
        release(`1.0.${i}`, {
          dependencies: i === 4999 ? {} : deps,
          license: `MIT-${tag}`,
        })
      );
    };
    const catalog = new Map<string, NpmMetadata>();
    for (let i = 0; i < 6; i += 1) {
      catalog.set(`big-${i}`, metaOf(`big-${i}`, bigVersions(i), "1.0.4999"));
    }
    // `big-3b` sorts right before `big-4` in the same 2-wide prefetch batch:
    // even when `big-4` finishes fetching first, `big-3b` is evaluated first and
    // fails deterministically with `package.unresolvable`.
    catalog.set("big-3b", metaOf("big-3b", [release("1.0.0")]));
    const requestedOver = Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [`big-${i}`, "^1.0.0"])
    );
    const requestedEdge = {
      "big-0": "^1.0.0",
      "big-1": "^1.0.0",
      "big-2": "^1.0.0",
      "big-3": "^1.0.0",
      "big-3b": "^9.0.0",
      "big-4": "^1.0.0",
    };

    const [overFwd, overRev, edgeFwd, edgeRev] = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () => [
        await failure(
          resolveGraph(
            registryOf(catalog).connect,
            requestedOver,
            Object.keys(requestedOver)
          )
        ),
        await failure(
          resolveGraph(
            reversedFetchRegistryOf(catalog).connect,
            requestedOver,
            Object.keys(requestedOver)
          )
        ),
        await failure(
          resolveGraph(
            registryOf(catalog).connect,
            requestedEdge,
            Object.keys(requestedEdge)
          )
        ),
        await failure(
          resolveGraph(
            reversedFetchRegistryOf(catalog).connect,
            requestedEdge,
            Object.keys(requestedEdge)
          )
        ),
      ]
    );

    expect({
      budgetBytes: resolveMetadataMaxBytes,
      overFwd: overFwd.code,
      overRev: overRev.code,
      edgeFwd: edgeFwd.code,
      edgeRev: edgeRev.code,
    }).toStrictEqual({
      budgetBytes: 48 * 1024 * 1024,
      overFwd: "package.quota",
      overRev: "package.quota",
      edgeFwd: "package.unresolvable",
      edgeRev: "package.unresolvable",
    });
  });

  it("applies the single kit rule: React 18-only package emits peerNote without refusing; react-dom peer on react produces no note", async () => {
    const catalog = new Map<string, NpmMetadata>([
      ["react", metaOf("react", [release("18.3.1"), release("19.3.1")])],
      [
        "react-dom",
        metaOf("react-dom", [
          release("18.3.1", { peerDependencies: { react: "^18.3.1" } }),
          release("19.3.1", { peerDependencies: { react: "^19.3.1" } }),
        ]),
      ],
      [
        "legacy-ui",
        metaOf("legacy-ui", [
          release("1.0.0", { peerDependencies: { react: "^18.0.0" } }),
        ]),
      ],
    ]);

    const [withDirect, withoutDirect, kitOnly] = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () => [
        await resolveGraph(
          registryOf(catalog).connect,
          { "legacy-ui": "^1.0.0", react: "^19.0.0" },
          ["legacy-ui"]
        ),
        await resolveGraph(
          registryOf(catalog).connect,
          { "legacy-ui": "^1.0.0" },
          ["legacy-ui"]
        ),
        await resolveGraph(
          registryOf(catalog).connect,
          { react: "^18.0.0", "react-dom": "^19.0.0" },
          ["react", "react-dom"]
        ),
      ]
    );

    expect({
      directReact: withDirect.lock.packages["legacy-ui@1.0.0"]?.dependencies,
      directNotes: withDirect.peerNotes,
      peerReact: withoutDirect.lock.packages["legacy-ui@1.0.0"]?.dependencies,
      peerNotes: withoutDirect.peerNotes,
      kitOnlyDeps: kitOnly.lock.packages["react-dom@19.3.1"]?.dependencies,
      kitOnlyNotes: kitOnly.peerNotes,
    }).toStrictEqual({
      directReact: { react: "19.3.1" },
      directNotes: [
        {
          kind: "kit",
          package: "legacy-ui@1.0.0",
          peer: "react",
          range: "^18.0.0",
          provided: kitPeerVersions.react,
        },
      ],
      peerReact: { react: "18.3.1" },
      peerNotes: [
        {
          kind: "kit",
          package: "legacy-ui@1.0.0",
          peer: "react",
          range: "^18.0.0",
          provided: kitPeerVersions.react,
        },
      ],
      kitOnlyDeps: { react: "18.3.1" },
      kitOnlyNotes: [],
    });
  });

  it("refuses direct-vs-peer incompatibility with exact names and ranges, while keeping disjoint non-direct peers as separate copies", async () => {
    const catalog = new Map<string, NpmMetadata>([
      ["core-lib", metaOf("core-lib", [release("1.0.0"), release("2.0.0")])],
      [
        "plug-a",
        metaOf("plug-a", [
          release("1.0.0", { peerDependencies: { "core-lib": "^1.0.0" } }),
        ]),
      ],
      [
        "plug-b",
        metaOf("plug-b", [
          release("1.0.0", { peerDependencies: { "core-lib": "^2.0.0" } }),
        ]),
      ],
    ]);

    const [peerVsDirect, peerVsPeer] = await withFixedNow(
      "2026-06-01T00:00:00.000Z",
      async () => [
        await failure(
          resolveGraph(
            registryOf(catalog).connect,
            { "plug-a": "^1.0.0", "core-lib": "^2.0.0" },
            ["plug-a"]
          )
        ),
        await resolveGraph(
          registryOf(catalog).connect,
          { "plug-a": "^1.0.0", "plug-b": "^1.0.0" },
          ["plug-a", "plug-b"]
        ),
      ]
    );

    expect({
      directCode: peerVsDirect.code,
      directDetails: peerVsDirect.details,
      plugADeps: peerVsPeer.lock.packages["plug-a@1.0.0"]?.dependencies,
      plugBDeps: peerVsPeer.lock.packages["plug-b@1.0.0"]?.dependencies,
    }).toStrictEqual({
      directCode: "package.conflict",
      directDetails: {
        package: "core-lib",
        version: "2.0.0",
        needs: [
          { by: "the source", range: "^2.0.0" },
          { by: "plug-a@1.0.0", range: "^1.0.0" },
        ],
      },
      plugADeps: { "core-lib": "1.0.0" },
      plugBDeps: { "core-lib": "2.0.0" },
    });
  });
});

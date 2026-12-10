import { kitPeerVersions } from "@grasp-os/compiler";
import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  graspLockSchema,
  kitPeerPackages,
  packageTypesLockSchema,
  packageErrors,
  packageMaturityMs,
  resolveMaxRangeTests,
  resolveMaxUnifyPasses,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  NpmMetadata,
  NpmVersion,
} from "@grasp-os/shared/packages";
import Range from "semver/classes/range";
import satisfies from "semver/functions/satisfies";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { resolveGraph, resolveTypes } from "../src/packages/graph.ts";
import { pareMeta } from "../src/packages/metadata.ts";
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
  // As npm resolves them, which adds no types: the graphs compared are npm's.
  typed: true,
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

const checkPeerEdge = (
  locked: LockedPackage,
  peer: string,
  range: string,
  optional: boolean,
  direct: Record<string, string>,
  parentsOf: ReadonlyMap<string, readonly LockedPackage[]>
): string[] => {
  const fromKey = `${locked.name}@${locked.version}`;
  const chosen = locked.dependencies[peer];
  if (optional) {
    return chosen !== undefined &&
      !kitPeerPackages.has(peer) &&
      !meetsRange(chosen, range)
      ? [`opt-peer:${fromKey}->${peer}:${range}`]
      : [];
  }
  if (chosen === undefined) {
    return [`peer-missing:${fromKey}->${peer}`];
  }
  if (kitPeerPackages.has(peer)) {
    return [];
  }
  const violations: string[] = [];
  if (!meetsRange(chosen, range)) {
    violations.push(`peer-range:${fromKey}->${peer}:${range}`);
  }
  // Parent-scoped peer rule: a required non-kit peer may link a copy other
  // than the App's direct one only if the peering package is not itself
  // directly requested and every package linking it links that same copy.
  if (Object.hasOwn(direct, peer) && chosen !== direct[peer]) {
    const directSelf = Object.hasOwn(direct, locked.name)
      ? direct[locked.name]
      : undefined;
    const parents = parentsOf.get(fromKey);
    const parentScoped =
      directSelf !== locked.version &&
      parents !== undefined &&
      parents.length > 0 &&
      parents.every((parent) => parent.dependencies[peer] === chosen);
    if (!parentScoped) {
      violations.push(
        `peer-direct:${fromKey}->${peer}@${chosen}!=${direct[peer]}`
      );
    }
  }
  return violations;
};

const checkPackageEdges = (
  locked: LockedPackage,
  rel: NpmVersion,
  direct: Record<string, string>,
  parentsOf: ReadonlyMap<string, readonly LockedPackage[]>
): string[] => {
  const violations: string[] = [];
  const fromKey = `${locked.name}@${locked.version}`;
  for (const [dep, range] of Object.entries(rel.dependencies)) {
    if (Object.hasOwn(rel.optionalDependencies, dep)) {
      continue;
    }
    const chosen = locked.dependencies[dep];
    if (chosen === undefined || !meetsRange(chosen, range)) {
      violations.push(`dep:${fromKey}->${dep}:${range}`);
    }
  }
  for (const [peer, range] of Object.entries(rel.peerDependencies)) {
    if (
      Object.hasOwn(rel.dependencies, peer) ||
      Object.hasOwn(rel.optionalDependencies, peer)
    ) {
      continue;
    }
    violations.push(
      ...checkPeerEdge(
        locked,
        peer,
        range,
        rel.optionalPeers.includes(peer),
        direct,
        parentsOf
      )
    );
  }
  for (const [opt, range] of Object.entries(rel.optionalDependencies)) {
    const chosen = locked.dependencies[opt];
    if (chosen !== undefined && !meetsRange(chosen, range)) {
      violations.push(`opt-dep:${fromKey}->${opt}:${range}`);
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

  const parentsOf = new Map<string, LockedPackage[]>();
  for (const parent of Object.values(lock.packages)) {
    for (const [dep, ver] of Object.entries(parent.dependencies)) {
      const target = `${dep}@${ver}`;
      const list = parentsOf.get(target);
      if (list === undefined) {
        parentsOf.set(target, [parent]);
      } else {
        list.push(parent);
      }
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
    violations.push(...checkPackageEdges(locked, rel, lock.direct, parentsOf));
  }
  return violations;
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
  const directEntries = Object.entries(requested);
  const directCandidates = directEntries.map(([name, range]) => ({
    name,
    cands: usableOf(name).filter(
      (cand) =>
        meetsRange(cand.version, range) && canNode(name, cand, new Set(), memo)
    ),
  }));
  if (directCandidates.some(({ cands }) => cands.length === 0)) {
    return false;
  }

  // Search direct version assignments: any directly requested package whose
  // required non-kit peer is also directly requested must accept that copy.
  const chosenDirect = new Map<string, NpmVersion>();
  const searchDirect = (idx: number): boolean => {
    if (idx === directCandidates.length) {
      for (const rel of chosenDirect.values()) {
        for (const [peer, range] of Object.entries(rel.peerDependencies)) {
          if (
            Object.hasOwn(rel.dependencies, peer) ||
            Object.hasOwn(rel.optionalDependencies, peer) ||
            rel.optionalPeers.includes(peer) ||
            kitPeerPackages.has(peer)
          ) {
            continue;
          }
          const directPeer = chosenDirect.get(peer);
          if (
            directPeer !== undefined &&
            !meetsRange(directPeer.version, range)
          ) {
            return false;
          }
        }
      }
      return true;
    }
    const item = directCandidates[idx];
    if (item === undefined) {
      return false;
    }
    for (const cand of item.cands) {
      chosenDirect.set(item.name, cand);
      if (searchDirect(idx + 1)) {
        return true;
      }
    }
    chosenDirect.delete(item.name);
    return false;
  };
  return searchDirect(0);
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

  it("ignores constraints from discarded copies during unification in both forward and mirror name orders, including transitive-only and cyclic discarded subgraphs", async () => {
    // Original finding: `a` sorts before `y`; lowering `a` to 1.0.0 discards
    // `a@2.0.0` (which depended on `y: ^2`), unblocking `y` to lower to 1.0.0.
    const forwardCatalog = new Map<string, NpmMetadata>([
      [
        "a",
        metaOf("a", [
          release("1.0.0"),
          release("2.0.0", { dependencies: { y: "^2" } }),
        ]),
      ],
      [
        "p",
        metaOf("p", [
          release("1.0.0", { peerDependencies: { a: "^1", y: "^1" } }),
        ]),
      ],
      ["y", metaOf("y", [release("1.0.0"), release("2.0.0")])],
    ]);

    // Mirror image: dependent `b` sorts before `z` whose discarded copy `z@2`
    // depends on `b: ^2`; a second pass unifies `b` after `z@2` is pruned.
    const mirrorCatalog = new Map<string, NpmMetadata>([
      ["b", metaOf("b", [release("1.0.0"), release("2.0.0")])],
      [
        "p",
        metaOf("p", [
          release("1.0.0", { peerDependencies: { b: "^1", z: "^1" } }),
        ]),
      ],
      [
        "z",
        metaOf("z", [
          release("1.0.0"),
          release("2.0.0", { dependencies: { b: "^2" } }),
        ]),
      ],
    ]);

    // Transitive-only helper: `z@2` -> `h@1` -> `b: ^2` (so `h@1` is only
    // reachable through the discarded `z@2`, and `b` sorts before both).
    const transitiveCatalog = new Map<string, NpmMetadata>([
      ["b", metaOf("b", [release("1.0.0"), release("2.0.0")])],
      ["h", metaOf("h", [release("1.0.0", { dependencies: { b: "^2" } })])],
      [
        "p",
        metaOf("p", [
          release("1.0.0", { peerDependencies: { b: "^1", z: "^1" } }),
        ]),
      ],
      [
        "z",
        metaOf("z", [
          release("1.0.0"),
          release("2.0.0", { dependencies: { h: "^1" } }),
        ]),
      ],
    ]);

    // Discarded cyclic subgraph: `z@2` -> `x@1` <-> `w@1` -> `b: ^2`; once
    // `z@2` is discarded, the unreachable cycle `{x@1, w@1}` must also die
    // before `b` is decided.
    const cyclicCatalog = new Map<string, NpmMetadata>([
      ["b", metaOf("b", [release("1.0.0"), release("2.0.0")])],
      [
        "p",
        metaOf("p", [
          release("1.0.0", { peerDependencies: { b: "^1", z: "^1" } }),
        ]),
      ],
      [
        "w",
        metaOf("w", [release("1.0.0", { dependencies: { b: "^2", x: "^1" } })]),
      ],
      ["x", metaOf("x", [release("1.0.0", { dependencies: { w: "^1" } })])],
      [
        "z",
        metaOf("z", [
          release("1.0.0"),
          release("2.0.0", { dependencies: { x: "^1" } }),
        ]),
      ],
    ]);

    const matureBefore = Date.parse(fixedNow) - packageMaturityMs;
    const [forward, mirror, mirrorRev, transitive, cyclic] = await withFixedNow(
      fixedNow,
      async () => [
        await resolveGraph(
          registryOf(forwardCatalog).connect,
          { a: "*", p: "^1", y: "*" },
          ["a", "p", "y"]
        ),
        await resolveGraph(
          registryOf(mirrorCatalog).connect,
          { b: "*", p: "^1", z: "*" },
          ["b", "p", "z"]
        ),
        await resolveGraph(
          reversedFetchRegistryOf(mirrorCatalog).connect,
          { z: "*", p: "^1", b: "*" },
          ["b", "p", "z"]
        ),
        await resolveGraph(
          registryOf(transitiveCatalog).connect,
          { b: "*", p: "^1", z: "*" },
          ["b", "p", "z"]
        ),
        await resolveGraph(
          registryOf(cyclicCatalog).connect,
          { b: "*", p: "^1", z: "*" },
          ["b", "p", "z"]
        ),
      ]
    );

    expect({
      forwardDirect: forward.lock.direct,
      forwardPkgs: Object.keys(forward.lock.packages).toSorted(),
      forwardNotes: forward.peerNotes,
      forwardViolations: invariantsOf(
        forward.lock,
        forwardCatalog,
        matureBefore
      ),
      mirrorDirect: mirror.lock.direct,
      mirrorPkgs: Object.keys(mirror.lock.packages).toSorted(),
      mirrorNotes: mirror.peerNotes,
      mirrorDeterministic:
        JSON.stringify(mirrorRev.lock) === JSON.stringify(mirror.lock) &&
        JSON.stringify(mirrorRev.peerNotes) ===
          JSON.stringify(mirror.peerNotes),
      mirrorViolations: invariantsOf(mirror.lock, mirrorCatalog, matureBefore),
      transitiveDirect: transitive.lock.direct,
      transitivePkgs: Object.keys(transitive.lock.packages).toSorted(),
      transitiveViolations: invariantsOf(
        transitive.lock,
        transitiveCatalog,
        matureBefore
      ),
      cyclicDirect: cyclic.lock.direct,
      cyclicPkgs: Object.keys(cyclic.lock.packages).toSorted(),
      cyclicViolations: invariantsOf(cyclic.lock, cyclicCatalog, matureBefore),
    }).toStrictEqual({
      forwardDirect: { a: "1.0.0", p: "1.0.0", y: "1.0.0" },
      forwardPkgs: ["a@1.0.0", "p@1.0.0", "y@1.0.0"],
      forwardNotes: [
        {
          kind: "lowered",
          package: "a",
          requested: "*",
          newest: "2.0.0",
          resolved: "1.0.0",
          requiredBy: [{ package: "p@1.0.0", range: "^1" }],
        },
        {
          kind: "lowered",
          package: "y",
          requested: "*",
          newest: "2.0.0",
          resolved: "1.0.0",
          requiredBy: [{ package: "p@1.0.0", range: "^1" }],
        },
      ],
      forwardViolations: [],
      mirrorDirect: { b: "1.0.0", p: "1.0.0", z: "1.0.0" },
      mirrorPkgs: ["b@1.0.0", "p@1.0.0", "z@1.0.0"],
      mirrorNotes: [
        {
          kind: "lowered",
          package: "b",
          requested: "*",
          newest: "2.0.0",
          resolved: "1.0.0",
          requiredBy: [{ package: "p@1.0.0", range: "^1" }],
        },
        {
          kind: "lowered",
          package: "z",
          requested: "*",
          newest: "2.0.0",
          resolved: "1.0.0",
          requiredBy: [{ package: "p@1.0.0", range: "^1" }],
        },
      ],
      mirrorDeterministic: true,
      mirrorViolations: [],
      transitiveDirect: { b: "1.0.0", p: "1.0.0", z: "1.0.0" },
      transitivePkgs: ["b@1.0.0", "p@1.0.0", "z@1.0.0"],
      transitiveViolations: [],
      cyclicDirect: { b: "1.0.0", p: "1.0.0", z: "1.0.0" },
      cyclicPkgs: ["b@1.0.0", "p@1.0.0", "z@1.0.0"],
      cyclicViolations: [],
    });
  });
});

const buildChain = (count: number) => {
  const catalog = new Map<string, NpmMetadata>();
  const requested: Record<string, string> = { p: "^1" };
  const peers: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) {
    const name = `n${String(i).padStart(2, "0")}`;
    requested[name] = "*";
    peers[name] = "^1";
    const v2Deps: Record<string, string> =
      i === 0 ? {} : { [`n${String(i - 1).padStart(2, "0")}`]: "^2" };
    catalog.set(
      name,
      metaOf(name, [
        release("1.0.0"),
        release("2.0.0", { dependencies: v2Deps }),
      ])
    );
  }
  catalog.set(
    "p",
    metaOf("p", [release("1.0.0", { peerDependencies: peers })])
  );
  return { catalog, requested };
};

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

  it("(B2) resolves 290 densely linked q-packages and 100 peer/regular s-packages within read and range-test bounds", async () => {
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

  it("resolves an 8-deep worst-order chain at resolveMaxUnifyPasses and refuses a 9-deep chain with package.conflict", async () => {
    const fixedNow = "2026-06-01T00:00:00.000Z";
    const matureBefore = Date.parse(fixedNow) - packageMaturityMs;

    const atCap = buildChain(resolveMaxUnifyPasses);
    const overCap = buildChain(resolveMaxUnifyPasses + 1);
    const [resolved, refused] = await withFixedNow(fixedNow, async () => [
      await resolveGraph(
        registryOf(atCap.catalog).connect,
        atCap.requested,
        Object.keys(atCap.requested)
      ),
      await failure(
        resolveGraph(
          registryOf(overCap.catalog).connect,
          overCap.requested,
          Object.keys(overCap.requested)
        )
      ),
    ]);

    expect({
      cap: resolveMaxUnifyPasses,
      atCapPackages: Object.keys(resolved.lock.packages).length,
      atCapAllV1: Object.values(resolved.lock.direct).every(
        (ver) => ver === "1.0.0"
      ),
      atCapViolations: invariantsOf(resolved.lock, atCap.catalog, matureBefore),
      overCapCode: refused.code,
      overCapPackage: refused.details?.package,
    }).toStrictEqual({
      cap: 8,
      atCapPackages: resolveMaxUnifyPasses + 1,
      atCapAllV1: true,
      atCapViolations: [],
      overCapCode: "package.conflict",
      overCapPackage: "n00",
    });
  });

  it("stops at resolveMaxUnifyPasses and returns a valid lock with remaining double copies instead of refusing", async () => {
    const fixedNow = "2026-06-01T00:00:00.000Z";
    const matureBefore = Date.parse(fixedNow) - packageMaturityMs;
    const extra = 2;
    const count = resolveMaxUnifyPasses + extra;
    const catalog = new Map<string, NpmMetadata>();
    const rootDeps: Record<string, string> = { p: "^1" };
    const pDeps: Record<string, string> = {};
    for (let i = 0; i < count; i += 1) {
      const name = `n${String(i).padStart(2, "0")}`;
      rootDeps[name] = "*";
      pDeps[name] = "^1";
      const v2Deps: Record<string, string> =
        i === 0 ? {} : { [`n${String(i - 1).padStart(2, "0")}`]: "^2" };
      catalog.set(
        name,
        metaOf(name, [
          release("1.0.0"),
          release("2.0.0", { dependencies: v2Deps }),
        ])
      );
    }
    catalog.set("p", metaOf("p", [release("1.0.0", { dependencies: pDeps })]));
    catalog.set(
      "root",
      metaOf("root", [release("1.0.0", { dependencies: rootDeps })])
    );

    const res = await withFixedNow(
      fixedNow,
      async () =>
        await resolveGraph(registryOf(catalog).connect, { root: "^1" }, [
          "root",
        ])
    );
    const remainingDoubles = Array.from({ length: count }, (_, i) => {
      const name = `n${String(i).padStart(2, "0")}`;
      return Object.keys(res.lock.packages).filter((k) =>
        k.startsWith(`${name}@`)
      ).length;
    }).filter((copies) => copies === 2).length;

    expect({
      packages: Object.keys(res.lock.packages).length,
      remainingDoubles,
      violations: invariantsOf(res.lock, catalog, matureBefore),
    }).toStrictEqual({
      packages: 2 + count + extra,
      remainingDoubles: extra,
      violations: [],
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

    // Charging comparator count (23 per range) stops well under cap/23 calls.
    expect({
      code: err.code,
      boundedCalls: rangeTests <= Math.ceil(resolveMaxRangeTests / 23) + 1000,
    }).toStrictEqual({
      code: "package.quota",
      boundedCalls: true,
    });
  });

  it("(W6) stops many distinct long ranges at the compile-charge cap with package.quota", async () => {
    const catalog = new Map<string, NpmMetadata>();
    const targets = Array.from({ length: 120 }, (_, t) => `t${t}`);
    for (const tName of targets) {
      catalog.set(tName, metaOf(tName, [release("1.0.0")]));
    }
    const hubDeps: Record<string, string> = {};
    // 100 packages x 120 targets = 12,000 distinct 250-char caret-alt ranges
    // (19 sets / 38 comparators each): compile charges stop it well under 2,500 ranges.
    for (let i = 0; i < 100; i += 1) {
      const pName = `w${String(i).padStart(3, "0")}`;
      hubDeps[pName] = "^1.0.0";
      const dependencies: Record<string, string> = {};
      for (let t = 0; t < targets.length; t += 1) {
        const id = i * targets.length + t + 1000;
        const tName = targets[t] ?? `t${t}`;
        dependencies[tName] = Array.from(
          { length: 19 },
          (_, k) => `^0.${k}.${id}`
        ).join(" || ");
      }
      catalog.set(pName, metaOf(pName, [release("1.0.0", { dependencies })]));
    }
    catalog.set(
      "hub",
      metaOf("hub", [release("1.0.0", { dependencies: hubDeps })])
    );

    let parsedSets = 0;
    // oxlint-disable-next-line typescript/unbound-method -- bound via .call(this) in spy below
    const originalParse = Range.prototype.parseRange;
    const spy = vi
      .spyOn(Range.prototype, "parseRange")
      .mockImplementation(function spyParse(this: Range, range) {
        parsedSets += 1;
        return originalParse.call(this, range);
      });
    try {
      const { connect } = registryOf(catalog);
      const err = await withFixedNow(
        "2026-06-01T00:00:00.000Z",
        async () =>
          await failure(resolveGraph(connect, { hub: "^1.0.0" }, ["hub"]))
      );
      // 19 sets x 2 comparators x 32 compile weight = 1,216 units/range -> ~2,056 ranges (~39k sets),
      // far below the 12,000 x 19 = 228,000 sets an uncharged compiler would parse.
      expect({
        code: err.code,
        boundedCompiles: parsedSets < 60_000,
      }).toStrictEqual({
        code: "package.quota",
        boundedCompiles: true,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("(Long-prerelease) stops 490 peers over 5,000 x 128-char dotted prereleases at the work cap with package.quota", async () => {
    const segs = "a.1.".repeat(28);
    const xVersions = [
      release("1.0.0"),
      ...Array.from({ length: 4999 }, (_, i) =>
        release(`1.0.1-${segs}r${i + 10_000}`.slice(0, 128))
      ),
    ];
    const catalog = new Map<string, NpmMetadata>([
      ["x", metaOf("x", xVersions, xVersions.at(-1)?.version ?? null)],
    ]);
    const hubDeps: Record<string, string> = {};
    for (let i = 0; i < 490; i += 1) {
      const name = `p${String(i).padStart(3, "0")}`;
      hubDeps[name] = "^1.0.0";
      const range =
        i === 489
          ? "<=1.0.0"
          : `>=1.0.1-${segs}a${i + 1000} <=1.0.1-${segs}z${i + 1000}`;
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
      boundedTests: rangeTests <= Math.ceil(resolveMaxRangeTests / 25),
    }).toStrictEqual({
      code: "package.quota",
      boundedTests: true,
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

describe("property-based invariants and backtracking oracle", () => {
  const fixedNow = "2026-06-01T00:00:00.000Z";
  const matureBefore = Date.parse(fixedNow) - packageMaturityMs;

  it("satisfies every invariant (including the parent-scoped peer rule) and never resolves oracle-unsatisfiable graphs across 120 small non-uniform graphs", async () => {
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
                oracleSolvable,
                violations,
                // Must never resolve an unsatisfiable graph.
                unsound: !oracleSolvable,
              };
            } catch (error) {
              const code = packageErrors.codeOf(error);
              return {
                seed: 3000 + i,
                resolved: false,
                oracleSolvable,
                violations:
                  code === "package.conflict" || code === "package.unresolvable"
                    ? []
                    : [`unexpected:${String(code)}`],
                unsound: false,
              };
            }
          })
        )
    );

    const bad = results.filter((r) => r.unsound || r.violations.length > 0);
    expect({
      bad,
      resolvedCount: results.filter((r) => r.resolved).length > 30,
      refusedCount: results.filter((r) => !r.resolved).length > 5,
      oracleUnsolvableSeen: results.some((r) => !r.oracleSolvable),
    }).toStrictEqual({
      bad: [],
      resolvedCount: true,
      refusedCount: true,
      oracleUnsolvableSeen: true,
    });
  });

  it("satisfies range soundness, parent-scoped peer invariants, and order/fetch independence across 60 large non-uniform graphs (32 names x 12 versions)", async () => {
    const outcomes = await withFixedNow(
      fixedNow,
      async () =>
        await Promise.all(
          Array.from({ length: 60 }, async (_, i) => {
            const { catalog, requested } = generateGraph(5000 + i, 32, 12);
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
              };
            }
          })
        )
    );

    const bad = outcomes.filter(
      (o) => !o.readsBounded || !o.deterministic || o.violations.length > 0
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
  it("enforces the read cap before fetching the package past it", async () => {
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
    // Each package has 5,000 releases with 50 deps (~10.9 MiB calibrated), so 4 fit and 5 exceed 48 MiB.
    const bigVersions = (tag: number): NpmVersion[] => {
      const deps: Record<string, string> = {};
      for (let d = 0; d < 50; d += 1) {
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

  it("refuses 8 packages x 2,000 versions x 50 unique 100-char dependency names with package.quota", async () => {
    const fixedNow = "2026-06-01T00:00:00.000Z";
    const matureBefore = Date.parse(fixedNow) - packageMaturityMs;
    const catalog = new Map<string, NpmMetadata>();
    const requested: Record<string, string> = {};
    let totalEstimatedBytes = 0;

    for (let p = 0; p < 8; p += 1) {
      const name = `uniq-${p}`;
      requested[name] = "^1.0.0";
      const versions = Array.from({ length: 2000 }, (_, v) => {
        const dependencies: Record<string, string> = {};
        if (v < 1999) {
          for (let d = 0; d < 50; d += 1) {
            const prefix = `p${p}-v${v}-d${d}-`;
            dependencies[prefix + "a".repeat(100 - prefix.length)] = "^1.0.0";
          }
        }
        return release(`1.0.${v}`, { dependencies });
      });
      const meta = metaOf(name, versions, "1.0.1999");
      catalog.set(name, meta);
      totalEstimatedBytes += pareMeta(meta, matureBefore).bytes;
    }

    const { connect } = registryOf(catalog);
    const err = await withFixedNow(
      fixedNow,
      async () =>
        await failure(resolveGraph(connect, requested, Object.keys(requested)))
    );

    expect({
      code: err.code,
      overBudget: totalEstimatedBytes > resolveMetadataMaxBytes,
      aboveActualPeak: totalEstimatedBytes > 140 * 1024 * 1024,
    }).toStrictEqual({
      code: "package.quota",
      overBudget: true,
      aboveActualPeak: true,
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

  it("enforces the parent-scoped peer rule on S1, S2, S3 (refused) and allows the nested parent-scoped case", async () => {
    const fixedNow = "2026-06-01T00:00:00.000Z";
    const matureBefore = Date.parse(fixedNow) - packageMaturityMs;
    const baseCatalog = new Map<string, NpmMetadata>([
      ["n", metaOf("n", [release("1.0.0"), release("2.0.0")])],
      ["p", metaOf("p", [release("1.0.0", { peerDependencies: { n: "^1" } })])],
      ["d", metaOf("d", [release("1.0.0", { dependencies: { n: "^1" } })])],
      [
        "d-nested",
        metaOf("d-nested", [
          release("1.0.0", { dependencies: { n: "^1", p: "^1" } }),
        ]),
      ],
    ]);
    // S3: n@1.0.0 -> h@1.0.0 -> n ^1 creates a regular-dep edge to n@1.0.0,
    // which must NOT exempt direct p@1.0.0 peering n ^1 beside direct n ^2.
    const s3Catalog = new Map<string, NpmMetadata>([
      [
        "n",
        metaOf("n", [
          release("1.0.0", { dependencies: { h: "^1" } }),
          release("2.0.0"),
        ]),
      ],
      ["h", metaOf("h", [release("1.0.0", { dependencies: { n: "^1" } })])],
      ["p", metaOf("p", [release("1.0.0", { peerDependencies: { n: "^1" } })])],
    ]);

    const [s1, s2, s3, nested] = await withFixedNow(fixedNow, async () => [
      await failure(
        resolveGraph(registryOf(baseCatalog).connect, { n: "^2", p: "^1" }, [
          "n",
          "p",
        ])
      ),
      await failure(
        resolveGraph(
          registryOf(baseCatalog).connect,
          { n: "^2", p: "^1", d: "^1" },
          ["n", "p", "d"]
        )
      ),
      await failure(
        resolveGraph(registryOf(s3Catalog).connect, { n: "^2", p: "^1" }, [
          "n",
          "p",
        ])
      ),
      await resolveGraph(
        registryOf(baseCatalog).connect,
        { n: "^2", "d-nested": "^1" },
        ["n", "d-nested"]
      ),
    ]);

    expect({
      s1: s1.code,
      s2: s2.code,
      s3: s3.code,
      nestedDirect: nested.lock.direct,
      nestedDDeps: nested.lock.packages["d-nested@1.0.0"]?.dependencies,
      nestedPDeps: nested.lock.packages["p@1.0.0"]?.dependencies,
      nestedInvariants: invariantsOf(nested.lock, baseCatalog, matureBefore),
    }).toStrictEqual({
      s1: "package.conflict",
      s2: "package.conflict",
      s3: "package.conflict",
      nestedDirect: { "d-nested": "1.0.0", n: "2.0.0" },
      nestedDDeps: { n: "1.0.0", p: "1.0.0" },
      nestedPDeps: { n: "1.0.0" },
      nestedInvariants: [],
    });
  });
});

describe("the types of a package that names none", () => {
  it("are walked within bounds of their own: a code graph that spends nearly all of its reads and its quota still gets them", async () => {
    // A hub of all but three of the bounds' packages: two short of the
    // bounds in code packages and reads. Its types bring six more: past
    // the code's, within their own.
    const leaves = Array.from(
      { length: dependencyMaxPackages - 3 },
      (_, at) => `leaf${String(at).padStart(4, "0")}`
    );
    const typesLeaves = Array.from({ length: 5 }, (_, at) => `tleaf${at}`);
    const catalog = new Map<string, NpmMetadata>([
      [
        "hub",
        metaOf("hub", [
          release("1.0.0", {
            typed: false,
            dependencies: Object.fromEntries(
              leaves.map((leaf) => [leaf, "^1.0.0"])
            ),
          }),
        ]),
      ],
      [
        "@types/hub",
        metaOf("@types/hub", [
          release("1.0.0", {
            dependencies: Object.fromEntries(
              typesLeaves.map((leaf) => [leaf, "^1.0.0"])
            ),
          }),
        ]),
      ],
      ...[...leaves, ...typesLeaves].map(
        (leaf) => [leaf, metaOf(leaf, [release("1.0.0")])] as const
      ),
    ]);
    const { connect } = registryOf(catalog);

    const { lock } = await resolveGraph(connect, { hub: "^1.0.0" }, ["hub"]);
    const types = await resolveTypes(connect, lock);

    expect({
      code: Object.keys(lock.packages).length,
      types: Object.keys(types.packages).length,
      direct: types.direct,
      valid: packageTypesLockSchema.safeParse(types).success,
    }).toStrictEqual({
      code: dependencyMaxPackages - 2,
      types: 6,
      direct: { "@types/hub": "1.0.0" },
      valid: true,
    });
  });

  it("reads the metadata of the packages the App asks for a few at once, in their order, never all at once", async () => {
    const names = ["p0", "p1", "p2", "p3", "p4"];
    const catalog = new Map(
      names.map((name) => [name, metaOf(name, [release("1.0.0")])] as const)
    );
    const { lock } = await resolveGraph(
      registryOf(catalog).connect,
      Object.fromEntries(names.map((name) => [name, "^1.0.0"])),
      names
    );
    const reads: string[] = [];
    let reading = 0;
    let most = 0;
    const connect: MetadataSource = {
      npmMetadata: async (name: string): Promise<NpmMetadata> => {
        reads.push(name);
        reading += 1;
        most = Math.max(most, reading);
        // Answered a few turns later: reads started meanwhile overlap.
        for (let turn = 0; turn < 4; turn += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one turn after another
          await Promise.resolve();
        }
        reading -= 1;
        return catalog.get(name) ?? metaOf(name, []);
      },
    };

    const types = await resolveTypes(connect, lock);

    expect({ types, reads, most }).toStrictEqual({
      types: { direct: {}, packages: {} },
      reads: names,
      most: 2,
    });
  });

  it("are never part of the code's lock, and are left out only for good: none published leaves them out; a registry that can't be reached throws, nothing pinned", async () => {
    const catalog = new Map([
      ["untyped", metaOf("untyped", [release("1.0.0", { typed: false })])],
    ]);
    const { connect } = registryOf(catalog);
    const down: MetadataSource = {
      npmMetadata: async (name: string): Promise<NpmMetadata> =>
        name === "@types/untyped"
          ? await Promise.reject(
              packageErrors.create("package.registry_unavailable")
            )
          : await connect.npmMetadata(name),
    };

    // The code resolves as it would without types, the registry down for them or not.
    const { lock } = await resolveGraph(down, { untyped: "^1.0.0" }, [
      "untyped",
    ]);

    expect({
      code: Object.keys(lock),
      none: await resolveTypes(connect, lock),
      down: await failure(resolveTypes(down, lock)),
    }).toStrictEqual({
      code: [
        "lockfileVersion",
        "registry",
        "requested",
        "direct",
        "entries",
        "packages",
      ],
      none: { direct: {}, packages: {} },
      down: { code: "package.registry_unavailable", details: {} },
    });
  });
});

import { kitPeerVersions } from "@grasp-os/compiler";
import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  graspLockSchema,
  kitPeerPackages,
  packageErrors,
  packageMaturityMs,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  NpmMetadata,
  NpmVersion,
} from "@grasp-os/shared/packages";
import Range from "semver/classes/range";
import satisfies from "semver/functions/satisfies";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { resolveGraph } from "../src/packages/graph.ts";
import type { MetadataSource } from "../src/packages/metadata.ts";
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
  locked: GraspLock["packages"][string],
  rel: NpmVersion,
  addShared: (name: string, version: string) => void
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
    } else if (!kitPeerPackages.has(peer)) {
      if (!meetsRange(chosen, range)) {
        violations.push(
          `peer-range:${locked.name}@${locked.version}->${peer}:${range}`
        );
      }
      addShared(peer, chosen);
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
  const sharedVersions = new Map<string, Set<string>>();
  const addShared = (name: string, version: string) => {
    const set = sharedVersions.get(name) ?? new Set<string>();
    set.add(version);
    sharedVersions.set(name, set);
  };

  for (const [name, range] of Object.entries(lock.requested)) {
    const version = lock.direct[name];
    if (version === undefined || !meetsRange(version, range)) {
      violations.push(`direct:${name}:${range}`);
      continue;
    }
    addShared(name, version);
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
    violations.push(...checkPackageEdges(locked, rel, addShared));
  }

  for (const [name, versions] of sharedVersions) {
    if (!kitPeerPackages.has(name) && versions.size > 1) {
      violations.push(`multi-shared:${name}`);
    }
  }
  return violations;
};

/**
 * Generates a seeded synthetic catalog. `pkgCount` and `versionsPerPkg` control
 * scale (e.g. 32+ names x 12+ versions for large graphs).
 */
const generateGraph = (
  seed: number,
  pkgCount: number,
  versionsPerPkg: number,
  options: {
    allowPeerConflict?: boolean;
    directOnlyExact?: boolean;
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
  const majors = Math.max(2, Math.min(4, Math.ceil(versionsPerPkg / 3)));
  const versionNums: string[] = [];
  for (let i = 0; i < versionsPerPkg; i += 1) {
    const maj = (i % majors) + 1;
    const min = Math.floor(i / majors);
    versionNums.push(`${maj}.${min}.0`);
  }
  versionNums.sort();
  const rangePool = [
    "^1.0.0",
    "^2.0.0",
    "^1.0.0 || ^2.0.0",
    ">=1.0.0",
    "*",
    ...(majors >= 3 ? ["^3.0.0", "^2.0.0 || ^3.0.0"] : []),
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
      if (roll < 0.58) {
        dependencies[target] = range;
      } else if (roll < 0.82) {
        peerDependencies[target] =
          options.allowPeerConflict === false ? ">=1.0.0" : range;
        if (rand() < 0.35) {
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
    requested[name] =
      options.directOnlyExact === true ? pick(versionNums) : pick(rangePool);
  }
  return { catalog, requested };
};

const pushNeed = (map: Map<string, string[]>, key: string, range: string) => {
  const list = map.get(key) ?? [];
  list.push(range);
  map.set(key, list);
};

const collectReachableNeeds = (
  usableOf: (name: string) => NpmVersion[],
  requested: Record<string, string>
): {
  peerNeeds: Map<string, string[]>;
  regNeeds: Map<string, string[]>;
} | null => {
  const visited = new Set<string>();
  const peerNeeds = new Map<string, string[]>();
  const regNeeds = new Map<string, string[]>();
  const queue = Object.keys(requested);
  for (const [name, range] of Object.entries(requested)) {
    pushNeed(peerNeeds, name, range);
  }
  while (queue.length > 0) {
    const name = queue.pop();
    if (name === undefined || visited.has(name)) {
      continue;
    }
    visited.add(name);
    const [sample] = usableOf(name);
    if (sample === undefined) {
      return null;
    }
    for (const [dep, range] of Object.entries(sample.dependencies)) {
      if (!Object.hasOwn(sample.optionalDependencies, dep)) {
        pushNeed(regNeeds, dep, range);
        queue.push(dep);
      }
    }
    for (const [peer, range] of Object.entries(sample.peerDependencies)) {
      if (
        !Object.hasOwn(sample.dependencies, peer) &&
        !Object.hasOwn(sample.optionalDependencies, peer) &&
        !sample.optionalPeers.includes(peer)
      ) {
        pushNeed(peerNeeds, peer, range);
        queue.push(peer);
      }
    }
  }
  return { peerNeeds, regNeeds };
};

/**
 * Brute-force oracle for small graphs with uniform per-package edges:
 * enumerates every reachable flat peer assignment and returns whether any
 * assignment satisfies every direct request, regular dependency, and non-kit
 * required peer (single shared version per direct/peered package).
 */
const bruteForceHasPeerSolution = (
  catalog: ReadonlyMap<string, NpmMetadata>,
  requested: Record<string, string>,
  matureBefore: number
): boolean => {
  const usableOf = (name: string): NpmVersion[] =>
    (catalog.get(name)?.versions ?? []).filter(
      (v) =>
        v.integrity !== null &&
        v.publishedAt !== null &&
        Date.parse(v.publishedAt) <= matureBefore
    );

  const collected = collectReachableNeeds(usableOf, requested);
  if (collected === null) {
    return false;
  }

  for (const [name, ranges] of collected.regNeeds) {
    const usable = usableOf(name);
    for (const range of ranges) {
      if (!usable.some((v) => meetsRange(v.version, range))) {
        return false;
      }
    }
  }
  for (const [name, ranges] of collected.peerNeeds) {
    if (kitPeerPackages.has(name)) {
      continue;
    }
    const usable = usableOf(name);
    if (
      !usable.some((v) => ranges.every((range) => meetsRange(v.version, range)))
    ) {
      return false;
    }
  }
  return true;
};

describe("real-world saved requests", () => {
  const catalog = expandFixtureCatalog();

  it("resolves all 28 saved real requests with exact locks, unified three@0.170.0, zero peerNotes, and order independence", async () => {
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
            notesCount: peerNotes.length,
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
        row.notesCount !== 0 ||
        !row.readsBounded ||
        !row.orderIndependent ||
        row.violations.length > 0
    );
    const threeRow = summary.find((row) => row.name === "three");

    expect({
      total: summary.length,
      problems,
      threeCopies: threeRow?.threeCopies,
    }).toStrictEqual({
      total: 28,
      problems: [],
      threeCopies: ["three@0.170.0"],
    });
  });
});

describe("adversarial inputs and work bounds", () => {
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
      reads: reads.length,
      // Single lazy sort + early-exit linear scans: ~62k range tests (main did >1.2M satisfies + >30M compares).
      boundedRangeTests: rangeTests < 150_000,
    }).toStrictEqual({
      packages: 497,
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

    // ~61k total edges across 290 q's; linear per-edge check stays well under 150k range tests.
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
      // Optional peer p1@1.0.0 does not match p1@2.0.0, so it is omitted rather than refused.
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

describe("property-based invariants and small-case brute-force oracle", () => {
  const fixedNow = "2026-06-01T00:00:00.000Z";
  const matureBefore = Date.parse(fixedNow) - packageMaturityMs;

  it("matches a brute-force oracle on 80 small uniform-edge graphs: every refusal has no solution under the rules", async () => {
    const results = await withFixedNow(
      fixedNow,
      async () =>
        await Promise.all(
          Array.from({ length: 80 }, async (_, i) => {
            const { catalog, requested } = generateGraph(3000 + i, 5, 3, {
              directOnlyExact: true,
              uniformEdges: true,
            });
            const oracleSolvable = bruteForceHasPeerSolution(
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
                mismatch: !oracleSolvable,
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
                mismatch: oracleSolvable,
              };
            }
          })
        )
    );

    const mismatches = results.filter(
      (r) => r.mismatch || r.violations.length > 0
    );
    expect({
      mismatches,
      resolvedCount: results.filter((r) => r.resolved).length > 10,
      refusedCount: results.filter((r) => !r.resolved).length > 10,
    }).toStrictEqual({
      mismatches: [],
      resolvedCount: true,
      refusedCount: true,
    });
  });

  it("satisfies range soundness, peer consistency, input-order and fetch-order independence on 40 large seeded graphs (32 names x 12 versions)", async () => {
    const outcomes = await withFixedNow(
      fixedNow,
      async () =>
        await Promise.all(
          Array.from({ length: 40 }, async (_, i) => {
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
    // Each package has 5,000 releases with 20 deps (~10 MB estimated), so 5 exceed 48 MiB.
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
    // Edge-case determinism: `a-bad` is unresolvable (small), `b-huge` pushes over budget.
    // Even if `b-huge` finishes fetching before `a-bad`, the result must be `package.unresolvable`
    // because `a-bad` is evaluated first in fixed order.
    catalog.set("a-bad", metaOf("a-bad", [release("1.0.0")]));
    const requestedOver = Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [`big-${i}`, "^1.0.0"])
    );
    const requestedEdge = {
      "big-0": "^1.0.0",
      "big-1": "^1.0.0",
      "big-2": "^1.0.0",
      "big-3": "^1.0.0",
      "a-bad": "^9.0.0",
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
          package: "legacy-ui@1.0.0",
          peer: "react",
          range: "^18.0.0",
          provided: kitPeerVersions.react,
        },
      ],
      peerReact: { react: "18.3.1" },
      peerNotes: [
        {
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

  it("refuses incompatible required non-kit peers with exact package names and ranges", async () => {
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
        await failure(
          resolveGraph(
            registryOf(catalog).connect,
            { "plug-a": "^1.0.0", "plug-b": "^1.0.0" },
            ["plug-a", "plug-b"]
          )
        ),
      ]
    );

    expect({
      directCode: peerVsDirect.code,
      directDetails: peerVsDirect.details,
      peerCode: peerVsPeer.code,
      peerDetails: peerVsPeer.details,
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
      peerCode: "package.conflict",
      peerDetails: {
        package: "core-lib",
        needs: [
          { by: "plug-a@1.0.0", range: "^1.0.0" },
          { by: "plug-b@1.0.0", range: "^2.0.0" },
        ],
      },
    });
  });
});

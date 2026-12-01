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
import satisfies from "semver/functions/satisfies";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { resolveGraph } from "../src/packages/graph.ts";
import realFixtureJson from "./fixtures/real-packages.json" with { type: "json" };
import { failure } from "./npm.ts";

// Property-based, real-world fixture, and adversarial tests for the flat-first
// resolver (`src/packages/graph.ts`, `metadata.ts`, `kit-peers.ts`). Pure
// against an in-memory `CONNECT.npmMetadata` stub: deterministic PRNG (never
// `Math.random`), no wall-clock assertions, every promise settled.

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
  const env = {
    CONNECT: {
      npmMetadata: async (name: string): Promise<NpmMetadata> => {
        reads.push(name);
        const found = catalog.get(name);
        if (!found) {
          throw new Error(`Missing test metadata for ${name}`);
        }
        return await Promise.resolve(found);
      },
    },
  };
  return { env, reads };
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

const checkPeerEdges = (
  locked: GraspLock["packages"][string],
  rel: NpmVersion,
  addHard: (name: string, version: string) => void,
  addRange: (pkgName: string, version: string, range: string) => void
): string[] => {
  const violations: string[] = [];
  for (const [peer, range] of Object.entries(rel.peerDependencies)) {
    if (
      Object.hasOwn(rel.dependencies, peer) ||
      Object.hasOwn(rel.optionalDependencies, peer)
    ) {
      continue;
    }
    const chosen = locked.dependencies[peer];
    if (rel.optionalPeers.includes(peer)) {
      if (chosen !== undefined) {
        if (meetsRange(chosen, range)) {
          addRange(peer, chosen, range);
        } else {
          violations.push(
            `opt-peer:${locked.name}@${locked.version}->${peer}:${range}`
          );
        }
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
      addHard(peer, chosen);
      addRange(peer, chosen, range);
    }
  }
  return violations;
};

const checkEdges = (
  lock: GraspLock,
  catalog: ReadonlyMap<string, NpmMetadata>,
  matureBefore: number,
  hardVersions: Map<string, Set<string>>,
  byPkgName: Map<string, Map<string, string[]>>
): string[] => {
  const violations: string[] = [];
  const addRange = (pkgName: string, version: string, range: string) => {
    const perVersion = byPkgName.get(pkgName) ?? new Map<string, string[]>();
    byPkgName.set(pkgName, perVersion);
    const list = perVersion.get(version) ?? [];
    list.push(range);
    perVersion.set(version, list);
  };
  const addHard = (name: string, version: string) => {
    const set = hardVersions.get(name) ?? new Set<string>();
    set.add(version);
    hardVersions.set(name, set);
  };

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
    if (!rel) {
      violations.push(`missing-rel:${locked.name}@${locked.version}`);
      continue;
    }
    for (const [dep, range] of Object.entries(rel.dependencies)) {
      if (Object.hasOwn(rel.optionalDependencies, dep)) {
        continue;
      }
      const chosen = locked.dependencies[dep];
      if (chosen === undefined || !meetsRange(chosen, range)) {
        violations.push(
          `dep:${locked.name}@${locked.version}->${dep}:${range}`
        );
      } else {
        addRange(dep, chosen, range);
      }
    }
    violations.push(...checkPeerEdges(locked, rel, addHard, addRange));
    for (const [opt, range] of Object.entries(rel.optionalDependencies)) {
      const chosen = locked.dependencies[opt];
      if (chosen !== undefined && !meetsRange(chosen, range)) {
        violations.push(
          `opt-dep:${locked.name}@${locked.version}->${opt}:${range}`
        );
      }
    }
  }
  return violations;
};

const checkMinimality = (
  byPkgName: ReadonlyMap<string, ReadonlyMap<string, string[]>>,
  catalog: ReadonlyMap<string, NpmMetadata>,
  matureBefore: number
): string[] => {
  const violations: string[] = [];
  for (const [name, perVersion] of byPkgName) {
    if (perVersion.size < 2 || kitPeerPackages.has(name)) {
      continue;
    }
    const usable = (catalog.get(name)?.versions ?? []).filter(
      (v) =>
        v.integrity !== null &&
        v.publishedAt !== null &&
        Date.parse(v.publishedAt) <= matureBefore
    );
    const entries = [...perVersion.values()];
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const combined = [...(entries[i] ?? []), ...(entries[j] ?? [])];
        const common = usable.find((v) =>
          combined.every((range) => meetsRange(v.version, range))
        );
        if (common) {
          violations.push(`split-could-merge:${name}@${common.version}`);
        }
      }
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
  const hardVersions = new Map<string, Set<string>>();
  const byPkgName = new Map<string, Map<string, string[]>>();

  for (const [name, range] of Object.entries(lock.requested)) {
    const version = lock.direct[name];
    if (version === undefined || !meetsRange(version, range)) {
      violations.push(`direct:${name}:${range}`);
      continue;
    }
    hardVersions.set(name, new Set([version]));
    byPkgName.set(name, new Map([[version, [range]]]));
  }

  violations.push(
    ...checkEdges(lock, catalog, matureBefore, hardVersions, byPkgName)
  );
  for (const [name, versions] of hardVersions) {
    if (!kitPeerPackages.has(name) && versions.size > 1) {
      violations.push(`multi-hard:${name}`);
    }
  }
  violations.push(...checkMinimality(byPkgName, catalog, matureBefore));
  return violations;
};

const generateGraph = (seed: number, dense: boolean) => {
  const rand = prng(seed);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(rand() * items.length)];
    if (item === undefined) {
      throw new Error("Empty pick");
    }
    return item;
  };
  const count = dense ? 6 + Math.floor(rand() * 6) : 5 + Math.floor(rand() * 8);
  const names = Array.from({ length: count }, (_, idx) => `p${idx}`);
  const rangePool = [
    "^1.0.0",
    "^1.1.0",
    "^2.0.0",
    "^1.0.0 || ^2.0.0",
    "1.0.0",
    "*",
  ];
  const catalog = new Map<string, NpmMetadata>();
  for (let i = 0; i < count; i += 1) {
    const name = names[i] ?? `p${i}`;
    const versionNums = [
      "1.0.0",
      "1.1.0",
      "2.0.0",
      ...(rand() < 0.25 ? ["2.1.0-rc.1"] : []),
    ];
    const versions = versionNums.map((ver, vIdx) => {
      const dependencies: Record<string, string> = {};
      const peerDependencies: Record<string, string> = {};
      const optionalPeers: string[] = [];
      const optionalDependencies: Record<string, string> = {};
      const depCount = Math.floor(rand() * (dense ? 4 : 3));
      for (let d = 0; d < depCount; d += 1) {
        const target = pick(names);
        if (target === name && rand() < 0.7) {
          continue;
        }
        const roll = rand();
        const range = pick(rangePool);
        if (roll < 0.62) {
          dependencies[target] = range;
        } else if (roll < 0.82) {
          peerDependencies[target] = range;
          if (rand() < 0.3) {
            optionalPeers.push(target);
          }
        } else {
          optionalDependencies[target] = range;
        }
      }
      return release(ver, {
        publishedAt: vIdx === 2 && rand() < 0.15 ? futureAt : matureAt,
        deprecated: vIdx === 1 && rand() < 0.2,
        dependencies,
        peerDependencies,
        optionalPeers,
        optionalDependencies,
      });
    });
    const latest =
      rand() < 0.15 ? "2.0.0" : (versions.at(-1)?.version ?? "1.0.0");
    catalog.set(name, metaOf(name, versions, latest));
  }
  const rootCount = 1 + Math.floor(rand() * Math.min(4, count));
  const requested: Record<string, string> = {};
  for (let r = 0; r < rootCount; r += 1) {
    const name = names[r] ?? `p${r}`;
    requested[name] = pick(rangePool);
  }
  return { catalog, requested };
};

describe("real-world saved requests", () => {
  const catalog = expandFixtureCatalog();

  it("resolves all 28 saved real requests with exact locks, single three@0.170.0, zero peerNotes, and order independence", async () => {
    const summary = await withFixedNow(realFixture.now, async () => {
      const matureBefore = Date.parse(realFixture.now) - packageMaturityMs;
      const entries = Object.entries(realFixture.requests);
      const checked = await Promise.all(
        entries.map(async ([name, expected]) => {
          const { env, reads } = registryOf(catalog);
          const { lock, peerNotes } = await resolveGraph(
            env,
            expected.requested,
            Object.keys(expected.requested)
          );
          const reversed = Object.fromEntries(
            Object.entries(expected.requested).toReversed()
          );
          const { env: revEnv } = registryOf(catalog);
          const rev = await resolveGraph(
            revEnv,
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
      return checked;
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

describe("property-based resolution invariants", () => {
  it("satisfies schema, range soundness, maturity, peer consistency, minimality, determinism, and read bounds across 300 seeded graphs", async () => {
    const fixedNow = "2026-06-01T00:00:00.000Z";
    const matureBefore = Date.parse(fixedNow) - packageMaturityMs;

    const outcomes = await withFixedNow(fixedNow, async () => {
      const seeds = Array.from({ length: 300 }, (_, i) => i);
      return await Promise.all(
        seeds.map(async (i) => {
          const { catalog, requested } = generateGraph(1000 + i, i >= 200);
          const { env, reads } = registryOf(catalog);
          const reversed = Object.fromEntries(
            Object.entries(requested).toReversed()
          );
          const { env: revEnv } = registryOf(catalog);
          try {
            const { lock } = await resolveGraph(
              env,
              requested,
              Object.keys(requested)
            );
            const rev = await resolveGraph(
              revEnv,
              reversed,
              Object.keys(requested)
            );
            return {
              kind: "resolved" as const,
              readsBounded: reads.length <= dependencyMaxPackages,
              orderMatch: JSON.stringify(rev.lock) === JSON.stringify(lock),
              violations: invariantsOf(lock, catalog, matureBefore),
            };
          } catch (error) {
            const code = packageErrors.codeOf(error);
            const revErr = await failure(
              resolveGraph(revEnv, reversed, Object.keys(requested))
            );
            return {
              kind: "refused" as const,
              readsBounded: reads.length <= dependencyMaxPackages,
              orderMatch: revErr.code === code,
              violations:
                code === "package.conflict" || code === "package.unresolvable"
                  ? []
                  : [`unexpected-error:${String(code)}`],
            };
          }
        })
      );
    });

    const resolved = outcomes.filter((o) => o.kind === "resolved").length;
    const refused = outcomes.filter((o) => o.kind === "refused").length;
    const bad = outcomes.filter(
      (o) => !o.readsBounded || !o.orderMatch || o.violations.length > 0
    );

    expect({
      bad,
      hasResolved: resolved > 50,
      hasRefused: refused > 20,
    }).toStrictEqual({
      bad: [],
      hasResolved: true,
      hasRefused: true,
    });
  });
});

describe("version picking, bounds, kit peers, and oscillation", () => {
  it("walks a too-new stable latest back only to stable releases in linear work", async () => {
    const count = 500;
    let versionReads = 0;
    const versions = Array.from({ length: count - 1 }, (_, at) => {
      const value = `1.0.${at}`;
      const base = release(value);
      return {
        ...base,
        get version() {
          versionReads += 1;
          return value;
        },
      };
    });
    const catalog = new Map<string, NpmMetadata>([
      ["many", metaOf("many", versions, `1.0.${count - 1}`)],
      [
        "stable-only",
        metaOf(
          "stable-only",
          [release("1.9.0"), release("2.0.0-rc.1")],
          "2.0.0"
        ),
      ],
      ["only-pre", metaOf("only-pre", [release("1.0.0-rc.1")], "1.0.0")],
    ]);

    const { env: manyEnv } = registryOf(catalog);
    const { lock: manyLock } = await resolveGraph(manyEnv, { many: "^1.0.0" }, [
      "many",
    ]);
    const { env: stableEnv } = registryOf(catalog);
    const { lock: stableLock } = await resolveGraph(
      stableEnv,
      { "stable-only": "*" },
      ["stable-only"]
    );
    const { env: preEnv } = registryOf(catalog);
    const onlyPreErr = await failure(
      resolveGraph(preEnv, { "only-pre": "*" }, ["only-pre"])
    );

    expect({
      many: manyLock.direct.many,
      linearWork: versionReads <= count * 8,
      stableOnly: stableLock.direct["stable-only"],
      onlyPre: onlyPreErr.code,
    }).toStrictEqual({
      many: `1.0.${count - 2}`,
      linearWork: true,
      stableOnly: "1.9.0",
      onlyPre: "package.unresolvable",
    });
  });

  it("unifies overlapping regular deps into one version regardless of alphabetical order", async () => {
    const catalog = new Map<string, NpmMetadata>([
      ["store", metaOf("store", [release("1.0.0"), release("1.5.0")])],
      [
        "alpha",
        metaOf("alpha", [
          release("1.0.0", { dependencies: { store: "^1.0.0" } }),
        ]),
      ],
      [
        "beta",
        metaOf("beta", [
          release("1.0.0", { dependencies: { store: "1.0.0" } }),
        ]),
      ],
      [
        "zebra",
        metaOf("zebra", [
          release("1.0.0", { dependencies: { store: "^1.0.0" } }),
        ]),
      ],
    ]);

    const { env: env1 } = registryOf(catalog);
    const forward = await resolveGraph(
      env1,
      { alpha: "^1.0.0", beta: "^1.0.0" },
      ["alpha", "beta"]
    );
    const { env: env2 } = registryOf(catalog);
    const reverse = await resolveGraph(
      env2,
      { beta: "^1.0.0", zebra: "^1.0.0" },
      ["beta", "zebra"]
    );

    expect({
      forwardStore: Object.keys(forward.lock.packages).filter((k) =>
        k.startsWith("store@")
      ),
      reverseStore: Object.keys(reverse.lock.packages).filter((k) =>
        k.startsWith("store@")
      ),
    }).toStrictEqual({
      forwardStore: ["store@1.0.0"],
      reverseStore: ["store@1.0.0"],
    });
  });

  it("refuses @grasp-os/* and non-registry specs in deps, peers, and peers-of-peers without fetching @grasp-os/*", async () => {
    const catalog = new Map<string, NpmMetadata>([
      [
        "via-dep",
        metaOf("via-dep", [
          release("1.0.0", { dependencies: { "@grasp-os/sdk": "^1.0.0" } }),
        ]),
      ],
      [
        "via-peer",
        metaOf("via-peer", [
          release("1.0.0", { peerDependencies: { "@grasp-os/sdk": "^1.0.0" } }),
        ]),
      ],
      [
        "via-peer-of-peer",
        metaOf("via-peer-of-peer", [
          release("1.0.0", { peerDependencies: { "via-peer": "^1.0.0" } }),
        ]),
      ],
      [
        "git-peer",
        metaOf("git-peer", [
          release("1.0.0", {
            peerDependencies: { other: "github:acme/other" },
          }),
        ]),
      ],
    ]);

    const results = await Promise.all(
      ["via-dep", "via-peer", "via-peer-of-peer", "git-peer"].map(
        async (root) => {
          const { env, reads } = registryOf(catalog);
          const err = await failure(
            resolveGraph(env, { [root]: "^1.0.0" }, [root])
          );
          return {
            code: err.code,
            fetchedPlatform: reads.some((name) =>
              name.startsWith("@grasp-os/")
            ),
          };
        }
      )
    );

    expect(results).toStrictEqual(
      Array.from({ length: 4 }, () => ({
        code: "package.unsupported_source",
        fetchedPlatform: false,
      }))
    );
  });

  it("caps metadata reads at dependencyMaxPackages on chains, wide fan-outs, and oversized direct requests", async () => {
    const chain = new Map<string, NpmMetadata>();
    for (let i = 0; i < 550; i += 1) {
      const name = `c${String(i).padStart(3, "0")}`;
      const next =
        i + 1 < 550 ? { [`c${String(i + 1).padStart(3, "0")}`]: "^1.0.0" } : {};
      chain.set(
        name,
        metaOf(name, [release("1.0.0", { peerDependencies: next })])
      );
    }
    const { env: chainEnv, reads: chainReads } = registryOf(chain);
    const chainErr = await failure(
      resolveGraph(chainEnv, { c000: "^1.0.0" }, ["c000"])
    );

    const wide = new Map<string, NpmMetadata>();
    const rootDeps: Record<string, string> = {};
    for (let i = 0; i < 600; i += 1) {
      const name = `w${String(i).padStart(3, "0")}`;
      rootDeps[name] = "^1.0.0";
      wide.set(name, metaOf(name, [release("1.0.0")]));
    }
    wide.set(
      "hub",
      metaOf("hub", [
        release("1.0.0", {
          dependencies: Object.fromEntries(
            Object.entries(rootDeps).slice(0, 200)
          ),
        }),
      ])
    );
    wide.set(
      "hub2",
      metaOf("hub2", [
        release("1.0.0", {
          dependencies: Object.fromEntries(
            Object.entries(rootDeps).slice(200, 400)
          ),
        }),
      ])
    );
    wide.set(
      "hub3",
      metaOf("hub3", [
        release("1.0.0", {
          dependencies: Object.fromEntries(
            Object.entries(rootDeps).slice(400, 600)
          ),
        }),
      ])
    );
    const { env: wideEnv, reads: wideReads } = registryOf(wide);
    const wideErr = await failure(
      resolveGraph(wideEnv, { hub: "^1.0.0", hub2: "^1.0.0", hub3: "^1.0.0" }, [
        "hub",
      ])
    );

    const { env: directEnv, reads: directReads } = registryOf(wide);
    const directErr = await failure(
      resolveGraph(directEnv, rootDeps, ["w000"])
    );

    expect({
      chainCode: chainErr.code,
      chainBounded: chainReads.length <= dependencyMaxPackages,
      wideCode: wideErr.code,
      wideBounded: wideReads.length <= dependencyMaxPackages,
      directCode: directErr.code,
      directReads: directReads.length,
    }).toStrictEqual({
      chainCode: "package.quota",
      chainBounded: true,
      wideCode: "package.quota",
      wideBounded: true,
      directCode: "package.quota",
      directReads: 0,
    });
  });

  it("caps retained metadata bytes at resolveMetadataMaxBytes and stops prefetching once exceeded", async () => {
    const bigDeps: Record<string, string> = {};
    for (let i = 0; i < 400; i += 1) {
      bigDeps[`dep-${String(i).padStart(4, "0")}-${"x".repeat(40)}`] = "^1.0.0";
    }
    const bloatedVersions = Array.from({ length: 250 }, (_, idx) =>
      release(`1.0.${idx}`, { dependencies: bigDeps })
    );
    const catalog = new Map<string, NpmMetadata>();
    const requested: Record<string, string> = {};
    for (let i = 0; i < 16; i += 1) {
      const name = `heavy-${String(i).padStart(2, "0")}`;
      requested[name] = "^1.0.0";
      catalog.set(name, metaOf(name, bloatedVersions));
    }
    const { env, reads } = registryOf(catalog);
    const err = await failure(resolveGraph(env, requested, ["heavy-00"]));

    expect({
      code: err.code,
      details: err.details,
      stoppedEarly: reads.length < 16,
    }).toStrictEqual({
      code: "package.quota",
      details: { limit: resolveMetadataMaxBytes },
      stoppedEarly: true,
    });
  });

  it("caps convergence passes at maxPasses on a deep narrowing cascade", async () => {
    const cascade = new Map<string, NpmMetadata>();
    for (let i = 0; i < 10; i += 1) {
      const next = i + 1 < 10 ? `s${i + 1}` : undefined;
      cascade.set(
        `s${i}`,
        metaOf(`s${i}`, [
          release("1.0.0", {
            peerDependencies: next === undefined ? {} : { [next]: "^1.0.0" },
            optionalPeers: next === undefined ? [] : [next],
          }),
          release("2.0.0"),
        ])
      );
    }
    cascade.set(
      "trigger",
      metaOf("trigger", [
        release("1.0.0", {
          peerDependencies: { s0: "^1.0.0" },
          optionalPeers: ["s0"],
        }),
      ])
    );
    const req: Record<string, string> = { trigger: "^1.0.0" };
    for (let i = 0; i < 10; i += 1) {
      req[`s${i}`] = "*";
    }
    const { env } = registryOf(cascade);
    const err = await failure(resolveGraph(env, req, ["trigger"]));

    expect({
      code: err.code,
      reason: err.details?.reason,
    }).toStrictEqual({
      code: "package.conflict",
      reason: "oscillating",
    });
  });

  it("applies the kit-provided peer rule without oscillating and never notes react-dom's own peer on react", async () => {
    const kitReact = kitPeerVersions.react ?? "19.3.0";
    const catalog = new Map<string, NpmMetadata>([
      [
        "react",
        metaOf("react", [
          release("17.0.2"),
          release("18.3.1"),
          release(kitReact),
          release("19.3.1"),
        ]),
      ],
      [
        "react-dom",
        metaOf("react-dom", [
          release("19.3.1", { peerDependencies: { react: "^19.3.1" } }),
        ]),
      ],
      [
        "a-old",
        metaOf("a-old", [
          release("1.0.0", { peerDependencies: { react: "^17.0.0" } }),
        ]),
      ],
      [
        "z-new",
        metaOf("z-new", [
          release("1.0.0", { peerDependencies: { react: "^19.0.0" } }),
        ]),
      ],
      [
        "wrapper",
        metaOf("wrapper", [
          release("1.0.0", { peerDependencies: { "z-new": "^1.0.0" } }),
        ]),
      ],
      [
        "opt-old",
        metaOf("opt-old", [
          release("1.0.0", {
            peerDependencies: { react: "^18.0.0" },
            optionalPeers: ["react"],
          }),
        ]),
      ],
    ]);

    const { env: env1 } = registryOf(catalog);
    const siblings = await resolveGraph(
      env1,
      { "a-old": "^1.0.0", "z-new": "^1.0.0", "react-dom": "^19.0.0" },
      ["a-old"]
    );
    const { env: env2 } = registryOf(catalog);
    const nested = await resolveGraph(
      env2,
      { "a-old": "^1.0.0", wrapper: "^1.0.0" },
      ["a-old"]
    );
    const { env: env3 } = registryOf(catalog);
    const pinned = await resolveGraph(
      env3,
      { react: "^18.0.0", "react-dom": "^19.0.0" },
      ["react"]
    );
    const { env: env4 } = registryOf(catalog);
    const optUnlinked = await resolveGraph(env4, { "opt-old": "^1.0.0" }, [
      "opt-old",
    ]);
    const { env: env5 } = registryOf(catalog);
    const optLinked = await resolveGraph(
      env5,
      { "opt-old": "^1.0.0", react: "^18.0.0" },
      ["opt-old"]
    );

    expect({
      siblingsReact: siblings.lock.packages["a-old@1.0.0"]?.dependencies.react,
      siblingsNotes: siblings.peerNotes,
      nestedReact: nested.lock.packages["a-old@1.0.0"]?.dependencies.react,
      nestedNotes: nested.peerNotes,
      pinnedDirect: pinned.lock.direct,
      pinnedNotes: pinned.peerNotes,
      optUnlinkedNotes: optUnlinked.peerNotes,
      optLinkedNotes: optLinked.peerNotes,
    }).toStrictEqual({
      siblingsReact: "19.3.1",
      siblingsNotes: [
        {
          package: "a-old@1.0.0",
          peer: "react",
          range: "^17.0.0",
          provided: kitReact,
        },
      ],
      nestedReact: "19.3.1",
      nestedNotes: [
        {
          package: "a-old@1.0.0",
          peer: "react",
          range: "^17.0.0",
          provided: kitReact,
        },
      ],
      pinnedDirect: { react: "18.3.1", "react-dom": "19.3.1" },
      pinnedNotes: [],
      optUnlinkedNotes: [],
      optLinkedNotes: [
        {
          package: "opt-old@1.0.0",
          peer: "react",
          range: "^18.0.0",
          provided: kitReact,
        },
      ],
    });
  });

  it("converges cleanly on soft/hard oscillation graphs (direct hard, soft-first, and disappearing hard peer)", async () => {
    const catalog = new Map<string, NpmMetadata>([
      ["x", metaOf("x", [release("1.0.0"), release("2.0.0")])],
      ["a", metaOf("a", [release("1.0.0", { dependencies: { x: "^1.0.0" } })])],
      ["b", metaOf("b", [release("1.0.0", { dependencies: { x: "*" } })])],
      ["z", metaOf("z", [release("1.0.0", { dependencies: { x: "^1.0.0" } })])],
      [
        "c",
        metaOf("c", [release("1.0.0", { peerDependencies: { x: "^2.0.0" } })]),
      ],
      [
        "parent",
        metaOf("parent", [
          release("1.0.0"),
          release("2.0.0", { dependencies: { c: "^1.0.0" } }),
        ]),
      ],
      [
        "pin-parent",
        metaOf("pin-parent", [
          release("1.0.0", { peerDependencies: { parent: "^1.0.0" } }),
        ]),
      ],
    ]);

    const { env: env1 } = registryOf(catalog);
    const directHard = await resolveGraph(
      env1,
      { x: "*", a: "^1.0.0", c: "^1.0.0" },
      ["x", "a", "c"]
    );
    const { env: env2 } = registryOf(catalog);
    const softFirst = await resolveGraph(
      env2,
      { b: "^1.0.0", z: "^1.0.0", c: "^1.0.0" },
      ["b", "z", "c"]
    );
    const { env: env3 } = registryOf(catalog);
    const droppedPeer = await resolveGraph(
      env3,
      { b: "^1.0.0", z: "^1.0.0", parent: "*", "pin-parent": "^1.0.0" },
      ["b", "z", "parent", "pin-parent"]
    );

    expect({
      directHardX: directHard.lock.direct.x,
      directHardA: directHard.lock.packages["a@1.0.0"]?.dependencies.x,
      directHardC: directHard.lock.packages["c@1.0.0"]?.dependencies.x,
      softFirstB: softFirst.lock.packages["b@1.0.0"]?.dependencies.x,
      softFirstZ: softFirst.lock.packages["z@1.0.0"]?.dependencies.x,
      softFirstC: softFirst.lock.packages["c@1.0.0"]?.dependencies.x,
      droppedPeerX: Object.keys(droppedPeer.lock.packages).filter((k) =>
        k.startsWith("x@")
      ),
    }).toStrictEqual({
      directHardX: "2.0.0",
      directHardA: "1.0.0",
      directHardC: "2.0.0",
      softFirstB: "2.0.0",
      softFirstZ: "1.0.0",
      softFirstC: "2.0.0",
      droppedPeerX: ["x@1.0.0"],
    });
  });

  it("handles adversarial cliques, alternating cycles, and 250-library shared deps under the 500-package cap", async () => {
    const clique16 = new Map<string, NpmMetadata>();
    const names16 = Array.from({ length: 16 }, (_, i) => `k${i}`);
    for (const name of names16) {
      const peers = Object.fromEntries(
        names16.filter((n) => n !== name).map((n) => [n, "^1.0.0"])
      );
      clique16.set(
        name,
        metaOf(name, [release("1.0.0", { peerDependencies: peers })])
      );
    }
    const { env: c16Env } = registryOf(clique16);
    const c16 = await resolveGraph(c16Env, { k0: "^1.0.0" }, ["k0"]);

    const clique80 = new Map<string, NpmMetadata>();
    const names80 = Array.from({ length: 80 }, (_, i) => `m${i}`);
    for (const name of names80) {
      const others = names80.filter((n) => n !== name);
      clique80.set(
        name,
        metaOf(name, [
          release("1.0.0", {
            peerDependencies: Object.fromEntries(
              others.map((n) => [n, "^2.0.0"])
            ),
          }),
          release("2.0.0", {
            peerDependencies: Object.fromEntries(
              others.map((n) => [n, "^1.0.0"])
            ),
          }),
        ])
      );
    }
    const { env: c80Env } = registryOf(clique80);
    const c80Err = await failure(
      resolveGraph(c80Env, { m0: "^1.0.0" }, ["m0"])
    );

    const oddEven = new Map<string, NpmMetadata>([
      [
        "odd",
        metaOf("odd", [
          release("1.0.0", { dependencies: { even: "^2.0.0" } }),
          release("2.0.0", { dependencies: { even: "^1.0.0" } }),
        ]),
      ],
      [
        "even",
        metaOf("even", [
          release("1.0.0", { dependencies: { odd: "^1.0.0" } }),
          release("2.0.0", { dependencies: { odd: "^2.0.0" } }),
        ]),
      ],
    ]);
    const { env: oeEnv } = registryOf(oddEven);
    const oe = await resolveGraph(oeEnv, { odd: "^1.0.0" }, ["odd"]);

    const shared250 = new Map<string, NpmMetadata>([
      ["shared", metaOf("shared", [release("1.0.0"), release("2.0.0")])],
    ]);
    const req250: Record<string, string> = { shared: "^2.0.0" };
    for (let i = 0; i < 250; i += 1) {
      const name = `lib-${String(i).padStart(3, "0")}`;
      req250[name] = "^1.0.0";
      shared250.set(
        name,
        metaOf(name, [release("1.0.0", { dependencies: { shared: "^1.0.0" } })])
      );
    }
    const { env: s250Env } = registryOf(shared250);
    const s250 = await resolveGraph(s250Env, req250, ["shared"]);

    expect({
      c16Count: Object.keys(c16.lock.packages).length,
      c80Code: c80Err.code,
      oddEvenKeys: Object.keys(oe.lock.packages).toSorted(),
      s250Count: Object.keys(s250.lock.packages).length,
      s250DirectShared: s250.lock.direct.shared,
    }).toStrictEqual({
      c16Count: 16,
      c80Code: "package.conflict",
      oddEvenKeys: ["even@1.0.0", "even@2.0.0", "odd@1.0.0", "odd@2.0.0"],
      s250Count: 252,
      s250DirectShared: "2.0.0",
    });
  });
});

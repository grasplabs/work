import { z } from "zod";

import {
  dependencyMaxPackages,
  exactVersionSchema,
  integritySchema,
  npmRegistryOrigin,
  packageNameSchema,
} from "./dependencies.ts";
import { sha256Hex } from "./encoding.ts";
import { defineErrorFamily } from "./errors.ts";
import { appIdSchema } from "./ids.ts";
import { canonicalJson } from "./json.ts";

// npm packages as the registry has them, as connect fetches them for core.
// Connect is the only part of Grasp that talks to the registry: core asks
// it for a package's metadata and for one version's tarball by its
// integrity hash, and gets back data it checks again. What a package's
// metadata or bytes say is the package's own words, never instructions.

/** What connect reads of the registry, at most, per answer. */
export const registryLimits = {
  /**
   * A package's metadata (its "packument"), as sent: React's is about
   * 7 MB, TypeScript's 16. Measured on the bytes read, never on what a
   * Content-Length says.
   */
  metadataBytes: 24 * 1024 * 1024,
  /** One version's tarball, as sent. */
  archiveBytes: 16 * 1024 * 1024,
  /** Redirects followed, each within the registry's own origin. */
  redirects: 3,
  /** Versions of one package connect passes on, newest kept. */
  versions: 5000,
  /** Longest dependency range or other text of a version kept. */
  textLength: 256,
  /** Most dependencies, peers or optional dependencies a version may list. */
  edges: 256,
  /** The registry's answer of advisories for one graph, as sent (GRA-699). */
  advisoryBytes: 4 * 1024 * 1024,
  /** Most advisories connect passes on for one package. */
  advisoriesPerPackage: 1000,
  /** OSV.dev's answer for one graph's versions, as sent (GRA-749). */
  osvBytes: 4 * 1024 * 1024,
  /** Most OSV entries one version may carry on one page, as OSV sends. */
  osvEntriesPerVersion: 1000,
  /** Most pages of OSV's answer asked for one graph. */
  osvPages: 5,
  /** Most OSV entries read for one graph, over every page. */
  osvEntries: 20_000,
} as const;

/** A dependency as a version lists it: the range, or whatever it names. */
const rangesSchema = z.record(
  packageNameSchema,
  z.string().max(registryLimits.textLength)
);

/**
 * One version of a package, as connect passes it on: what resolving and
 * reviewing it needs, nothing of its README or other text.
 */
export const npmVersionSchema = z.strictObject({
  version: exactVersionSchema,
  /** When the registry says it was published (ISO 8601); null when it doesn't. */
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Its tarball's SHA-512; null when the registry has none (only SHA-1). */
  integrity: integritySchema.nullable(),
  /** The licence it reports, as it reports it; null when none. */
  license: z.string().min(1).max(128).nullable(),
  dependencies: rangesSchema,
  optionalDependencies: rangesSchema,
  peerDependencies: rangesSchema,
  /** Peers it marks optional (`peerDependenciesMeta`). */
  optionalPeers: z.array(packageNameSchema).max(registryLimits.edges),
  /** Whether it bundles dependencies inside its own tarball. */
  bundlesDependencies: z.boolean(),
  /**
   * Install scripts its metadata names (`preinstall`, `install`,
   * `postinstall`), or `hasInstallScript` when the registry only says
   * there are some. The tarball's own package.json is checked too.
   */
  installScripts: z.array(z.string().max(32)).max(8),
  /** Whether it builds native code (`gypfile`, a binding.gyp). */
  gypfile: z.boolean(),
  /** Platforms it limits itself to (`os`, `cpu`); empty for any. */
  os: z.array(z.string().max(32)).max(32),
  cpu: z.array(z.string().max(32)).max(32),
  /** Whether its publisher deprecated it. */
  deprecated: z.boolean(),
  /**
   * Whether its package.json names its types (`types`, `typings`, or a
   * `types` condition in `exports`): else resolving adds the types
   * DefinitelyTyped publishes for it, where there are any.
   */
  typed: z.boolean(),
});
export type NpmVersion = z.infer<typeof npmVersionSchema>;

/** A package's metadata as connect passes it on. */
export const npmMetadataSchema = z.strictObject({
  name: packageNameSchema,
  versions: z.array(npmVersionSchema).max(registryLimits.versions),
  /**
   * The version the registry's `latest` tag names, which npm prefers
   * among those a range allows; null when it names none.
   */
  latest: exactVersionSchema.nullable(),
});
export type NpmMetadata = z.infer<typeof npmMetadataSchema>;

/** One version's tarball, as core asks connect for it: by its integrity. */
export const npmTarballRequestSchema = z.strictObject({
  name: packageNameSchema,
  version: exactVersionSchema,
  integrity: integritySchema,
});
export type NpmTarballRequest = z.infer<typeof npmTarballRequestSchema>;

/**
 * What to look up advisories for (GRA-699): each package of a graph by
 * name, with its exact versions; at most a graph's packages in all.
 */
export const npmAdvisoriesRequestSchema = z
  .record(
    packageNameSchema,
    z.array(exactVersionSchema).min(1).max(dependencyMaxPackages)
  )
  .refine(
    (asked) =>
      Object.values(asked).reduce(
        (all, versions) => all + versions.length,
        0
      ) <= dependencyMaxPackages,
    { message: `At most ${dependencyMaxPackages} versions` }
  );
export type NpmAdvisoriesRequest = z.infer<typeof npmAdvisoriesRequestSchema>;

/** The severities the registry's advisories carry, as findings do. */
export const advisorySeverities = [
  "info",
  "low",
  "moderate",
  "high",
  "critical",
] as const;

/**
 * One advisory the registry knows for a package, as connect passes it on:
 * which one (its GitHub advisory ID, or the registry's own number), how
 * grave, its title, and the range of versions it affects, which core
 * holds each version to. Nothing else of what the registry sends.
 */
export const npmAdvisorySchema = z.strictObject({
  id: z.string().min(1).max(128),
  severity: z.enum(advisorySeverities),
  title: z.string().min(1).max(300),
  vulnerableVersions: z.string().min(1).max(registryLimits.textLength),
  /**
   * Whether it reports the package as malware: classified CWE-506,
   * Embedded Malicious Code, the closest the registry's bulk answer comes
   * to a malware verdict (it carries no type). Core refuses a graph with
   * a version it affects (GRA-699, Nick's decision of 2026-10-19).
   */
  malware: z.boolean(),
});
export type NpmAdvisory = z.infer<typeof npmAdvisorySchema>;

/** The advisories of each package asked about, by name: only those. */
export type NpmAdvisories = Record<string, NpmAdvisory[]>;

/**
 * An OpenSSF malicious-packages report (`MAL-2026-12435`), as OSV.dev
 * names one, the way connect passes it on (GRA-749): the ID alone, in
 * the form OSV gives every `MAL-` entry.
 */
export const malwareReportIdSchema = z.string().regex(/^MAL-\d{4}-\d{1,12}$/u);

/**
 * The versions OSV.dev reports as malware (GRA-749), among those asked:
 * each with the report that says so. None, when it reports none.
 */
export const npmMalwareReportsSchema = z
  .array(
    z.strictObject({
      name: packageNameSchema,
      version: exactVersionSchema,
      id: malwareReportIdSchema,
    })
  )
  .max(dependencyMaxPackages * 16);
export type NpmMalwareReports = z.infer<typeof npmMalwareReportsSchema>;

/** The registry, as connect reaches it for core. */
export interface PackageRegistryApi {
  /** A package's metadata, or `package.not_found`. */
  npmMetadata: (name: string) => Promise<NpmMetadata>;
  /**
   * One version's tarball, whose SHA-512 is `integrity`: its bytes, or
   * `package.integrity_mismatch` when the registry sent others.
   */
  npmTarball: (request: NpmTarballRequest) => Promise<Uint8Array>;
  /**
   * The advisories the registry knows for the packages `request` names
   * (GRA-699), or `package.registry_unavailable`: never an empty answer
   * for one it couldn't read. `package.advisories_unchecked` for a request
   * naming `constructor`, which the registry never answers.
   */
  npmAdvisories: (request: NpmAdvisoriesRequest) => Promise<NpmAdvisories>;
  /**
   * The versions `request` names that OSV.dev reports as malware
   * (GRA-749), or `package.malware_unchecked`: never an empty answer for
   * one it couldn't read.
   */
  npmMalwareReports: (
    request: NpmAdvisoriesRequest
  ) => Promise<NpmMalwareReports>;
}

/** Why fetching, resolving or building a package was refused. */
export const packageErrors = defineErrorFamily({
  "package.invalid": "That isn't a package name, version or integrity hash.",
  "package.not_found":
    "This code package doesn't exist. Ask Grasp in the chat to use another.",
  "package.registry_unavailable":
    "The code package library can't be reached right now. Try again in a minute.",
  "package.registry_busy":
    "Too many packages are being read from the registry at once. Try again in a moment.",
  "package.redirect_refused":
    "The registry sent the request somewhere other than the registry.",
  "package.too_large": "This code package is too large for Grasp.",
  "package.malware_unchecked":
    "Grasp couldn't check these code packages for harmful code just now. Try again in a minute.",
  "package.advisories_unchecked":
    "Advisories can't be checked for constructor: the npm registry refuses to answer for a package of that name.",
  "package.integrity_mismatch":
    "The registry sent other bytes than the package's integrity hash names.",
  "package.unsupported_source":
    "Packages come from the npm registry by version range only: no repository, file, URL, alias or tag.",
  "package.unresolvable":
    "No version of a code package fits and is at least three days old. Ask Grasp in the chat to use another, or try again later.",
  "package.conflict":
    "These code packages need versions that can't work together. Ask Grasp in the chat to pick versions that do.",
  "package.quota": "These code packages are too large together.",
  "package.refused":
    "The code packages couldn't be set up. Ask Grasp in the chat to try another way.",
  "package.scan_overdue":
    "Grasp's safety check for code packages is behind, so nothing can be added right now. Try again later.",
});

/**
 * How long a version must have been published before it is resolved to:
 * the repo's own rule for its dependencies (pnpm's `minimumReleaseAge`).
 */
export const packageMaturityMs = 3 * 24 * 60 * 60 * 1000;

/**
 * Most pared-down registry metadata held in memory across one resolution:
 * kept well under core's 128 MB Worker isolate limit alongside idle overhead.
 * Past this, resolving refuses with `package.quota`.
 */
export const resolveMetadataMaxBytes = 48 * 1024 * 1024;

/**
 * Most semver work performed across one resolution (each comparator in a range
 * counts as 1 per test and 32 when first compiled, plus lazy version parsing
 * and sorting): keeps worst-case CPU well under 2 s on any input shape while
 * real requests use under 1%. Past this, resolving refuses with `package.quota`.
 */
export const resolveMaxRangeTests = 3_500_000;

/**
 * Most unification passes after walking the dependency graph: each repeat only
 * runs when the prior pass removed at least one copy, so unification is
 * monotone; reaching the cap stops early and keeps the surviving copies rather
 * than refusing. Kept at 8: real and fuzzed graphs use at most 4 passes, while
 * dense 500-package graphs cost ~16-35 ms CPU per pass so higher caps (32, 64)
 * would add 0.5-1.7 s on top of walking and verifying.
 */
export const resolveMaxUnifyPasses = 8;

/**
 * What one package version may store, and what one build loads, in the
 * package builder's 128 MB isolate: past these a package is refused with
 * a reason rather than stopped by the runtime. A version is stored once,
 * for every App (the compiler's `packages/stored.ts`), and a build reads
 * only the files it loads, so nothing bounds a graph as a whole.
 */
export const packageLimits = {
  /**
   * The tarballs one request for packages fetches to check them, together:
   * the versions not stored yet. Core holds one at a time, so this bounds
   * the request's time and downloads, not its memory.
   */
  archiveBytes: 24 * 1024 * 1024,
  /**
   * Everything one version's tarball decompresses to: counted as gunzip
   * makes it and never held, so an archive bomb ends here. Source maps,
   * TypeScript sources, docs and other builds count only against this.
   */
  unpackedBytes: 256 * 1024 * 1024,
  /**
   * What one version stores: its JavaScript and JSON, each file deflated
   * (about a quarter of its size), and its index. Bounds what the
   * builder holds while it stores one, and core while it uploads it. The
   * largest measured, @mui/icons-material (21,505 files of code, 16.3 MB),
   * stores 8.9 MB.
   */
  storedBytes: 24 * 1024 * 1024,
  /**
   * The declaration files one version stores beside its code, as they
   * are (`.d.ts`, `.d.mts`, `.d.cts`), for the type check of the App code
   * that imports it: of the real requests' 552 versions, the most is
   * 2.5 MB (@types/node). Past it, or where they would take the version past
   * `storedBytes` or its index past `indexBytes`, none is stored and the
   * package is typed loosely: no package is refused for its types.
   */
  typesBytes: 8 * 1024 * 1024,
  /**
   * The declaration files one type check is handed, of the packages the
   * App's approved packages reach: the real requests' graphs hold 0.02
   * to 4.7 MB. Past it, the check types the App's packages loosely.
   */
  checkTypesBytes: 8 * 1024 * 1024,
  /**
   * A JSON file an App imports from a package with types, which the check
   * is handed to type what the App reads of it, counted with its
   * package's declarations. A larger one (an icon set is megabytes) is
   * left out, so the import is typed loosely with a warning: a type made
   * of every value of such a file checks little more and costs the check
   * its memory.
   */
  checkJsonBytes: 256 * 1024,
  /**
   * One version's index as a build reads it: its package.json and every
   * file's path and place. What a build holds of a package it loads
   * from; @mui/icons-material's is 2.3 MB.
   */
  indexBytes: 4 * 1024 * 1024,
  /**
   * The index text one build call reads together, of the packages it has
   * reached, as each index inflates to: the largest graphs measured reach
   * 3 to 4 MB. Parsed, an index takes about twice its text in heap
   * (@mui/icons-material: 2.3 MB of text, 5.1 MB parsed). Past
   * it, what the call hasn't built is refused as packages too large
   * together (`tooLargeSentence`).
   */
  buildIndexBytes: 8 * 1024 * 1024,
  /**
   * The reads one build call has under way at once, of package files and
   * indexes, and the bytes they hold together, deflated and inflated: a
   * read waits for its place before it allocates. Many small reads under
   * way let core merge them into few storage reads (`storedReader`); the
   * bytes bound what a barrel's `export *` read ahead, or esbuild loading
   * hundreds of modules at once, holds.
   */
  buildReads: 256,
  buildReadBytes: 4 * 1024 * 1024,
  /**
   * What one build may load, in modules and in bytes of code, counted as
   * esbuild asks for each: esbuild parses every module a build reaches,
   * kept or not, in memory that grows with each module and each byte. A
   * build is a group of the entries the App imports that share packages,
   * the code they share loaded once; a group past these is refused, never
   * built as copies, and an entry past them on its own refused alone.
   * Counted by Cloudflare in the builder's Dynamic Worker (PR #3026), a
   * group at both limits counts 90 to 92 MB alone, and 140 to 148 MB
   * when the builder still held a graph's every package beside it. Code costs about 12 MB a MB, modules 2 to 6 MB a hundred
   * up to 1,500 and more past it. Within them, one copy each: ag-grid with
   * MUI and its icons, and MUI with recharts and date-fns (1,011 modules,
   * 2.9 MB). lucide-react taken whole (1,862 modules) is refused.
   */
  buildModules: 1250,
  buildBytes: 3 * 1024 * 1024,
} as const;

/** What to do instead of a package, or a set of them, too large for an App. */
const smallerPackage = "Choose a smaller package, or one that does less.";

/**
 * Why package `name` can't be used as the App's packages stand: it is too
 * large on its own (`alone`), or the App's packages are together. Core
 * says it of a graph past a limit, the package builder of a group of
 * entries too large together; both pass it on as it is.
 */
export const tooLargeSentence = (name: string, alone: boolean): string =>
  `${alone ? `${name} is too large to use in an App.` : `${name} can't be added: the App's packages are too large together.`} ${smallerPackage}`;

/**
 * Node.js's own modules (`builtinModules` of `node:module`, Node 24), by
 * their bare names: what a package imports of Node rather than of npm,
 * which no page or App server has.
 */
const nodeModules = new Set([
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "sys",
  "timers",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

/** The Node.js module `specifier` names (`node:fs/promises`, `stream`), if it names one. */
export const nodeModuleOf = (specifier: string): string | undefined => {
  const prefixed = specifier.startsWith("node:");
  const [name = ""] = (prefixed ? specifier.slice(5) : specifier).split("/");
  return prefixed || nodeModules.has(name) ? name : undefined;
};

/** What to try instead of a package made for Node.js. */
export const forNode =
  "The package is made for Node.js: look for a browser build of it, or another package that does the same.";

/** Why `who` can't be built: it imports `module` of Node.js. */
export const needsNode = (who: string, module: string): string =>
  `${who} needs Node.js's ${module} module, which a page and an App's server don't have. ${forNode}`;

/** Whether `text` is a `tooLargeSentence`, of any package. */
export const isTooLargeSentence = (text: string): boolean =>
  /^\S+ (?:is too large to use in an App\.|can't be added: the App's packages are too large together\.) Choose a smaller package, or one that does less\.$/u.test(
    text
  );

/** `bytes` as a size a person reads, as the limits are written. */
export const megabytes = (bytes: number): string => `${bytes / 1024 / 1024} MB`;

/**
 * What code imports of its packages: a direct dependency's name, or a
 * subpath of it (`date-fns/format`), never a relative or absolute path.
 */
export const packageEntrySchema = z
  .string()
  .max(256)
  .regex(
    /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/u,
    "a package or one of its subpaths"
  );

/** The package an entry is of: `date-fns/format` is `date-fns`'s. */
export const entryPackage = (entry: string): string => {
  const segments = entry.split("/");
  return entry.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : (segments[0] ?? entry);
};

/**
 * The modules of React and React DOM the kit provides, by specifier: a
 * page's packages import these from the kit, never a copy of their own.
 */
export const kitPeers: readonly string[] = [
  "react",
  "react/jsx-runtime",
  "react/compiler-runtime",
  "react-dom",
  "react-dom/client",
];

/** The package names whose versions the kit fixes in App pages, derived from {@link kitPeers}. */
export const kitPeerPackages: ReadonlySet<string> = new Set(
  kitPeers.map(entryPackage)
);

/**
 * The package DefinitelyTyped publishes `name`'s types as: `@types/<name>`,
 * `@types/<scope>__<name>` for a scoped one.
 */
export const definitelyTyped = (name: string): string =>
  `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;

/**
 * Whether the kit types package `name` itself, so App code and packages
 * alike read the kit's types for it: React and React DOM, and the types
 * DefinitelyTyped publishes for them.
 */
export const kitTyped = (name: string): boolean =>
  kitPeerPackages.has(name) ||
  [...kitPeerPackages].some((peer) => definitelyTyped(peer) === name);

/** What the source asks for: its dependencies, and why. */
export const dependencyIntentSchema = z
  .strictObject({
    /** Whose they are: an App's. */
    app: appIdSchema,
    purpose: z.string().trim().min(1).max(500),
    /**
     * package.json's `dependencies`: each name and its range, as pairs,
     * never an object keyed by name. Grasp's RPC (Cap'n Web) deletes every
     * key an object inherits from Object.prototype as it decodes one, so
     * a dependency named `constructor` would vanish on the way in.
     */
    dependencies: z
      .array(
        z.strictObject({
          name: packageNameSchema,
          range: z.string().min(1).max(registryLimits.textLength),
        })
      )
      .max(dependencyMaxPackages)
      .refine(
        (pairs) => new Set(pairs.map(({ name }) => name)).size === pairs.length,
        { message: "Each dependency once" }
      ),
    /** What the code imports of them; each dependency's own name unless given. */
    entries: z.array(packageEntrySchema).min(1).max(256).optional(),
    /**
     * Packages of the approved set to take out, by name. Everything else
     * approved stays: a request adds to the set.
     */
    remove: z.array(packageNameSchema).max(dependencyMaxPackages).optional(),
  })
  .refine(
    ({ dependencies, remove }) =>
      dependencies.length > 0 || (remove?.length ?? 0) > 0,
    { message: "Ask for a package or remove one", path: ["dependencies"] }
  );
export type DependencyIntent = z.input<typeof dependencyIntentSchema>;

/** One package of a lock, by `name@version`. */
const lockedPackageSchema = z.strictObject({
  name: packageNameSchema,
  version: exactVersionSchema,
  integrity: integritySchema,
  license: z.string().min(1).max(128).nullable(),
  /** When the registry says it was published: why it was mature enough. */
  publishedAt: z.iso.datetime({ offset: true }),
  /**
   * The exact version each of its dependencies and peers resolved to, by
   * name, as npm 7 and later install them: a required peer is installed
   * when nothing else brings it; an optional dependency or peer is here
   * only when the graph has that package for another reason.
   */
  dependencies: z.record(packageNameSchema, exactVersionSchema),
});
export type LockedPackage = z.infer<typeof lockedPackageSchema>;

/**
 * `grasp.lock.json`: the exact graph a source's dependencies resolved to.
 * Every package by exact version and integrity, with each edge resolved,
 * and the entries the code imports. What an approval names, by its hash
 * (`graspLockHash`): any other package, version, byte, edge or entry is
 * another graph.
 */
export const graspLockSchema = z
  .strictObject({
    lockfileVersion: z.literal(2),
    registry: z.literal(npmRegistryOrigin),
    /** The dependencies as they were asked for. */
    requested: z.record(packageNameSchema, z.string()),
    /** Each direct dependency's exact version. */
    direct: z.record(packageNameSchema, exactVersionSchema),
    entries: z.array(packageEntrySchema).max(256),
    packages: z.record(z.string(), lockedPackageSchema),
  })
  .superRefine(({ direct, packages }, context) => {
    // Each version under its own key alone: one listed twice would be two
    // copies of it, which a build fetches and unpacks once.
    for (const [key, entry] of Object.entries(packages)) {
      if (key !== `${entry.name}@${entry.version}`) {
        context.addIssue({
          code: "custom",
          path: ["packages", key],
          message: `${key} names ${entry.name}@${entry.version}`,
        });
      }
    }
    // Closed: every edge leads to a package of the lock, so a build never
    // reaches one nobody approved.
    const edges = [
      ...Object.entries(direct),
      ...Object.values(packages).flatMap((entry) =>
        Object.entries(entry.dependencies)
      ),
    ];
    for (const [name, version] of edges) {
      if (!Object.hasOwn(packages, `${name}@${version}`)) {
        context.addIssue({
          code: "custom",
          path: ["packages"],
          message: `${name}@${version} isn't a package of the lock`,
        });
      }
    }
    if (Object.keys(packages).length > dependencyMaxPackages) {
      context.addIssue({
        code: "custom",
        path: ["packages"],
        message: `At most ${dependencyMaxPackages} packages`,
      });
    }
  });
export type GraspLock = z.infer<typeof graspLockSchema>;

/**
 * An approved graph's types-only part, which core resolves once, after
 * the approval, and pins for the graph (`package_types`): the types
 * DefinitelyTyped publishes for packages the App asks for that name none
 * of their own (`direct`, by the `@types` package's name), and the
 * packages only they reach (`packages`). They never run: no build reads
 * them, no request, approval or graph hash has them, and the type check
 * of the App's code alone reads their declaration files. Their edges may
 * lead to the graph's code packages.
 */
export const packageTypesLockSchema = z.strictObject({
  direct: z.record(packageNameSchema, exactVersionSchema),
  packages: z
    .record(z.string(), lockedPackageSchema)
    .refine((packages) => Object.keys(packages).length <= dependencyMaxPackages)
    .refine((packages) =>
      Object.entries(packages).every(
        ([key, entry]) => key === `${entry.name}@${entry.version}`
      )
    ),
});
export type PackageTypesLock = z.infer<typeof packageTypesLockSchema>;

/**
 * What names a lock, and so a graph: the SHA-256 of its canonical JSON,
 * but for the ranges it was asked with, which install nothing: the same
 * packages asked for by other ranges are the same graph. It says which
 * graph, never that the graph is safe.
 */
export const graspLockHash = async ({
  requested: _ranges,
  ...graph
}: GraspLock): Promise<string> => await sha256Hex(canonicalJson(graph));

/**
 * What an App's code takes of each approved entry it imports, by entry,
 * sorted: the names it imports or re-exports by name, `default`, and `*`
 * where it takes the entry whole (`import * as`, `export *`, `import()`),
 * as no name says what it reads, and `entryLoads` where the code imports
 * it for what it does as it loads. One nobody imports isn't listed. The
 * builder builds each entry down to these, as the bundler's tree shaking
 * does for an App bundled whole.
 */
export type PackageImports = Readonly<Record<string, readonly string[]>>;

/** What `PackageImports` names for a whole entry: every name. */
export const wholeEntry = "*";

/**
 * What `PackageImports` holds for an entry the code imports for what it
 * does as it loads (`import "x"`, `import {} from "x"`, `export {} from
 * "x"`), whatever names it takes besides: its side effects then run. A
 * lone surrogate, which no import or export can name, as a module's
 * names are well-formed Unicode (ECMA-262, IsStringWellFormedUnicode).
 */
export const entryLoads = "\uD800";

/**
 * The text of a name an import or export statement takes or gives, as an
 * ESTree `ModuleExportName` holds it: an identifier's name, or a string's
 * value (`export { a as "b" }`); undefined for any other node.
 */
export const moduleExportNameOf = (node: unknown): string | undefined => {
  if (typeof node !== "object" || node === null) {
    return undefined;
  }
  const name: unknown =
    Reflect.get(node, "type") === "Literal"
      ? Reflect.get(node, "value")
      : Reflect.get(node, "name");
  return typeof name === "string" ? name : undefined;
};

/**
 * What the file of a chunk the builder splits off starts with: code two
 * or more entries share, or that one loads only as it runs (`import()`),
 * named for a hash of its content. No entry's file can start with it, as
 * no entry does.
 */
export const packageChunkPrefix = "~";

/**
 * The npm registry's path of version `version` of package `name`'s
 * tarball, which the package builder fetches each version by and the
 * gateway's package store serves (apps/gateway/src/builder.ts).
 */
export const npmTarballPath = (name: string, version: string): string =>
  `/${name}/-/${name.split("/").at(-1) ?? name}-${version}.tgz`;

/**
 * The file the package builder builds an approved package's entry to,
 * e.g. `date-fns~format.js`, which the files of its build import it by.
 */
export const packageFileName = (entry: string): string =>
  // `~` as `@` first, so `~` stands only for `/`: no two entries (`a~b` and
  // `a/b`, say) share a name, in only the characters a release artifact's
  // path takes. An entry (`packageEntrySchema`) has `@` only as its first
  // character, a scope's, and never starts with `~`, so an `@` after the
  // first is always a `~`, and no entry's file is a chunk's
  // (`packageChunkPrefix`).
  `${entry.replaceAll("~", "@").replaceAll("/", "~")}.js`;

/** A chunk's file: its prefix, a hash of its content (esbuild's in capitals and digits, the package builder's in base 36), `.js`. */
const packageChunkSchema = z.string().regex(/^~[A-Za-z0-9]{1,32}\.js$/u);

/**
 * Where a stored package version's index is in its blob (`at`, `length`
 * deflated, `size` inflated), its SHA-256 as stored, and what grouping
 * entries reads of it before any build: the dependencies its code never
 * names (`unnamed`) and whether it holds code at all (`holdsCode`).
 */
export const storedPackageSchema = z.strictObject({
  at: z.number().int().min(0),
  length: z.number().int().min(0),
  size: z.number().int().min(0),
  sha256: z.string().max(64),
  unnamed: z.array(packageNameSchema).max(registryLimits.edges * 3),
  holdsCode: z.boolean(),
  /**
   * Where its declaration files' own index is, for the type check of the
   * App code that imports it: a section of the blob a build never reads,
   * so they cost a build nothing; none where it stores none.
   */
  types: z
    .strictObject({
      at: z.number().int().min(0),
      length: z.number().int().min(0),
      size: z.number().int().min(0),
      sha256: z.string().max(64),
    })
    .nullable(),
});
export type StoredPackage = z.infer<typeof storedPackageSchema>;

/**
 * The layout of a stored blob: what the package builder writes and reads
 * (the compiler's `packages/stored.ts`). Change it whenever either
 * changes.
 */
const storedLayout = 2;

/**
 * The format of a stored version: its layout, and the `buildBytes` it was
 * stored under, which decides what it holds (a file past it is listed,
 * never stored; a nested package.json past it is never read). A row of
 * another format is stored again before a build reads it, so changing
 * either stores every version again as builds reach it.
 */
export const storedPackageFormat = `${storedLayout}:${packageLimits.buildBytes}`;

/** A stored package version's blob: its size, its SHA-256 (hex), and its index. */
export const storedBlobSchema = z.strictObject({
  size: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  index: storedPackageSchema,
});
export type StoredBlob = z.infer<typeof storedBlobSchema>;

/**
 * What the builder answers storing one tarball with: its blob (the blob
 * itself written piece by piece); or why it can't be stored, and the
 * limit it is past, when that is why.
 */
export const packageStoreAnswerSchema = z.discriminatedUnion("ok", [
  storedBlobSchema.extend({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    refusals: z.array(z.string().max(500)).min(1).max(50),
    limit: z.enum(["unpackedBytes", "storedBytes", "indexBytes"]).optional(),
  }),
]);
export type PackageStoreAnswer = z.infer<typeof packageStoreAnswerSchema>;

/**
 * What the builder answers a build with: each entry's module and the
 * chunks they share, which import each other by file (`./<file>`, an
 * entry's its `packageFileName`), and why each entry that doesn't build
 * for its target doesn't; or the stored packages it read back other than
 * they were stored (`corrupt`), of which it used nothing.
 */
export const packageBuildAnswerSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    modules: z.record(packageEntrySchema, z.string()),
    chunks: z.record(packageChunkSchema, z.string()),
    refused: z.record(packageEntrySchema, z.array(z.string().max(500)).max(50)),
    /** The entries whose module stands in for a CommonJS one: its `"*"` export is the entry's namespace. */
    commonJs: z.array(packageEntrySchema),
  }),
  z.strictObject({
    ok: z.literal(false),
    corrupt: z.array(z.string().max(512)).min(1),
  }),
]);
export type PackageBuildAnswer = z.infer<typeof packageBuildAnswerSchema>;

/**
 * The head of a lock's package types: the size and SHA-256 of their one
 * object (`[u32 length][the list, packageTypesSchema][each file]`), which
 * the builder says before its first piece and storage checks it against.
 * What core keeps beside the object, the one read that tells whether the
 * types are kept, and what keys a check of them: the SHA-256 names all.
 */
export const packageTypesBlobSchema = z.strictObject({
  size: z
    .number()
    .int()
    .min(0)
    .max(packageLimits.checkTypesBytes + packageLimits.indexBytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});

/**
 * The list at the start of a lock's package types' object, for the type
 * check of the App code that imports them (the compiler's
 * `packages/types.ts`): how the packages link (`direct`, `edges`, as the
 * lock has them), the entries typed loosely, because their package has
 * no types among the App's approved packages (`loose`), or because its
 * types with the others' are more than a check is handed (`tooLarge`),
 * and each declaration file and package.json after it, in the order
 * `files` lists them by `<name@version>/<path>` and size.
 */
export const packageTypesSchema = z.strictObject({
  entries: z.array(packageEntrySchema).max(256),
  direct: z.record(z.string(), z.string()),
  edges: z.record(z.string(), z.record(z.string(), z.string())),
  loose: z.array(packageEntrySchema).max(256),
  tooLarge: z.array(packageEntrySchema).max(256),
  files: z
    .array(z.tuple([z.string().max(1024), z.number().int().min(0)]))
    .max(65_536),
});

/**
 * What the builder answers for the types of a lock's packages: their
 * object's head (`packageTypesBlobSchema`), the object written piece by
 * piece; or the stored packages it read back other than stored.
 */
export const packageTypesAnswerSchema = z.discriminatedUnion("ok", [
  packageTypesBlobSchema.extend({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    corrupt: z.array(z.string().max(512)).min(1),
  }),
]);
export type PackageTypesAnswer = z.infer<typeof packageTypesAnswerSchema>;

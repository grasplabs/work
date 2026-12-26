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

// npm packages as the registry has them. Core asks connect for a
// package's metadata, advisories and malware reports, and gets back data
// it checks again; the package builder (packages/builder) fetches the
// tarballs of an approved lock itself, through the gateway's package store
// hosted and the registry or a mirror of it on-prem, each checked against
// the lock's integrity. What a package's metadata or bytes say is the
// package's own words, never instructions.

/** What connect reads of the registry, at most, per answer. */
export const registryLimits = {
  /**
   * A package's metadata (its "packument"), as sent: TypeScript's is
   * about 16 MB, Next.js's 32. Read as it arrives, all but what is passed
   * on let go of, so this bounds how long a read takes, not what it
   * holds. Measured on the bytes read, never on what a Content-Length
   * says.
   */
  metadataBytes: 128 * 1024 * 1024,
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
const npmVersionSchema = z.strictObject({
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
type NpmAdvisoriesRequest = z.infer<typeof npmAdvisoriesRequestSchema>;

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
const npmAdvisorySchema = z.strictObject({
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
const malwareReportIdSchema = z.string().regex(/^MAL-\d{4}-\d{1,12}$/u);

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
  "package.unsupported_source":
    "Packages come from the npm registry by version range only, or as an npm: alias with one: no repository, file, URL or tag.",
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
 * The most an App's server code takes of its approved packages' files
 * together: each runs in the App's server isolate, which the Worker
 * Loader is handed as text (core reads it as the Loader asks for the
 * isolate's modules, server-packages.ts `loadPackages`), and which parses it within
 * the second a Worker's start has, in an isolate of 128 MB beside the
 * App's own code and the text core holds as it hands it over. On-prem
 * the text goes to the sandbox in one message with the App's modules,
 * which the supervisor takes up to 14 MiB of for a call
 * (rpc-target.ts `browserMessageSize`). Past it, the package builder
 * refuses each entry asked for, naming the package that is past it alone
 * (`tooLargeSentence`) or the packages together
 * (`tooLargeTogetherSentence`), for good; core keeps no build that is.
 */
export const serverPackageBytes = 8 * 1024 * 1024;

/**
 * The most one file of an approved package's build for a page may be: a
 * release artifact's most (`platformLimits.artifactBytes`), as each file
 * is sealed as one. Past it, its entry is refused, naming its package.
 */
export const pagePackageFileBytes = 32 * 1024 * 1024;

/**
 * The most a page's build of its approved packages may come to, its
 * files together: each is copied into the App's frame as it is previewed
 * and into each release that seals it, storage to storage. Past it, the
 * package builder refuses each entry asked for (`tooLargeSentence`,
 * `tooLargeTogetherSentence`), for good.
 */
export const pagePackageBytes = 64 * 1024 * 1024;

/**
 * The most of a lock's package types one type check holds: the checker's
 * isolate has 128 MB, of which its check may take 94.4 MB
 * (`checkMemoryCeiling`, 90 MiB) and the kit's types 3.3 MB, leaving
 * about 30 MB for the JavaScript heap, the compiled checker and these
 * types, which it holds whole as the check reads them. The real requests'
 * graphs hold 0.02 to 4.7 MB. The package builder packs the packages
 * smallest first up to it: a package whose types don't fit beside the
 * smaller ones is typed loosely alone (`tooLarge`), the others keep their
 * types. No App is refused for its packages' types.
 */
export const checkTypesBytes = 8 * 1024 * 1024;

/**
 * The most of a lock's package types' list (`packageTypesSchema`'s
 * `files`, as JSON) the package builder writes in their head: a package
 * whose files' list doesn't fit beside the smaller packages', as one past
 * `checkTypesBytes`, is typed loosely alone (`tooLarge`). About 6,000 declaration files at
 * their usual path's length, where a check of 8 MiB of them holds a few
 * thousand; the head's other parts (its entries, and how its at most
 * 2,000 packages link) take about 700 KiB at most, so the head stays
 * under what core reads of it (`packageManifestBytes`). An icon set's
 * types (21,500 files) pass it alone.
 */
export const checkTypesListBytes = 512 * 1024;

/**
 * What one package build may unpack, its tarballs' files together
 * (packages/builder's `unpackedBytes`).
 */
export const packageUnpackedBytes = 1536 * 1024 * 1024;

/**
 * The most files one build of the package builder may make
 * (`packageManifestSchema`), and so what one page's build loads of its
 * packages at the most. Builds of popular packages made (December 2026,
 * the builder's own build of each): 1 file for most (38 of 50), 97 for
 * mermaid, 121 for @codemirror/language-data, 161 for excalidraw, 300 for
 * react-syntax-highlighter's lazy Prism and 310 for shiki, the most of any
 * one; Apps that take several such together made 322 to 1,193. Past it,
 * the builder refuses each entry asked for as too large (alone or
 * together), for good, as past `pagePackageBytes`.
 */
export const packageBuildFiles = 2048;

/**
 * The most characters a class a package's stylesheet declares may have
 * for its build's manifest to name it (`packageFileSchema`'s `classes`):
 * a page writes no longer one, and the builder leaves a longer one out.
 */
export const stylesheetClassChars = 128;

/**
 * The most the classes a build's stylesheets declare take of its
 * manifest, as JSON: the builder names them stylesheet by stylesheet, in
 * the order the manifest lists them, each in the order it declares them,
 * until they take this much, and leaves the rest out. The largest
 * stylesheets a page imports (a grid's or an icon font's, some thousands
 * of classes) take tens of KB each.
 */
export const packageClassBytes = 256 * 1024;

/**
 * The most the first line of the package builder's answer (its manifest,
 * `packageManifestSchema`, or a types head, `packageTypesHeadSchema`)
 * may be, as core reads it whole before the files after it: 512 bytes a
 * file at `packageBuildFiles` (its address, SHA-256, size and the files
 * it imports; the measured most was 362 a file on average, for 1,193
 * files that import each other 3,080 times), 512 KiB for the names its
 * entries export (the most measured, an icon set's 10,750, took 207 KB)
 * and what its stylesheets' classes take (`packageClassBytes`). A build
 * whose manifest is past it is refused as too large together, as one
 * past `packageBuildFiles`.
 */
export const packageManifestBytes =
  packageBuildFiles * 512 + 512 * 1024 + packageClassBytes;

/**
 * The most entries one build of the package builder takes
 * (`packageBuildEntriesSchema`): what an App imports of its packages at
 * once, each subpath one (`date-fns/format`). Past it, core refuses the
 * build before asking the builder (`tooManyEntriesSentence`), and the
 * builder a request (protocol.ts), so no build runs a Rolldown build per
 * entry past it. A manifest refusing every one, by its name (at most 256)
 * and one reason (at most 500 characters) each, stays under what core
 * reads of one (`packageManifestBytes`). An App that imports 300 subpaths
 * of one package builds.
 */
export const packageBuildEntries = 1024;

/** The refusal of a build of more entries than one takes (`packageBuildEntries`). */
export const tooManyEntriesSentence = `The App imports more than ${packageBuildEntries} parts of its packages at once. Import fewer.`;

/**
 * The most artifacts an App's own code makes in a release: its server
 * modules, the files generated of it, the SDK's modules, its pages' code
 * and the kit's files, for an App of at most `platformLimits.authoringFiles`
 * files. What a release held at the most before its packages' files were
 * artifacts of their own.
 */
const appOwnArtifacts = 1024;

/**
 * The most artifacts one release names (`releaseManifestSchema`): the
 * App's own and the files of both its builds of packages, its server
 * code's and its pages', each at most `packageBuildFiles`, so a build
 * that previews and passes the check never fails at publish for its
 * count. Its manifest, about 250 bytes an artifact, is then at most about
 * 1.3 MB, inside the 2 MB a database row holds.
 */
export const releaseArtifacts = appOwnArtifacts + 2 * packageBuildFiles;

/** What to do instead of a package, or a set of them, too large for an App. */
const smallerPackage = "Choose a smaller package, or one that does less.";

/**
 * Why package `name` can't be used now: it is too large for an App. The
 * package builder says it of an entry past what a page's file or an
 * App's server code takes; core passes it on as it is.
 */
export const tooLargeSentence = (name: string): string =>
  `${name} is too large for an App right now. ${smallerPackage}`;

/**
 * The modules of Node.js's own that need nothing of a host, by
 * specifier: data and computation alone (bytes, events, streams, paths,
 * URLs, compression, hashes), never a file, a socket, a process or the
 * machine. The package builder bundles a pure-JavaScript build of each
 * into the page or App server code whose package imports it (its
 * `src/node`), so no App isolate needs Node.js's compatibility layer: a
 * `node:` import of one is always that build; a bare one is the
 * package's lock's own package of that name first (npm's `buffer`,
 * `events`, `punycode`), else that build. `process` is a sandboxed
 * stand-in that tells nothing of the machine.
 */
const safeNodeModules: ReadonlySet<string> = new Set([
  "assert",
  "assert/strict",
  "buffer",
  "crypto",
  "events",
  "path",
  "path/posix",
  "process",
  "punycode",
  "querystring",
  "stream",
  "stream/promises",
  "stream/web",
  "string_decoder",
  "timers",
  "timers/promises",
  "url",
  "util",
  "util/types",
  "zlib",
]);

/**
 * Node.js's other modules (`builtinModules` of `node:module`, Node 24), by
 * their bare names: what a package imports of Node rather than of npm
 * that reaches the host (files, sockets, processes, the machine), which
 * no page or App server has.
 */
const hostNodeModules = new Set([
  "async_hooks",
  "child_process",
  "cluster",
  "console",
  "constants",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "perf_hooks",
  "readline",
  "repl",
  "sys",
  "tls",
  "trace_events",
  "tty",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
]);

/** The Node.js module `specifier` names (`node:fs/promises`, `stream`), if it names one. */
export const nodeModuleOf = (specifier: string): string | undefined => {
  const prefixed = specifier.startsWith("node:");
  const [name = ""] = (prefixed ? specifier.slice(5) : specifier).split("/");
  return prefixed || hostNodeModules.has(name) || safeNodeModules.has(name)
    ? name
    : undefined;
};

/**
 * The module of {@link safeNodeModules} `specifier` names (`node:buffer`,
 * `stream/promises`), if it names one: any other of Node.js's, a subpath
 * of one none lists (`path/win32`) among them, needs Node.js.
 */
export const safeNodeModuleOf = (specifier: string): string | undefined => {
  const module = specifier.startsWith("node:")
    ? specifier.slice("node:".length)
    : specifier;
  return safeNodeModules.has(module) ? module : undefined;
};

/** What to try instead of a package made for Node.js. */
const forNode =
  "The package is made for Node.js: look for a browser build of it, or another package that does the same.";

/** Why `who` can't be built: it imports `module` of Node.js. */
export const needsNode = (who: string, module: string): string =>
  `${who} needs Node.js's ${module} module, which a page and an App's server don't have. ${forNode}`;

/**
 * Why each entry of a build is refused where its files together are past
 * what a page or the App's server takes, though no one entry's files are:
 * none of them alone is the cause.
 */
export const tooLargeTogetherSentence = (target: "page" | "server"): string =>
  `The App's ${target} packages are too large together for an App right now. Choose fewer or smaller packages.`;

/** Whether `text` is a `tooLargeSentence`, of any package. */
export const isTooLargeSentence = (text: string): boolean =>
  /^\S+ is too large for an App right now\. Choose a smaller package, or one that does less\.$/u.test(
    text
  );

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

/** A record by entry of at most `packageBuildEntries` entries, each `value`. */
export const packageBuildEntriesSchema = <T extends z.ZodType>(value: T) =>
  z
    .record(packageEntrySchema, value)
    .refine(
      (record) => Object.keys(record).length <= packageBuildEntries,
      `at most ${packageBuildEntries} entries`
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
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "react-dom/server",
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

/**
 * Where an edge of a lock leads, as its `direct` and each package's
 * `dependencies` give it under the name code imports it by: the exact
 * version of the package of that name, or `<target>@<version>` for an
 * npm alias (`"string-width-cjs": "npm:string-width@^4.2.0"`), the
 * package it stands for. An exact version never has an `@`, and a
 * target's always does, so the one never reads as the other.
 */
const lockedEdgeSchema = z
  .string()
  .max(400)
  .refine(
    (value) => {
      const at = value.lastIndexOf("@");
      return at === -1
        ? exactVersionSchema.safeParse(value).success
        : packageNameSchema.safeParse(value.slice(0, at)).success &&
            exactVersionSchema.safeParse(value.slice(at + 1)).success;
    },
    { message: "an exact version, or <package>@<exact version>" }
  );

/**
 * The package an edge of a lock imported as `name` leads to
 * (`lockedEdgeSchema`): `name` at that version, or an alias's target.
 */
export const lockedTarget = (
  name: string,
  edge: string
): { name: string; version: string } => {
  const at = edge.lastIndexOf("@");
  return at === -1
    ? { name, version: edge }
    : { name: edge.slice(0, at), version: edge.slice(at + 1) };
};

/** The key in a lock's `packages` of the package an edge imported as `name` leads to. */
export const lockedKey = (name: string, edge: string): string => {
  const target = lockedTarget(name, edge);
  return `${target.name}@${target.version}`;
};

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
   * the name it imports it by (`lockedEdgeSchema`), as npm 7 and later
   * install them: a required peer is installed when nothing else brings
   * it; an optional dependency or peer is here only when the graph has
   * that package for another reason.
   */
  dependencies: z.record(packageNameSchema, lockedEdgeSchema),
});
export type LockedPackage = z.infer<typeof lockedPackageSchema>;

/**
 * `grasp.lock.json`: the exact graph a source's dependencies resolved to.
 * Every package by exact version and integrity, with each edge resolved.
 * What an approval names, by its hash (`graspLockHash`): any other
 * package, version, byte or edge is another graph. Approving it approves
 * every file of each package's tarball, which its integrity covers, so
 * code may import any entry of a direct dependency (`packageEntrySchema`:
 * `date-fns`, `date-fns/format`) without asking again.
 */
export const graspLockSchema = z
  .strictObject({
    lockfileVersion: z.literal(2),
    registry: z.literal(npmRegistryOrigin),
    /** The dependencies as they were asked for. */
    requested: z.record(packageNameSchema, z.string()),
    /** Each direct dependency's exact version (`lockedEdgeSchema`). */
    direct: z.record(packageNameSchema, lockedEdgeSchema),
    /**
     * The entries a lock approved before every entry of a direct
     * dependency was named its: part of what its hash covers, so a lock
     * approved then (its row in the database) keeps them as they were
     * approved, for as long as it is kept, and nothing reads them. A new
     * lock has none.
     */
    entries: z.array(packageEntrySchema).max(256).optional(),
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
    for (const [name, edge] of edges) {
      const key = lockedKey(name, edge);
      if (!Object.hasOwn(packages, key)) {
        context.addIssue({
          code: "custom",
          path: ["packages"],
          message: `${key} isn't a package of the lock`,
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
 * Whether code may import `specifier` of `lock`: an entry
 * (`packageEntrySchema`) of one of its direct dependencies, which its
 * approval covers, every file of it.
 */
export const isLockEntry = (
  lock: Pick<GraspLock, "direct">,
  specifier: string
): boolean =>
  packageEntrySchema.safeParse(specifier).success &&
  Object.hasOwn(lock.direct, entryPackage(specifier));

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
 * The flat name of the kit module a specifier names, e.g. `react/jsx-runtime`
 * as `react~jsx-runtime.js`: what an App's modules and its packages' files
 * import the kit's React by, which a page's import map resolves.
 */
export const kitModuleName = (specifier: string): string =>
  `${specifier.replaceAll("/", "~")}.js`;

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
  // first is always a `~`, and no entry's file is a chunk's (the
  // builder names those `~<hash>.js`).
  `${entry.replaceAll("~", "@").replaceAll("/", "~")}.js`;

/**
 * The package builder's contract (packages/builder): what its requests
 * and answers are, which every request names, so a core and a builder
 * deployed apart (the gateway's builder, each client's release) never
 * read each other's other shape. A new shape is the next number.
 */
export const packageBuilderContract = 7;

/** The header each answer names the version of the builder that made it in. */
export const builderVersionHeader = "x-builder-version";

export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * What a file of an approved package's build may be, by its extension,
 * and the media type core serves it as, exactly: a module, the code a
 * page or an App's server runs; and, for a page alone, a stylesheet and
 * the WebAssembly, fonts, images and media a package's stylesheets and
 * modules point at. Nothing else, never a document (HTML, XML) or a
 * native Node.js addon: the builder refuses an import of any other kind.
 */
export const packageFileTypes = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  wasm: "application/wasm",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
} as const;
export type PackageFileType = keyof typeof packageFileTypes;

/** A file of a page's build of its packages that is no module: a stylesheet, or a file one points at. */
export type PackageAssetType = Exclude<PackageFileType, "js">;

/** Whether `type` is one of `packageFileTypes`' that no module is. */
export const isPackageAssetType = (type: string): type is PackageAssetType =>
  type !== "js" && Object.hasOwn(packageFileTypes, type);

/**
 * A file of an approved package's build, as the package builder made it.
 * A module (`js`) is named by its address (shared's module-addresses.ts,
 * so modules that import each other in a cycle are named too),
 * `<address>.js` (`packageFileOf`), importing the build's other modules
 * by theirs, as `./<address>.js`, and the kit's React by its flat name
 * (`kitModuleName`), which a page's import map resolves. A stylesheet or
 * a file one points at, a page's alone, is named by the SHA-256 of its
 * bytes, `<sha256>.<type>` (`packageAssetOf`), and what points at it does
 * so relative to itself (`./<sha256>.woff2`, `new URL("<sha256>.wasm",
 * import.meta.url)`), so every file of a build sits in one directory; its
 * address is of both (`packageAssetAddress`), so the same bytes as two
 * types are two files. The same file is the same name for every App.
 */
const packageFileSchema = z.strictObject({
  address: sha256Schema,
  /** The SHA-256 of its bytes, which storage and a page check them by. */
  sha256: sha256Schema,
  size: z.number().int().min(0).max(pagePackageFileBytes),
  /** What it is, by its extension (`packageFileTypes`). */
  type: z.custom<PackageFileType>(
    (value) =>
      typeof value === "string" && Object.hasOwn(packageFileTypes, value)
  ),
  /**
   * The build's other files it loads, by address: a module's, the modules
   * it imports, statically or as it runs, the stylesheets its modules
   * import and the files it points at; a stylesheet's, the files it
   * points at; none of any other.
   */
  imports: z.array(sha256Schema).max(packageBuildFiles),
  /** The kit's modules it imports, by flat name: a module's alone. */
  kit: z.array(z.string().max(256)).max(64),
  /**
   * The classes a stylesheet declares, each once, in the order it first
   * does (anywhere in a selector: `.a:not(.b)` declares both), as a page
   * writes them, escapes undone: what the page's design checks take as
   * classes it has (the compiler's classes.ts), beside Tailwind's. A
   * stylesheet's alone, and none past what the build's take
   * (`packageClassBytes`). Optional: a stylesheet of a build made before
   * the builder named its classes (contract 6) names none, and its page
   * builds as it did until its packages are built again.
   */
  classes: z
    .array(z.string().min(1).max(stylesheetClassChars))
    .max(packageClassBytes / 4)
    .optional(),
});
export type PackageFile = z.infer<typeof packageFileSchema>;

/**
 * What the package builder answers a build with, as the first line of
 * its answer, each file's bytes after it back to back in the order
 * `files` lists them: each entry's file (`file`), the names its module
 * exports (`exports`), whether it stands in for a CommonJS module, whose
 * `"*"` export is then the entry's namespace (`commonJs`), whether it was
 * built whole (`whole`), and why each entry that doesn't build for its
 * target doesn't (`refused`).
 */
export const packageManifestSchema = z.strictObject({
  files: z.array(packageFileSchema).max(packageBuildFiles),
  entries: packageBuildEntriesSchema(
    z.strictObject({
      file: sha256Schema,
      // As many as the manifest's bytes hold (`"x",` is the shortest):
      // an icon set's star import names 10,750.
      exports: z.array(z.string().max(1024)).max(packageManifestBytes / 4),
      commonJs: z.boolean(),
      /**
       * Whether it was built whole, as its own module: every name it
       * exports is in `exports`, whatever the App took of it.
       */
      whole: z.boolean(),
    })
  ),
  refused: packageBuildEntriesSchema(z.array(z.string().max(500)).max(50)),
});
export type PackageManifest = z.infer<typeof packageManifestSchema>;

/**
 * The module name of a package build's file at `address`: what the
 * build's files import each other by (`./<address>.js`), what a page
 * loads it as, and what an App's server isolate holds it under.
 */
export const packageFileOf = (address: string): string => `${address}.js`;

/**
 * The name of a package build's file of SHA-256 `sha256` that is no
 * module, of `type`: what the build's stylesheets and modules point at
 * it by (`./<sha256>.<type>`), and what a page loads it as.
 */
export const packageAssetOf = (
  sha256: string,
  type: PackageAssetType
): string => `${sha256}.${type}`;

/**
 * The address of a package build's file of SHA-256 `sha256` that is no
 * module, of `type`: the SHA-256 of both (canonical JSON), so the same
 * bytes as two types (`.jpg`, `.jpeg`) are two files of a build, each
 * served as its own type. What the build's files load it by (`imports`).
 */
export const packageAssetAddress = async (
  sha256: string,
  type: PackageAssetType
): Promise<string> => await sha256Hex(canonicalJson([sha256, type]));

/**
 * A file of an approved package's build that an App's code loads, as its
 * build names it: the SHA-256 and size of its bytes, and, for one that is
 * no module (a stylesheet, or a file one points at, a page's alone), its
 * type, which says what it is served as (`packageFileTypes`).
 */
export type LoadedPackageFile = Pick<PackageFile, "sha256" | "size"> & {
  type?: PackageAssetType;
};

/**
 * A lock's package types, for the type check of the App code that
 * imports them (packages/builder's `src/types.ts`): the direct
 * dependencies code imports, by name (`packages`, the kit's aside), how
 * the packages link (`direct`, `edges`, as the lock has them, an alias as
 * `<target>@<version>`), the packages typed loosely, every entry of them,
 * because they have no types among the App's approved packages
 * (`loose`), and each declaration file and package.json in their one
 * object, in the order `files` lists them by `<name@version>/<path>` and
 * size.
 */
export const packageTypesSchema = z.strictObject({
  packages: z.array(packageNameSchema).max(dependencyMaxPackages),
  direct: z.record(z.string(), z.string()),
  edges: z.record(z.string(), z.record(z.string(), z.string())),
  loose: z.array(packageNameSchema).max(dependencyMaxPackages),
  /**
   * The packages typed loosely as their types don't fit in one check
   * beside the smaller packages' (`checkTypesBytes`,
   * `checkTypesListBytes`), where any is: none of their files is written,
   * every other's is. Never a refusal.
   */
  tooLarge: z.array(packageNameSchema).max(dependencyMaxPackages).optional(),
  files: z
    .array(
      z.tuple([
        z.string().max(1024),
        z.number().int().min(0).max(checkTypesBytes),
      ])
    )
    .max(65_536),
});

/**
 * What the package builder answers a lock's types with, as the first
 * line of its answer, their object after it: its list (`packageTypesSchema`),
 * and the object's size and SHA-256, which storage checks its bytes by
 * and a check of them is keyed by.
 */
export const packageTypesHeadSchema = z.strictObject({
  size: z.number().int().min(0).max(checkTypesBytes),
  sha256: sha256Schema,
  list: packageTypesSchema,
});
export type PackageTypesHead = z.infer<typeof packageTypesHeadSchema>;

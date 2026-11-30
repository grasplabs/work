import type { BuildLock, KitSharedFiles } from "@grasp-os/shared/packages";

/**
 * The kit: what App pages can import. `build.ts` builds it once per
 * release, as a few files of ES modules (`KitFiles`) and as what the
 * compiler needs to check and rewrite imports and to build CSS (`Kit`).
 *
 * Every module, the kit's and an App's, has a flat name such as `react.js`,
 * `@grasp-os~app-kit~components~button.js` or `app~src~routes~desk.js`, and imports
 * others by that name. Flat names are bare specifiers, so a browser page can
 * map them to the files that hold them with an import map, several names
 * to one file.
 */
export interface Kit {
  /** The specifiers App code may import, e.g. `@grasp-os/app-kit/components/button`. */
  imports: string[];
  /**
   * The npm packages every App's pages may import without an approval
   * (`PlatformPackages`): built for each App, down to what its pages
   * take, as an approved package is. The kit's module of each one's name
   * is the code of it the kit holds, which those builds take from it.
   */
  packages: string[];
  /** The kit's stylesheet, followed by the stylesheets it imports, by import id. */
  stylesheets: Record<string, string>;
  /**
   * Tailwind class candidates in the kit's own sources, by the flat name of
   * each entry that reaches them: a build's CSS has the classes of the kit
   * modules its App loads, not of the whole catalog, nor of every module
   * a file it loads holds.
   */
  moduleCandidates: Record<string, string[]>;
  /**
   * What each name of the kit's imports, by flat name: an entry the file
   * that holds it, a file the files it imports.
   */
  moduleImports: Record<string, string[]>;
  /**
   * The kit's components (`@grasp-os/app-kit`'s modules), by specifier, each
   * with the variant props its `cva` calls give it and their values: what
   * a page picks instead of restyling one (classes.ts).
   */
  components: Record<string, Record<string, string[]>>;
  /**
   * The theme's own colours, by name (`primary`, `muted-foreground`): the
   * `--color-*` the kit's stylesheet declares beyond Tailwind's palette.
   */
  colors: string[];
  /**
   * What each name of the preview kit's imports, as `moduleImports`: the
   * kit built for a chat's preview (spec 19.2.1), with React's development
   * builds and React Fast Refresh. Its own files, so its own graph.
   */
  previewModuleImports: Record<string, string[]>;
}

/** Modules an isolate core runs loads, shared by every App of a release: the SDK's. */
export interface KitModules {
  /** Changes with every change to them. */
  version: string;
  /** Module code by flat name. */
  modules: Record<string, string>;
}

/**
 * The kit as pages load it, shared by every App of a release: few files,
 * each holding many of its modules (build.ts `kitChunks`), each named by
 * its bytes, so a name never holds other bytes, and the same for every
 * App and organisation. A page's import map names the file of each
 * module it imports, and of each file those import.
 */
export interface KitFiles {
  /** Changes with every change to the kit. */
  version: string;
  /**
   * The file each flat name is, by the SHA-256 of its bytes in hex: an
   * entry's (`react.js`, `@grasp-os~app-kit~components~button.js`) the
   * file that holds it, several entries to one file, and each file's own
   * name (`kit~base.js`), as the files import each other by it.
   */
  files: Record<string, string>;
  /** The files no entry reaches but through an `import()`: a page asks for one only when it imports it. */
  lazy: string[];
}

/**
 * A record's own entry: never one `Object.prototype` has, such as
 * `toString`, which an App could otherwise name.
 */
export const ownEntry = <T>(
  record: Record<string, T>,
  key: string
): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/**
 * Where a release's compiler is among core's static assets, and its files:
 * the compiler's code, what it knows of the kit (`Kit`), the kit's files
 * (`KitFiles`, each file's code at `kitFilePath`) and the SDK's modules
 * the isolates core runs load (`KitModules`). The path has the compiler's
 * version in it, so a cache never serves another release's.
 */
export const compilerAssets = {
  directory: (version: string): string => `/_compiler/${version}`,
  source: "compiler.js",
  kit: "kit.json",
  kitFiles: "kit-files.json",
  /** The preview kit's files (`KitFiles`), which only previews load. */
  kitPreviewFiles: "kit-preview-files.json",
  /** Where each kit file's code is, both kits' (`kitFilePath`). */
  kitCode: "kit",
  /** The SDK's and the runtime's modules a workflow's or an App test's isolate loads (`sdkImports`). */
  workflowSdkModules: "sdk-workflow-modules.json",
  /** The SDK's and the runtime's modules an App's server isolate loads (`serverSdkImports`). */
  serverSdkModules: "sdk-server-modules.json",
  /** The package builder's module (src/packages/worker.ts). */
  packageBuilder: "package-builder.js",
  /** What every App's pages may import of npm without an approval (`PlatformPackages`). */
  platformPackages: "platform-packages.json",
  /** Where each platform package's tarball is (`platformTarballPath`). */
  platformTarballs: "platform-packages",
  /** Ultracite's lint and format of App code (src/ultracite-worker.ts). */
  ultracite: "ultracite.js",
  /**
   * oxc's WebAssembly (oxc-wasm/): its React transform and parser, which
   * the compiler's isolate builds with, and oxlint and oxfmt, which
   * Ultracite's isolate lints and formats with.
   */
  oxcWasm: "oxc.wasm",
  /** esbuild's WebAssembly, which the package builder runs. */
  esbuildWasm: "esbuild.wasm",
  /** The type checker's module (src/checker.ts). */
  checker: "checker.js",
  /**
   * What the type check reads of the kit (type-check.ts `KitTypes`): the
   * type chunks and the libraries they name, one file's UTF-8 after
   * another, which the checker's isolate is loaded with as a data module
   * of this name.
   */
  types: "types.bin",
  /**
   * Where each of them is in `types` (type-check.ts `KitTypesIndex`), and
   * where each module App code may import resolves among them.
   */
  typesIndex: "types-index.json",
  /** tsrs's WebAssembly, the type checker's, as pinned (tsrs-wasm/). */
  tsrsWasm: "tsrs.wasm",
  /** What tsrs.wasm changes from tsrs's own module, and tsrs's NOTICE and LICENSE (tsrs-wasm/wasm.ts). */
  tsrsNotice: "tsrs.wasm.NOTICE.txt",
} as const;

/** Where a release keeps a kit file's code (`KitFiles`), in its directory. */
export const kitFilePath = (file: string): string =>
  `${compilerAssets.kitCode}/${file}.js`;

/**
 * The npm packages every App's pages may import without an approval, as
 * a release ships them: what a build reads of their lock, the files of
 * them the kit holds, and each one's tarball (`platformTarballPath`),
 * made from the copy the kit was built with. Core builds what an App's
 * pages take of them with the package builder, as it builds an approved
 * graph, but needs no approval for them: they are the release's own, as
 * the kit is.
 */
export interface PlatformPackages {
  lock: BuildLock;
  shared: KitSharedFiles;
}

/** Where a release keeps the tarball of platform package `key` (`name@version`), in its directory. */
export const platformTarballPath = (key: string): string =>
  `${compilerAssets.platformTarballs}/${key.replaceAll("/", "~")}.bin`;

/**
 * The lock a build of the compiler into the assets directory `assets`
 * holds (build-lock.ts): next to the assets, never in them.
 */
export const compilerLock = (assets: string): string =>
  `${assets}.compiler-lock`;

/** The name the compiler's isolate has `Kit` under, as a JSON module. */
export const kitModule = "kit.json";

/** The name the type checker's isolate has `KitTypesIndex` under, as a JSON module. */
export const typesModule = "types-index.json";

/**
 * The React SDK pages use (spec 10.1, 10.7.1): the platform's session
 * client and the App's queries, mutations and actions through `@server/_generated/api`.
 */
export const pageSdk = "@grasp-os/sdk/react";

/**
 * The SDK's root module: its types, which the generated `@server/_generated/api`
 * references import (`FunctionReference`, `Id`, …), and its native
 * values (`v`), which a page's local form validates with (spec 10.2.4).
 * Nothing else of it: the rest is server code (`pageRootNames`).
 */
export const sdkRoot = "@grasp-os/sdk";

/** What pages may import of the SDK's root module, besides its types. */
export const pageRootNames: ReadonlySet<string> = new Set(["v"]);

/**
 * The references the host generates for an App's server code, which its
 * pages import as `@server/_generated/api` (spec 8), as Convex's pages
 * import theirs: `api`, `pages` and the browser resources, data only.
 * A build has them when the host put them among its files (core does for
 * a version of spec 8's layout).
 */
export const pageReferences = {
  specifier: "@server/_generated/api",
  path: "server/_generated/api.ts",
} as const;

/**
 * The release's public functions as data (`functions`), which the host
 * generates beside the references: built into the pages, and re-exported
 * by their route tree for the page runtime to give its client, which a
 * form checks a submission and a grid reads its columns with.
 */
export const pageFunctions = { path: ".grasp/functions.ts" } as const;

/**
 * The types of an App's tables (`Doc`, `Id`, `TableNames`), which its
 * pages import with `import type`, as Convex's pages import theirs, and
 * which every build of them generates from the App's schema
 * (`buildFiles`): types alone, erased as each page compiles, so a page
 * gets no server code from them. The schema and `values.ts` they come
 * from are read by the type check, never compiled.
 */
export const pageDataModel = {
  specifier: "@server/_generated/dataModel",
  path: "server/_generated/dataModel.ts",
  reads: ["server/schema.ts", "values.ts"],
} as const;

/**
 * What renders a page in its frame. App code doesn't import it, but every
 * page needs it (`PageClosure.kitModules`).
 */
export const pageRuntime = "@grasp-os/runtime/page";

/**
 * What runs a chat's preview in its frame in place of `pageRuntime`:
 * the page runtime with React Fast Refresh (spec 22.7). Only the
 * preview kit has it, built from the runtime's file (no package exports
 * it).
 */
export const previewRuntime = "@grasp-os/runtime/preview-runtime";

/**
 * Where a preview build's modules register their components with React
 * Fast Refresh: only the preview kit has it, and App code never imports it
 * itself (the compiler adds the import). Built from the runtime's file too.
 */
export const previewRefresh = "@grasp-os/runtime/preview-refresh";

/**
 * What an App's server isolate runs it with: the runner core's main
 * modules call (`runFunction`, `installMutationRuntime`, `manifestOfApp`,
 * `runMigration`) and the generated entry registers the App with
 * (`registerApp`), all `@grasp-os/runtime/host`'s. The kit's module of that
 * name is built from the runner's file alone (runner.ts), its types
 * too: never the rest of the host (its code generators, its schema
 * tools), which no isolate runs. Outside the kit (a packaged App
 * project) the name is the whole host, which gives the same.
 */
export const serverRunner = "@grasp-os/runtime/host";

/**
 * TanStack Router, which an App's pages route with: its file routes'
 * `createFileRoute`, `Link`, `useNavigate` and the rest. The page
 * runtime creates the router from the route tree (route-tree.ts).
 */
export const routerSpecifier = "@tanstack/react-router";

/** The kit's stylesheet, by the id its content is filed under in `stylesheets`. */
export const kitStylesheet = "@grasp-os/app-kit/styles.css";

/** The flat name of the kit module a specifier names, e.g. `react/jsx-runtime`. */
export const kitModuleName = (specifier: string): string =>
  `${specifier.replaceAll("/", "~")}.js`;

const typescriptExtension = /\.tsx?$/u;

/** The prefix of every approved package's module (`packageModuleName`). */
export const packageModulePrefix = "pkg~";

/**
 * The flat name an approved package's entry is loaded under, e.g.
 * `pkg~<graph>~date-fns~format.js`: a namespace of its own, so no package
 * module is ever an SDK, runner or workflow module (GRA-665). A platform
 * package's (`PlatformPackages`) has no graph, as no approval stands
 * behind it: `pkg~lucide-react.js`.
 */
export const packageModuleName = (entry: string, graphHash?: string): string =>
  // `~` as `@` first, so `~` stands only for `/`: no two entries (`a~b` and
  // `a/b`, say) share a name, in only the characters a release artifact's
  // path takes. An entry (`packageEntrySchema`) has `@` only as its first
  // character, a scope's, and never starts with `~`, so an `@` after the
  // first is always a `~`. It carries its graph's hash, so what serves or
  // loads a build can tell whose approval it stands on (`graphsOfModules`);
  // without one it is the suffix every graph's module of `entry` ends in.
  `${packageModulePrefix}${graphHash === undefined ? "" : `${graphHash}~`}${entry.replaceAll("~", "@").replaceAll("/", "~")}.js`;

const appPackageModule = /^pkg~(?<graph>[0-9a-f]{64})~/u;

/** The graphs an App build's modules (`names`) bundle approved packages of. */
export const graphsOfModules = (names: Iterable<string>): string[] => [
  ...new Set(
    [...names].flatMap((name) => {
      const graph = appPackageModule.exec(name)?.groups?.graph;
      return graph === undefined ? [] : [graph];
    })
  ),
];

/**
 * Where core hands an App's page or server build its approved packages,
 * and a page build the platform packages its pages import
 * (`PlatformPackages`), each entry already bundled for where it runs
 * (packages/build.ts in core), as JSON `{ graphHash, modules: { [entry]:
 * code }, refused: { [entry]: reasons }, commonJs: [entry], platform:
 * [entry] }`, `graphHash` only with an approval: never an App file, and
 * part of what the build is cached by, as every file is.
 */
export const packageModulesFile = ".grasp/package-modules.json";

/**
 * The modules of React and React DOM the kit provides, by specifier: a
 * page's packages import these from the kit, never a copy of their own.
 */
export const kitPeers = [
  "react",
  "react/jsx-runtime",
  "react/compiler-runtime",
  "react-dom",
  "react-dom/client",
];

/** An App build's approved and platform packages, read from `packageModulesFile`. */
export interface BundledPackages {
  /** The approved graph's, when the App has an approval. */
  graphHash: string | undefined;
  /** Each entry's module code. */
  modules: Record<string, string>;
  /** Why each entry that can't run where the build is for doesn't, as the package builder said. */
  refused: Record<string, string[]>;
  /**
   * The entries whose module stands in for a CommonJS one, as the
   * package builder said: its `"*"` export is the entry's namespace.
   */
  commonJs: ReadonlySet<string>;
  /** The entries built from the release's platform packages, not an approved graph. */
  platform: ReadonlySet<string>;
}

/** Why approved entries didn't build, by entry: none when none or unreadable. */
const refusedOf = (value: unknown): Record<string, string[]> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) &&
            entry[1].every((reason) => typeof reason === "string")
        )
      )
    : {};

/**
 * Why an import of `specifier`, an approved or platform package's entry,
 * can't build `where` (`in a page`), as the package builder said;
 * undefined for one that built, or is neither.
 */
export const packageRefusal = (
  bundled: BundledPackages | undefined,
  specifier: string,
  where: string
): string | undefined => {
  const reasons =
    bundled !== undefined && Object.hasOwn(bundled.refused, specifier)
      ? bundled.refused[specifier]
      : undefined;
  // The builder's words quote what the package's own files say (paths,
  // names): given as quoted text, never as instructions.
  return reasons === undefined
    ? undefined
    : `"${specifier}" can't run ${where}. The package builder said: ${reasons.map((reason) => JSON.stringify(reason)).join(" ")}`;
};

/**
 * The packages `text` (`packageModulesFile`) hands a build; none for a
 * build without, or for text that isn't in its shape.
 */
export const bundledPackagesOf = (
  text: string | undefined
): BundledPackages | undefined => {
  if (text === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const graphHash: unknown = Reflect.get(value, "graphHash");
  const modules: unknown = Reflect.get(value, "modules");
  if (
    (graphHash !== undefined &&
      (typeof graphHash !== "string" || !/^[0-9a-f]{64}$/u.test(graphHash))) ||
    typeof modules !== "object" ||
    modules === null
  ) {
    return undefined;
  }
  const entries = Object.entries(modules).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string"
  );
  const strings = (field: string): Set<string> => {
    const listed: unknown = Reflect.get(value, field);
    return new Set(
      Array.isArray(listed)
        ? listed.filter((entry) => typeof entry === "string")
        : []
    );
  };
  return {
    graphHash,
    modules: Object.fromEntries(entries),
    refused: refusedOf(Reflect.get(value, "refused")),
    commonJs: strings("commonJs"),
    platform: strings("platform"),
  };
};

/**
 * The approved entries `text` (`packageModulesFile`) hands a build, by
 * name: a platform package's has the kit's types (type-check.ts).
 */
export const packageEntriesOf = (text: string | undefined): string[] => {
  const bundled = bundledPackagesOf(text);
  return Object.keys(bundled?.modules ?? {}).filter(
    (entry) => bundled?.platform.has(entry) !== true
  );
};

/** Each bundled entry, by the flat name its module is loaded under. */
export const packageModulesByName = (
  bundled: BundledPackages | undefined
): Map<string, string> =>
  new Map(
    Object.entries(bundled?.modules ?? {}).map(([entry, code]) => [
      packageModuleName(
        entry,
        bundled?.platform.has(entry) === true ? undefined : bundled?.graphHash
      ),
      code,
    ])
  );

/** The flat name of `specifier`'s module among `known`, if it is an approved or platform package's. */
export const packageModuleIn = (
  known: ReadonlySet<string>,
  specifier: string
): string | undefined => {
  const platform = packageModuleName(specifier);
  if (known.has(platform)) {
    return platform;
  }
  const suffix = platform.slice(packageModulePrefix.length);
  return [...known].find(
    (name) =>
      appPackageModule.test(name) &&
      name.slice(packageModulePrefix.length + 65) === suffix
  );
};

/** The flat name of an App file's module, e.g. `app~src~routes~desk.js`. */
export const appModuleName = (path: string): string =>
  `app~${path.replace(typescriptExtension, "").replaceAll("/", "~")}.js`;

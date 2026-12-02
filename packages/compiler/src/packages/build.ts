/**
 * Builds an approved lock into one ES module per entry, the code entries
 * share split into chunks they import, in the package builder's isolate
 * (worker.ts): no network, no bindings, nothing of the packages run. Each
 * package version was stored once from a tarball core checked against the
 * lock's integrity (stored.ts); a build reads each package's index, then
 * only the files it loads, each checked against what was stored. What a
 * package could try here, and what stops it:
 *
 * - Reaching a package nobody approved: every bare import is resolved
 *   through the importing package's own edges in the lock, to that exact
 *   version, never a package it merely shares a graph with. Node's
 *   built-ins (`fs`, `node:crypto`) are no package of the lock, so they
 *   are refused like any other. A package's `browser` map replaces a
 *   module only with a file of its own, an empty module or one of its
 *   own dependencies; a package importing its own name stays inside
 *   itself; and an optional dependency the lock leaves out becomes a
 *   module that fails as not installed, reaching nothing.
 * - Leaving its own files: a path is resolved inside its package or not
 *   at all (`..` out of it, an absolute path, another `node_modules`).
 *   The tarball's links, devices and other non-files are never read.
 * - Loading code at run time from elsewhere: a URL import (`https:`,
 *   `data:`, `//`) is refused; every module is bundled, so nothing is
 *   fetched when it runs.
 * - An archive bomb, or more files than a build can list: stopped as the
 *   package is stored (stored.ts), never at a build.
 * - Holding the builder's CPU or stack with its own metadata: a
 *   `sideEffects` pattern is matched as an automaton, in time linear in
 *   the path for each pattern, never by a backtracking regular
 *   expression (`globMatches`); following an entry's re-exports reads
 *   each module once, stops at a cycle, and refuses a chain deeper than
 *   `maxReexportDepth`, as that entry's refusal.
 * - Code left out that runs: a module counts as free of side effects
 *   only where the package.json nearest it says so (`sideEffectsByFolder`);
 *   one that can't be read, has no such field, or holds a pattern that
 *   can't be placed in its folder says its files have them. A name is
 *   re-exported straight from where it is defined only when every module
 *   it passes through on the way is free of them, exactly what the
 *   bundler would leave out anyway. What a package says of itself can
 *   make its own code wrong, as it would in any bundler, never reach
 *   past it.
 *
 * What the code does once it runs is bounded where it runs: a page's
 * sandbox, or an App's server isolate.
 */
import {
  entryLoads,
  entryPackage,
  megabytes,
  packageChunkPrefix,
  packageLimits,
  tooLargeSentence,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageBuildState,
  PackageBuildStep,
  PackageImports,
  StoredPackage,
} from "@grasp-os/shared/packages";
import { parse as parseModule } from "es-module-lexer/js";
import type {
  ImportKind,
  Message,
  OnResolveResult,
  Plugin,
} from "esbuild-wasm";
import {
  exports as exportsOf,
  imports as importsOf,
  legacy,
} from "resolve.exports";

import { kitPeers, packageFileName } from "../kit.ts";
import { startedEsbuild } from "./esbuild.ts";
import {
  CorruptError,
  RefusedError,
  codeExtensions,
  storedFile,
  storedIndex,
  storedIndexBytes,
  withinPackage,
} from "./stored.ts";
import type { StoredIndex, StoredRead } from "./stored.ts";

/**
 * Where a build runs: a page, in the browser, beside the kit's React; or
 * an isolate (an App's server code), a Worker's.
 */
export type PackageTarget = "browser" | "worker";

/**
 * The conditions a package's `exports` are read with, by target. A
 * Worker's are Wrangler's own (`workerd`, `worker`, `browser`: its
 * `WRANGLER_BUILD_CONDITIONS` default), as Cloudflare bundles a Worker: a
 * Worker has the web's APIs, not Node's.
 */
const conditionsOf: Record<PackageTarget, string[]> = {
  browser: ["browser", "import", "module"],
  worker: ["workerd", "worker", "browser", "import", "module"],
};

/** React's own packages: in a page, only ever the kit's. */
const reactPackages = new Set(["react", "react-dom"]);

/** The extensions and index files Node tries for a path without one. */
const candidates = (path: string): string[] => [
  path,
  ...codeExtensions.map((extension) => `${path}${extension}`),
  ...["index.js", "index.mjs", "index.cjs", "index.json"].map((index) =>
    path === "" ? index : `${path}/${index}`
  ),
];

/**
 * Node.js's own modules (`builtinModules` of `node:module`, Node 24), by
 * their bare names: what a package imports of Node rather than of npm.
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
const nodeModuleOf = (specifier: string): string | undefined => {
  const prefixed = specifier.startsWith("node:");
  const [name = ""] = (prefixed ? specifier.slice(5) : specifier).split("/");
  return prefixed || nodeModules.has(name) ? name : undefined;
};

/** What to try instead of a package made for Node.js. */
const forNode =
  "The package is made for Node.js: look for a browser build of it, or another package that does the same.";

/** Why `who` can't be built: it imports `module` of Node.js. */
const needsNode = (who: string, module: string): string =>
  `${who} needs Node.js's ${module} module, which a page and an App's server don't have. ${forNode}`;

/** A URL rather than a path: anything with a scheme, or protocol-relative. */
const remote = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;

/**
 * Every path, as esbuild's filters take it: a Go regular expression,
 * which has no `u` flag.
 */
// oxlint-disable-next-line require-unicode-regexp
const anything = /.*/;

/**
 * What a package's `browser` field puts in place of a module its own
 * code imports, by a path in the package (`./lib/node.js`, normalised) or
 * a package name (`fs`): a path in the package (`./lib/web.js`), another
 * package, or `false`, an empty module. The field's specification
 * (github.com/defunctzombie/package-browser-field-spec), as esbuild reads
 * it for its `browser` platform (esbuild.github.io/api/#platform), which
 * Wrangler bundles a Worker for too.
 */
type BrowserMap = ReadonlyMap<string, string | false>;

/** One file of a package's code in its stored index: path, size, and where it is stored. */
type StoredFile = StoredIndex["files"][number];

/**
 * One package as a build sees it, from its stored index: its code, by
 * path within it (each file's size and where it is stored); the paths of
 * its other files, which a build never reads; its package.json, its
 * `browser` map, and which of its files its `sideEffects` says have none.
 */
interface Unpacked {
  files: Map<string, StoredFile>;
  others: Set<string>;
  manifest: Record<string, unknown>;
  browser: BrowserMap;
  sideEffectFree: (file: string) => boolean;
}

/**
 * The packages a build reads, each from its index, read when the build
 * first reaches its package (`reach`): `get` throws `IndexWantedError` for a
 * package of the lock whose index isn't read yet. `past` says whether the
 * indexes reached together went past what a build holds.
 */
interface Packages {
  get: (key: string) => Unpacked | undefined;
  reach: (key: string) => Promise<void>;
  past: () => boolean;
}

/** What resolving stops on when it reaches a package whose index isn't read yet: read it, then resolve again. */
class IndexWantedError extends Error {
  override name = "IndexWantedError";
  readonly key: string;

  constructor(key: string) {
    super(`${key}'s index isn't read yet.`);
    this.key = key;
  }
}

/**
 * `run`, a resolution of the lock's packages, run again after reading each
 * package index it wants (`IndexWantedError`): resolution has no effect but
 * its answer, so running it again is the same resolution.
 */
const resolvingIn =
  (packages: Packages) =>
  async <Answer>(run: () => Answer): Promise<Answer> => {
    for (;;) {
      try {
        return run();
      } catch (error) {
        if (!(error instanceof IndexWantedError)) {
          throw error;
        }
        // oxlint-disable-next-line no-await-in-loop -- one index after another, as resolution asks for them
        await packages.reach(error.key);
      }
    }
  };

/**
 * Whether a `browser` key or value is a path (`./x`, `../x`, `/x`, `.`,
 * `..`), as esbuild tells them apart; anything else names a package.
 */
const isPath = (text: string): boolean =>
  text === "." || text === ".." || /^\.{0,2}\//u.test(text);

/** A package.json's `browser` field in its object form, each path key normalised. */
const browserMapOf = (manifest: Record<string, unknown>): BrowserMap => {
  const map = new Map<string, string | false>();
  const field = manifest.browser;
  if (typeof field !== "object" || field === null || Array.isArray(field)) {
    return map;
  }
  const entries: [string, unknown][] = Object.entries(field);
  for (const [key, value] of entries) {
    const path = isPath(key) ? withinPackage(key) : key;
    if ((value === false || typeof value === "string") && path !== undefined) {
      map.set(isPath(key) ? `./${path}` : key, value);
    }
  }
  return map;
};

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

/**
 * One step of a `sideEffects` pattern, as esbuild reads the pattern
 * (`globstarToEscapedRegexp` in its resolver): a character as it is; `?`
 * any one character; `*` any within one segment; a segment of `**` any
 * whole segments, or the rest of the path.
 */
type GlobStep =
  | { kind: "char"; char: string }
  | { kind: "any" }
  | { kind: "segment" }
  | { kind: "segments" };

/** `glob`'s steps, as esbuild turns the pattern into a regular expression. */
const globSteps = (pattern: string): GlobStep[] => {
  // oxlint-disable-next-line typescript/no-misused-spread -- whole code points, as Go's regexp reads a pattern
  const glob = [...pattern];
  const steps: GlobStep[] = [];
  for (let at = 0; at < glob.length; at += 1) {
    const char = glob[at] ?? "";
    if (char === "?") {
      steps.push({ kind: "any" });
    } else if (char === "*") {
      const from = at;
      while (glob[at + 1] === "*") {
        at += 1;
      }
      const before = glob[from - 1];
      const after = glob[at + 1];
      if (
        at > from &&
        (before === undefined || before === "/") &&
        (after === undefined || after === "/")
      ) {
        steps.push({ kind: "segments" });
        // Past the segment's slash too.
        at += 1;
      } else {
        steps.push({ kind: "segment" });
      }
    } else {
      steps.push({ kind: "char", char });
    }
  }
  return steps;
};

/**
 * Whether `path` matches the pattern of `steps` whole: the language of
 * esbuild's regular expression for it, matched as its Go regexp (RE2)
 * does, in time linear in the path. JavaScript's regular expressions
 * backtrack, and a pattern of many stars took them close to a minute on
 * one name of 60 characters,
 * so this runs the pattern as an automaton over the set of steps it may
 * be at, one character at a time: at most twice as many as it has steps.
 * State `2i` is at step `i`; `2i + 1` is within a segment a `**` step
 * matches, which ends at a slash or at the end of the path.
 */
const globMatches = (steps: readonly GlobStep[], file: string): boolean => {
  const end = steps.length * 2;
  // oxlint-disable-next-line typescript/no-misused-spread -- whole code points, as Go's regexp reads a path
  const path = [...file];
  /** `states` with every state each reaches matching nothing, `atEnd` of the path. */
  const closed = (states: Iterable<number>, atEnd: boolean): Set<number> => {
    const reached = new Set<number>();
    const pending = [...states];
    for (
      let state = pending.pop();
      state !== undefined;
      state = pending.pop()
    ) {
      if (!reached.has(state)) {
        reached.add(state);
        const step = steps[Math.floor(state / 2)];
        const inSegment = state % 2 === 1;
        if (
          (!inSegment &&
            (step?.kind === "segment" || step?.kind === "segments")) ||
          (inSegment && atEnd)
        ) {
          pending.push(Math.floor(state / 2) * 2 + 2);
        }
      }
    }
    return reached;
  };
  let states = closed([0], path.length === 0);
  for (let at = 0; at < path.length && states.size > 0; at += 1) {
    const char = path[at] ?? "";
    const next: number[] = [];
    for (const state of states) {
      const step = steps[Math.floor(state / 2)];
      const here = Math.floor(state / 2) * 2;
      if (state % 2 === 1 || step?.kind === "segments") {
        next.push(char === "/" ? here : here + 1);
      } else if (step?.kind === "segment") {
        if (char !== "/") {
          next.push(here);
        }
      } else if (
        // Go's `.`, which `?` is, matches anything but a line break.
        (step?.kind === "any" && char !== "\n") ||
        (step?.kind === "char" && step.char === char)
      ) {
        next.push(here + 2);
      }
    }
    states = closed(next, at === path.length - 1);
  }
  return states.has(end);
};

/**
 * Which files under a package.json (by their paths below its folder) its
 * `sideEffects` says have no side effects, as esbuild reads the field
 * when it resolves files itself: `false`, all of them; a list, those no
 * pattern matches, a pattern without a slash matching the name in any
 * folder, one with a leading slash from the folder, as esbuild joins it
 * to the folder's path. Anything else, or a pattern this can't place in
 * the folder, says every file has them. A plugin that resolves must say
 * so for each module (`OnResolveResult.sideEffects`): otherwise every
 * module counts as having them, and a build keeps every module it
 * reaches, used or not.
 */
const sideEffectFreeOf = (
  manifest: Record<string, unknown>
): ((path: string) => boolean) => {
  const field = manifest.sideEffects;
  if (field === false) {
    return () => true;
  }
  if (!Array.isArray(field)) {
    return () => false;
  }
  const patterns: GlobStep[][] = [];
  for (const pattern of field) {
    // What isn't a string, esbuild passes over.
    if (typeof pattern === "string") {
      const joined = (pattern.includes("/") ? pattern : `**/${pattern}`)
        .replaceAll("\\", "/")
        .replace(/^\/+/u, "");
      const path = withinPackage(joined);
      if (path === undefined) {
        return () => false;
      }
      patterns.push(globSteps(path));
    }
  }
  return (path) => !patterns.some((steps) => globMatches(steps, path));
};

/**
 * Which files of a package have no side effects, by the `sideEffects` of
 * the package.json nearest each file, as esbuild reads it (the enclosing
 * package.json of the file's folder), and webpack: a folder's own
 * package.json (`dist/esm/package.json` saying only `"type": "module"`)
 * stands for its files whatever the package's says, and one without the
 * field, or that can't be read, says they have them. Each nested one's
 * field was read as the package was stored (stored.ts).
 */
const sideEffectsByFolder = (
  index: StoredIndex
): ((file: string) => boolean) => {
  const folders = new Map<string, (path: string) => boolean>([
    ["", sideEffectFreeOf(index.manifest)],
  ]);
  for (const [folder, sideEffects] of index.nested) {
    folders.set(folder, sideEffectFreeOf({ sideEffects }));
  }
  return (file) => {
    for (
      let slash = file.lastIndexOf("/");
      slash > 0;
      slash = file.lastIndexOf("/", slash - 1)
    ) {
      const folder = file.slice(0, slash);
      const free = folders.get(folder);
      if (free !== undefined) {
        return free(file.slice(slash + 1));
      }
    }
    return folders.get("")?.(file) === true;
  };
};

/** A package as a build sees it, from its stored `index`. */
const unpackedOf = (index: StoredIndex): Unpacked => ({
  files: new Map(index.files.map((file) => [file[0], file])),
  others: new Set(index.others),
  manifest: index.manifest,
  browser: browserMapOf(index.manifest),
  sideEffectFree: sideEffectsByFolder(index),
});

/** The first file of `path`'s candidates a package has. */
const fileOf = (pkg: Unpacked, path: string): string | undefined =>
  candidates(path).find((candidate) => pkg.files.has(candidate));

/**
 * Where `subpath` (`.` or `./x`) of a package leads, as a path within it,
 * as Node reads its package.json: `exports` if it has them, else, for the
 * package itself, its `browser` field when that names a file (it stands
 * in for `main`, as esbuild reads it), `module` or `main`, else the path.
 * Undefined when nothing matches.
 */
const exported = (
  pkg: Unpacked,
  subpath: string,
  conditions: readonly string[]
): string | undefined => {
  let target: string | undefined;
  const { browser, exports } = pkg.manifest;
  if (exports === undefined) {
    if (subpath !== ".") {
      target = subpath;
    } else if (typeof browser === "string") {
      target = browser;
    } else {
      target =
        legacy(pkg.manifest, { browser: false, fields: ["module", "main"] }) ??
        ".";
    }
  } else {
    try {
      target = exportsOf(pkg.manifest, subpath, {
        conditions,
        unsafe: true,
      })?.[0];
    } catch {
      target = undefined;
    }
  }
  return target === undefined ? undefined : withinPackage(target);
};

/**
 * Whether `manifest` names `name` an optional dependency or an optional
 * peer: what the lock links only where the graph has that package for
 * another reason, and which npm's docs otherwise leave the package to do
 * without ("it is still your program's responsibility to handle the lack
 * of the dependency").
 */
const isOptional = (manifest: Record<string, unknown>, name: string) => {
  const { optionalDependencies, peerDependenciesMeta } = manifest;
  const named = (field: unknown): unknown =>
    typeof field === "object" && field !== null && Object.hasOwn(field, name)
      ? Reflect.get(field, name)
      : undefined;
  const peer = named(peerDependenciesMeta);
  return (
    named(optionalDependencies) !== undefined ||
    (typeof peer === "object" &&
      peer !== null &&
      Reflect.get(peer, "optional") === true)
  );
};

/** Where a module is: its package's `name@version` and its file. */
interface Located {
  key: string;
  file: string;
}

/**
 * A module as a facade names it (`\0<name>@<version>/<file>`): its
 * package's key, its scope included, and its file.
 */
const standInPattern =
  /^\0(?<key>(?:@[^/@]+\/)?[^/@]+@[^/]+)\/(?<file>[\s\S]+)$/u;

/** How a facade names module `at` (`standInPattern`). */
const standInSpecifier = (at: Located): string => `\0${at.key}/${at.file}`;

/** Module `at`, and whether its package says it has no side effects. */
const located = (
  { key, file }: Located,
  sideEffectFree: boolean
): OnResolveResult => ({
  path: `${key}/${file}`,
  namespace: "pkg",
  pluginData: { key, file } satisfies Located,
  ...(sideEffectFree ? { sideEffects: false } : {}),
});

const refused = (text: string): OnResolveResult => ({ errors: [{ text }] });

const isLocated = (value: unknown): value is Located =>
  typeof value === "object" &&
  value !== null &&
  "key" in value &&
  "file" in value &&
  typeof value.key === "string" &&
  typeof value.file === "string";

/**
 * What the plugin stops a build with once it has loaded more modules or
 * bytes than one build may (`packageLimits`): each entry of the group is
 * then built on its own only to say why, one past them on its own refused
 * for what the App takes of it (`tooLarge`), and a group past them only
 * together refused as one (`tooLargeTogether`).
 */
const pastLimits = "The build loads more than a build holds.";

/** How the lock's plugin resolves an import of `path` from `from`. */
type Resolve = (
  path: string,
  from: Located | undefined,
  kind: ImportKind
) => OnResolveResult;

/** `Resolve`, reading each package index it reaches first. */
type ResolveReading = (
  ...args: Parameters<Resolve>
) => Promise<OnResolveResult>;

/**
 * The plugin that resolves and loads every module of a build from the
 * lock's packages alone (see the top of this file), how it resolves, the
 * specifier the module standing in for an entry imports a module it
 * located by, and the modules standing in for the entries of the next
 * build, by entry (`facades`), each loaded in place of its entry.
 */
const lockPlugin = (
  lock: GraspLock,
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>,
  target: PackageTarget
): {
  plugin: Plugin;
  resolve: Resolve;
  specifierOf: (at: Located) => string;
  facades: Map<string, string>;
  loaded: () => ReadonlySet<string>;
  resolving: <Answer>(run: () => Answer) => Promise<Answer>;
} => {
  const conditions = conditionsOf[target];
  const resolving = resolvingIn(packages);
  // The modules the last build loaded, by `name@version/file`.
  let loadedBy = new Set<string>();
  const locatedIn = (at: Located): OnResolveResult =>
    located(at, packages.get(at.key)?.sideEffectFree(at.file) === true);
  // What the module standing in for an entry imports by the module itself,
  // past the entry's re-exports: a name no package's import can have,
  // which says the module whatever isolate builds the facade, as a
  // group's build may run in a builder of its own (`standInOf`).
  const facades = new Map<string, string>();
  const specifierOf = standInSpecifier;
  /** The module of the lock `specifier` (`specifierOf`) names, if it names one. */
  const standInOf = (specifier: string): Located | undefined => {
    const named = standInPattern.exec(specifier)?.groups;
    return named?.key !== undefined &&
      named.file !== undefined &&
      Object.hasOwn(lock.packages, named.key)
      ? { key: named.key, file: named.file }
      : undefined;
  };
  /** Package `name` as `from` depends on it, or as the lock's direct one. */
  const dependency = (name: string, from?: Located): string | undefined => {
    const edges =
      from === undefined ? lock.direct : lock.packages[from.key]?.dependencies;
    const version =
      edges === undefined || !Object.hasOwn(edges, name)
        ? undefined
        : edges[name];
    return version === undefined ? undefined : `${name}@${version}`;
  };
  /**
   * The package `name` is to `from`: the one it depends on in the lock,
   * or itself. A package importing itself by name is resolved through
   * its own `exports`, before any dependency of that name, as Node does
   * ("Self-referencing a package using its name"); without them Node
   * finds it where it is installed, unless a dependency of that name is
   * nested in it.
   */
  const packageOf = (name: string, from?: Located): string | undefined => {
    const edge = dependency(name, from);
    if (from === undefined || lock.packages[from.key]?.name !== name) {
      return edge;
    }
    return packages.get(from.key)?.manifest.exports === undefined
      ? (edge ?? from.key)
      : from.key;
  };
  /**
   * What `from` gets for a package `name` it doesn't depend on in the
   * lock: one of its optional dependencies, where its code can do without
   * it, fails as it would where it isn't installed; a static import never
   * can, and is refused naming the package the App would need to ask for.
   * Anything else is refused.
   */
  const unlocked = (
    name: string,
    from: Located | undefined,
    kind: ImportKind
  ): OnResolveResult => {
    const who = from?.key ?? "The code";
    const own = from === undefined ? undefined : packages.get(from.key);
    if (own === undefined || !isOptional(own.manifest, name)) {
      const node = nodeModuleOf(name);
      return refused(
        node === undefined
          ? `${who} imports ${name}, which it doesn't depend on in the lock.`
          : needsNode(who, node)
      );
    }
    return kind === "import-statement"
      ? refused(
          `${who} needs ${name}, which the App's approved packages don't give it. Ask for ${name} as one of the App's packages.`
        )
      : { path: name, namespace: "missing" };
  };
  /**
   * `path` within package `key`, or what its `browser` map puts in its
   * place, unless `mapped` already; `missing` when it has no such file.
   */
  const inPackage = (
    key: string,
    path: string | undefined,
    specifier: string,
    kind: ImportKind,
    mapped: boolean,
    missing: string
  ): OnResolveResult => {
    const pkg = packages.get(key);
    if (pkg === undefined) {
      return refused(`${key} isn't in the lock.`);
    }
    // The map is read for each file resolution would try, in its order,
    // up to the first that is there: an entry for a later extension never
    // replaces a file found before it (`./foo` with `foo.js` and
    // `foo.json`, and only `./foo.json` mapped, is `foo.js`). esbuild
    // reads every extension's entry before looking for files; this
    // follows the file resolution picks, as webpack's resolver does.
    if (!mapped && path !== undefined) {
      for (const candidate of candidates(path)) {
        const value = pkg.browser.get(`./${candidate}`);
        if (value !== undefined) {
          // oxlint-disable-next-line no-use-before-define -- each resolves through the other
          return replaced(value, { key, file: candidate }, specifier, kind);
        }
        if (pkg.files.has(candidate) || pkg.others.has(candidate)) {
          break;
        }
      }
    }
    const file = path === undefined ? undefined : fileOf(pkg, path);
    if (file !== undefined) {
      return locatedIn({ key, file });
    }
    // A file a build never reads: unpacking read past it.
    if (path === undefined || !pkg.others.has(path)) {
      return refused(missing);
    }
    return refused(
      path.endsWith(".node")
        ? `${key} loads ${path}, a native add-on, which only Node.js runs. ${forNode}`
        : `${key} imports ${path}, which isn't JavaScript or JSON: a build loads nothing else of a package.`
    );
  };
  /**
   * What the `browser` map of `at`'s package puts in place of `specifier`:
   * an empty module, a file of its own, or a package it depends on.
   */
  const replaced = (
    value: string | false,
    at: Located,
    specifier: string,
    kind: ImportKind
  ): OnResolveResult => {
    if (value === false) {
      return { path: specifier, namespace: "empty" };
    }
    return isPath(value)
      ? inPackage(
          at.key,
          withinPackage(value),
          specifier,
          kind,
          true,
          `${at.key} puts ${value} in place of ${specifier}, which isn't a file of its own.`
        )
      : // oxlint-disable-next-line no-use-before-define -- each resolves through the other
        bare(value, at, kind, true);
  };
  const bare = (
    specifier: string,
    from: Located | undefined,
    kind: ImportKind,
    mapped = false
  ): OnResolveResult => {
    const name = entryPackage(specifier);
    const who = from?.key ?? "The code";
    const own = from === undefined ? undefined : packages.get(from.key);
    // What its code imports, its `browser` map replaces first.
    const value = mapped ? undefined : own?.browser.get(specifier);
    if (from !== undefined && value !== undefined) {
      return replaced(value, from, specifier, kind);
    }
    // A page's React is the kit's, whatever version a package asks for:
    // left for the page build to point at the kit's module, and refused
    // past what the kit has, never bundled as a second copy. CommonJS
    // requires it through a module of the bundle that imports it, as
    // esbuild can't leave a `require()` to a page, which has none.
    if (target === "browser" && reactPackages.has(name)) {
      if (!kitPeers.includes(specifier)) {
        return refused(
          `${who} imports ${specifier}, which the kit's React doesn't have.`
        );
      }
      return kind === "require-call"
        ? { path: specifier, namespace: "kit" }
        : { path: specifier, external: true };
    }
    const key = packageOf(name, from);
    const pkg = key === undefined ? undefined : packages.get(key);
    if (key === undefined || pkg === undefined) {
      return unlocked(name, from, kind);
    }
    const subpath = `.${specifier.slice(name.length)}`;
    // Where its `exports` lead for the conditions is final, as esbuild
    // reads them; without them, its `browser` map replaces the file too.
    return inPackage(
      key,
      exported(pkg, subpath, conditions),
      specifier,
      kind,
      // One replacement a resolution: a map that leads back to itself
      // ends at the file it names.
      mapped || pkg.manifest.exports !== undefined,
      `${who} imports ${specifier}, which ${key} doesn't export.`
    );
  };
  /**
   * What `path`, a path of `from`'s package or an `imports` target of
   * it (`#x`), leads to: relative to the importing file, or, for an
   * `imports` target, to the package's root.
   */
  const within = (
    path: string,
    from: Located,
    kind: ImportKind
  ): OnResolveResult => {
    const pkg = packages.get(from.key);
    if (pkg === undefined) {
      return refused(`${from.key} isn't in the lock.`);
    }
    let inside: string | undefined;
    if (path.startsWith("#")) {
      let mapped: string | undefined;
      try {
        mapped = importsOf(pkg.manifest, path, {
          conditions,
          unsafe: true,
        })?.[0];
      } catch {
        mapped = undefined;
      }
      if (mapped === undefined) {
        return refused(`${from.key} imports ${path}, which it doesn't map.`);
      }
      if (!mapped.startsWith("./")) {
        return bare(mapped, from, kind);
      }
      inside = withinPackage(mapped);
    } else if (path.startsWith(".")) {
      const slash = from.file.lastIndexOf("/");
      inside = withinPackage(
        slash === -1 ? path : `${from.file.slice(0, slash)}/${path}`
      );
    }
    return inPackage(
      from.key,
      inside,
      path,
      kind,
      false,
      `${from.key} imports ${path}, which isn't a file of its own.`
    );
  };
  const resolve: Resolve = (path, from, kind) => {
    if (from === undefined) {
      return bare(path, undefined, kind);
    }
    if (!isPath(path) && packages.get(from.key)?.browser.has(path) === true) {
      return bare(path, from, kind);
    }
    const node = path.startsWith("node:") ? nodeModuleOf(path) : undefined;
    if (node !== undefined) {
      return refused(needsNode(from.key, node));
    }
    if (remote.test(path)) {
      return refused(`${from.key} imports ${path}, which is never fetched.`);
    }
    return path.startsWith("#") || path.startsWith(".") || path.startsWith("/")
      ? within(path, from, kind)
      : bare(path, from, kind);
  };
  const plugin: Plugin = {
    name: "grasp-lock",
    setup: (on) => {
      // The modules this build loads, and their bytes, counted as esbuild
      // asks for each, before it reads any: `setup` runs once a build.
      const counted = new Set<string>();
      let size = 0;
      const loaded = new Set<string>();
      loadedBy = loaded;
      const past = (): boolean =>
        counted.size > packageLimits.buildModules ||
        size > packageLimits.buildBytes ||
        packages.past();
      const count = (result: OnResolveResult): OnResolveResult => {
        const at: unknown = result.pluginData;
        if (result.namespace !== "pkg" || !isLocated(at)) {
          return result;
        }
        const id = `${at.key}/${at.file}`;
        if (!counted.has(id)) {
          counted.add(id);
          loaded.add(id);
          size += packages.get(at.key)?.files.get(at.file)?.[1] ?? 0;
        }
        return past() ? { errors: [{ text: pastLimits }] } : result;
      };
      on.onResolve({ filter: anything, namespace: "kit" }, ({ path }) => ({
        path,
        external: true,
      }));
      on.onResolve(
        { filter: anything },
        async ({ path, pluginData, kind, namespace }) => {
          const result = await resolving(() => {
            // An entry: the module standing in for it, if one does.
            if (kind === "entry-point" && facades.has(path)) {
              return { path, namespace: "facade" };
            }
            const standIn =
              namespace === "facade" ? standInOf(path) : undefined;
            if (standIn !== undefined) {
              return count(locatedIn(standIn));
            }
            // The entry itself, or what the module standing in for it
            // imports: the App's own dependency.
            if (kind === "entry-point" || namespace === "facade") {
              return count(resolve(path, undefined, kind));
            }
            const from = isLocated(pluginData) ? pluginData : undefined;
            return from === undefined
              ? refused(`Nothing imports ${path}.`)
              : count(resolve(path, from, kind));
          });
          // The indexes it reached went past what a build holds: the
          // build is past its limits, whatever the package said.
          return packages.past() ? { errors: [{ text: pastLimits }] } : result;
        }
      );
      on.onLoad({ filter: anything, namespace: "facade" }, ({ path }) => ({
        contents: facades.get(path) ?? "",
        loader: "js",
      }));
      // The kit's React, as CommonJS requires it: its named exports.
      on.onLoad({ filter: anything, namespace: "kit" }, ({ path }) => ({
        contents: `export * from ${JSON.stringify(path)};`,
        loader: "js",
      }));
      // What a `browser` map leaves out: an empty module, as esbuild's.
      on.onLoad({ filter: anything, namespace: "empty" }, () => ({
        contents: "",
        loader: "js",
      }));
      // An optional dependency that isn't installed, where the code can do
      // without it: loading it fails as Node's does.
      on.onLoad({ filter: anything, namespace: "missing" }, ({ path }) => ({
        contents: `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${path}': it is an optional dependency, which isn't installed.`)}), { code: "MODULE_NOT_FOUND" });`,
        loader: "js",
      }));
      on.onLoad(
        { filter: anything, namespace: "pkg" },
        async ({ pluginData }) => {
          if (!isLocated(pluginData)) {
            return {
              errors: [{ text: "A module was loaded without its package." }],
            };
          }
          // Only code was stored.
          const pkg = packages.get(pluginData.key);
          if (pkg?.files.has(pluginData.file) !== true) {
            return {
              errors: [
                { text: `${pluginData.key} has no ${pluginData.file}.` },
              ],
            };
          }
          // Asked for before the build went past them: nothing more is read.
          if (past()) {
            return { errors: [{ text: pastLimits }] };
          }
          // Read now, and only now; its imports are resolved from where it is.
          return {
            contents: await readFile(pluginData),
            loader: pluginData.file.endsWith(".json") ? "json" : "js",
            pluginData,
          };
        }
      );
    },
  };
  return {
    plugin,
    resolve,
    specifierOf,
    facades,
    loaded: () => loadedBy,
    resolving,
  };
};

/** Module `at`'s source, if it is a package's JavaScript the build reads. */
const sourceOf = async (
  at: OnResolveResult,
  readFile: (at: Located) => Promise<Uint8Array | undefined>
): Promise<{ located: Located; source: string } | undefined> => {
  const where: unknown = at.pluginData;
  if (
    at.namespace !== "pkg" ||
    !isLocated(where) ||
    where.file.endsWith(".json")
  ) {
    return undefined;
  }
  const bytes = await readFile(where);
  try {
    return bytes === undefined
      ? undefined
      : { located: where, source: utf8.decode(bytes) };
  } catch {
    return undefined;
  }
};

/** Whether `source` is an ES module: it has `import` or `export` syntax. */
const isModule = (source: string): boolean => {
  try {
    return parseModule(source)[3];
  } catch {
    // What doesn't lex is left to esbuild, which says why.
    return true;
  }
};

/**
 * Where a name an ES module exports is defined: the module and the name
 * there; whether it is re-exported through any module on the way, the
 * first module's own included; and whether every one of those is free of
 * side effects by its package.
 */
interface Origin {
  at: Located;
  name: string;
  passes: boolean;
  passedFree: boolean;
}

/**
 * What resolving a name an ES module exports comes to (`resolveExport`):
 * where it is defined; `null`, no export of that name; `ambiguous`, two
 * `export *` giving it from different modules, which the module system
 * makes no export, and an import of it an error; or `unknown`, where a
 * module on the way can't be read (CommonJS, JSON, outside the build).
 */
type Resolution = Origin | null | "ambiguous" | "unknown";

/** A module's export statements, as es-module-lexer reads them, types left out. */
type Statements = ReturnType<typeof parseModule>[1];

/**
 * The most modules a name is followed through, one re-exporting the
 * next: far past any package's barrel, and what keeps the walk's stack
 * bounded wherever it runs.
 */
const maxReexportDepth = 64;

const sameOrigin = (one: Origin, other: Origin): boolean =>
  one.name === other.name &&
  one.at.key === other.at.key &&
  one.at.file === other.at.file;

/**
 * A resolver of the names ES module `start` (the entry `entry`) exports,
 * one name at a time, as the module system resolves them
 * (ResolveExport, ECMA-262 16.2.1.6.3): following re-exports by name and
 * `export *` from each module's own export statements (es-module-lexer),
 * a module and name already on the way to it giving nothing (a cycle),
 * and a name two stars give from different modules ambiguous. Next.js
 * reads a package's barrel the same way (`optimizePackageImports`). Each
 * name is resolved on its own, so nothing found while a cycle was open
 * stands for another name. A chain of re-exports deeper than
 * `maxReexportDepth` is refused.
 */
const exportResolver = (
  entry: string,
  start: Located,
  resolve: ResolveReading,
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>
): ((name: string) => Promise<Resolution>) => {
  // Each module's export statements, read once, and so at once where
  // several are wanted; undefined for one this can't read.
  const exportsByModule = new Map<string, Promise<Statements | undefined>>();
  const read = async (at: Located): Promise<Statements | undefined> => {
    const source = await sourceOf(
      { namespace: "pkg", pluginData: at satisfies Located },
      readFile
    );
    return source === undefined || !isModule(source.source)
      ? undefined
      : parseModule(source.source)[1].filter((each) => !each.typeOnly);
  };
  const statementsOf = async (at: Located): Promise<Statements | undefined> => {
    const id = `${at.key}/${at.file}`;
    let statements = exportsByModule.get(id);
    if (statements === undefined) {
      statements = read(at);
      exportsByModule.set(id, statements);
    }
    return await statements;
  };
  /** Starts reading `at`'s statements, for a walk that will want them. */
  const readAhead = async (at: Located): Promise<void> => {
    try {
      await statementsOf(at);
    } catch {
      // The walk reaching it hears of it.
    }
  };
  /** The module `from` names in `at`, if it is one of the build's. */
  const moduleOf = async (
    from: string,
    at: Located
  ): Promise<Located | undefined> => {
    const resolved = await resolve(from, at, "import-statement");
    return resolved.namespace === "pkg" && isLocated(resolved.pluginData)
      ? resolved.pluginData
      : undefined;
  };
  const resolveIn = async (
    at: Located,
    name: string,
    seen: Set<string>,
    depth: number
  ): Promise<Resolution> => {
    const id = `${at.key}/${at.file}\0${name}`;
    if (seen.has(id)) {
      return null;
    }
    seen.add(id);
    if (depth > maxReexportDepth) {
      throw new RefusedError(
        `${entry} re-exports its names through more than ${maxReexportDepth} modules, one after another: more than a build follows.`
      );
    }
    const statements = await statementsOf(at);
    if (statements === undefined) {
      return "unknown";
    }
    const free = packages.get(at.key)?.sideEffectFree(at.file) === true;
    const here: Origin = { at, name, passes: false, passedFree: true };
    // oxlint-disable-next-line no-use-before-define -- each resolves through the other
    const own = await byName(at, here, statements, seen, depth);
    const found =
      own ??
      (name === "default"
        ? null
        : // oxlint-disable-next-line no-use-before-define -- as above
          await starred(at, name, statements, seen, depth));
    // Found past `at`: re-exported through it on the way.
    return found === here || typeof found !== "object" || found === null
      ? found
      : { ...found, passes: true, passedFree: found.passedFree && free };
  };
  /**
   * What `at` exports as `here.name` by a statement of its own, if one
   * does: `here` for a name it defines, a namespace (`export * as ns`),
   * or a module this can't follow, as far as this reads.
   */
  const byName = async (
    at: Located,
    here: Origin,
    statements: Statements,
    seen: Set<string>,
    depth: number
  ): Promise<Resolution | undefined> => {
    const { name } = here;
    const own = statements.find(
      (each) => each.type !== "reexport-all" && each.name === name
    );
    if (own === undefined) {
      return undefined;
    }
    const inner =
      own.type === "reexport" && own.importName !== null
        ? await moduleOf(own.from, at)
        : undefined;
    if (inner === undefined || own.type !== "reexport") {
      return here;
    }
    const found = await resolveIn(
      inner,
      own.importName ?? name,
      seen,
      depth + 1
    );
    return found === "unknown" ? here : found;
  };
  /** What the `export *` of `at` give as `name`: one module's, or none. */
  const starred = async (
    at: Located,
    name: string,
    statements: Statements,
    seen: Set<string>,
    depth: number
  ): Promise<Resolution> => {
    let given: Origin | null = null;
    let unknown = false;
    // Every star is followed, each in turn: their modules read at once.
    const stars = await Promise.all(
      statements.flatMap((each) =>
        each.type === "reexport-all" ? [moduleOf(each.from, at)] : []
      )
    );
    for (const inner of stars) {
      if (inner !== undefined) {
        void readAhead(inner);
      }
    }
    for (const inner of stars) {
      const found =
        inner === undefined
          ? "unknown"
          : // oxlint-disable-next-line no-await-in-loop -- each star in its order, as the module system reads them
            await resolveIn(inner, name, seen, depth + 1);
      if (found === "ambiguous") {
        return found;
      }
      if (found === "unknown") {
        unknown = true;
      } else if (found !== null) {
        if (given === null) {
          given = found;
        } else if (!sameOrigin(given, found)) {
          return "ambiguous";
        }
      }
    }
    // A star this can't read may give the name too, from elsewhere.
    return unknown ? "unknown" : given;
  };
  return async (name) => await resolveIn(start, name, new Set(), 0);
};

const quoted = (text: string): string => JSON.stringify(text);

/**
 * What stands in for the CommonJS entry `entry`, exporting what the App
 * takes of it (`names`), each read off its `module.exports` as the App's
 * module runs, which is how Vite's dev server gives an ES module that
 * imports a CommonJS one its names (`interopNamedImports`): a name exists
 * once the code runs, whether or not a lexer finds it there. A name it
 * doesn't have is `undefined`, as in Vite: nothing refuses it before it
 * runs. Its default is the default a module compiled from an ES module
 * (`__esModule`) has, whatever its value, `null` included, else
 * `module.exports`, a compiled module without one included, as Node
 * gives it (Vite gives that one `undefined`). Its whole
 * (`*`) is the namespace Vite's interop helper makes: `module.exports`
 * for a compiled module, else its own properties and itself as
 * `default`; the compiler points an `import * as` and an `import()` of
 * the entry at it.
 */
const commonJsFacade = (entry: string, names: readonly string[]): string => {
  const named = names.filter(
    (name) => name !== "default" && name !== wholeEntry && name !== entryLoads
  );
  return [
    `const entry = require(${quoted(entry)});`,
    ...(names.includes("default")
      ? [
          'export default entry?.__esModule && "default" in Object(entry) ? entry.default : entry;',
        ]
      : []),
    ...named.map(
      (name, at) =>
        `const e${at} = entry?.[${quoted(name)}];\nexport { e${at} as ${quoted(name)} };`
    ),
    ...(names.includes(wholeEntry)
      ? [
          `const whole = entry?.__esModule ? entry : { ...(typeof entry === "function" || (typeof entry === "object" && entry !== null && !Array.isArray(entry)) ? entry : {}), default: entry };\nexport { whole as ${quoted(wholeEntry)} };`,
        ]
      : []),
  ].join("\n");
};

/**
 * What stands in for the ES module entry `entry`, re-exporting what the
 * App takes of it by name (`names`), so the bundler's tree shaking leaves
 * out the rest. Each name is re-exported from the module that defines it
 * where every module it passes through on the way is free of side effects
 * by its package (`sideEffects`): those the bundler would leave out of the
 * build anyway, so it never reads the others they name (the barrel files
 * of icon sets name thousands). A name the entry surely doesn't export is
 * left out: the compiler refuses an import of it, where the App's code
 * imports it. One that is ambiguous, or that this can't follow for sure,
 * is re-exported from the entry, for the bundler to resolve. Where the
 * App imports the entry for what it does as it loads (`entryLoads`), it
 * imports it so, whatever else it takes; else, taking only names it
 * surely lacks, it is empty, so a misspelt name is refused as one rather
 * than read with the whole entry.
 */
const moduleFacade = async (
  entry: string,
  names: readonly string[],
  start: Located,
  resolve: ResolveReading,
  specifierOf: (at: Located) => string,
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>
): Promise<string> => {
  const resolveExport = exportResolver(
    entry,
    start,
    resolve,
    packages,
    readFile
  );
  // Each name resolved on its own, all at once, the lines in their order.
  const origins = await Promise.all(
    names.map(async (name) =>
      name === entryLoads ? undefined : await resolveExport(name)
    )
  );
  const lines = names.flatMap((name, at) => {
    if (name === entryLoads) {
      return [`import ${quoted(entry)};`];
    }
    const origin = origins[at];
    if (origin === null || origin === undefined) {
      return [];
    }
    // Ambiguous, or not known for sure: never guessed, but left to the
    // bundler, from the entry itself, whose answer stands.
    return [
      typeof origin === "object" && origin.passes && origin.passedFree
        ? `export { ${quoted(origin.name)} as ${quoted(name)} } from ${quoted(specifierOf(origin.at))};`
        : `export { ${quoted(name)} } from ${quoted(entry)};`,
    ];
  });
  return lines.join("\n");
};

/**
 * What a build of an entry starts from: the module standing in for it
 * (`facade`), if one does, by name for an ES module entry (`narrowed`),
 * or for a CommonJS one (`commonJs`); else the entry itself.
 */
interface Start {
  facade?: string;
  narrowed: boolean;
  commonJs: boolean;
}

/**
 * What a build of `entry` starts from, given what the App takes of it
 * (`names`): the entry itself when it takes it whole and it is an ES
 * module; otherwise a module standing in for it, exporting just that.
 */
const startOf = async (
  entry: string,
  names: readonly string[],
  resolve: ResolveReading,
  specifierOf: (at: Located) => string,
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>
): Promise<Start> => {
  const read = await sourceOf(
    await resolve(entry, undefined, "entry-point"),
    readFile
  );
  if (read !== undefined && !isModule(read.source)) {
    return {
      facade: commonJsFacade(entry, names),
      narrowed: false,
      commonJs: true,
    };
  }
  return names.includes(wholeEntry) || read === undefined
    ? { narrowed: false, commonJs: false }
    : {
        facade: await moduleFacade(
          entry,
          names,
          read.located,
          resolve,
          specifierOf,
          packages,
          readFile
        ),
        narrowed: true,
        commonJs: false,
      };
};

/**
 * Why a build of `entry` stopped past `packageLimits`, by what the App
 * takes of it (`names`): taken whole, it is to take names instead; taken
 * by name, those names led to the whole entry (one it lacks, a barrel
 * with side effects, CommonJS on the way, a name the entry defines).
 */
const tooLarge = (entry: string, names: readonly string[]): string => {
  const limits = `more than ${packageLimits.buildModules} modules or ${megabytes(packageLimits.buildBytes)} of code, more than a build holds`;
  return names.includes(wholeEntry)
    ? `${entry}, taken whole, reaches ${limits}: import the names you use from it rather than the whole package (import { a, b } from, never import * as, export * or import()).`
    : `The names taken from ${entry} can't all be traced to modules of their own, so the build reads the whole entry: ${limits}. Check that each name exists in it, or import from a subpath of the package.`;
};

/** Most refusals one answer carries, each cut to what core takes. */
const maxRefusals = 50;
const refusalLength = 500;

const isMessage = (item: unknown): item is Message =>
  typeof item === "object" &&
  item !== null &&
  "text" in item &&
  typeof item.text === "string";

/** esbuild's `messages` as refusals: each once, cut to what core takes. */
export const refusalsOf = (
  messages: readonly Pick<Message, "text">[]
): string[] =>
  [...new Set(messages.map(({ text }) => text.slice(0, refusalLength)))].slice(
    0,
    maxRefusals
  );

/** esbuild's messages, if `error` is a build failing with them. */
export const messagesOf = (error: unknown): Message[] | undefined => {
  const errors: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "errors")
      : undefined;
  return Array.isArray(errors) ? errors.filter(isMessage) : undefined;
};

/** What one build makes: each entry's module, and the chunks they share, by file. */
export interface Built {
  modules: Record<string, string>;
  chunks: Record<string, string>;
}

/**
 * What a build made: its files, while the call that made them holds
 * them; else, made by an earlier call, the name they were written back
 * under (`made`), and which they are.
 */
interface Written {
  made: string;
  modules: string[];
  chunks: string[];
}
type Kept = Built | Written;

/**
 * A build that made its files (`built`), and every module it loaded
 * (`loaded`, by `name@version/file`): what its files hold a copy of.
 */
interface Made {
  built: Kept;
  loaded: ReadonlySet<string>;
}

/**
 * `sets` (each an id and the modules a build of it loaded) in the groups
 * whose modules meet, through any chain of them: each group's ids by name,
 * the groups by their first.
 */
const overlapping = (
  sets: readonly (readonly [string, ReadonlySet<string>])[]
): string[][] => {
  const ids = sets.map(([id]) => id).toSorted();
  const loadedOf = new Map(sets);
  // Union-find over the ids: `parent` leads to the first by name.
  const parent = new Map(ids.map((id) => [id, id]));
  const rootOf = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) {
      root = parent.get(root) ?? root;
    }
    return root;
  };
  const holder = new Map<string, string>();
  for (const id of ids) {
    for (const module of loadedOf.get(id) ?? []) {
      const other = holder.get(module);
      if (other === undefined) {
        holder.set(module, id);
      } else {
        const [mine, theirs] = [rootOf(id), rootOf(other)];
        if (mine !== theirs) {
          parent.set(
            mine < theirs ? theirs : mine,
            mine < theirs ? mine : theirs
          );
        }
      }
    }
  }
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const root = rootOf(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  return [...groups.values()];
};

/**
 * `sorted` (entries, by name) in groups: two entries are in one group
 * where the packages they reach meet, each from its own package through
 * the lock's dependencies a package's `follows` says a build can follow.
 */
const groupedBy = (
  lock: GraspLock,
  sorted: readonly string[],
  follows: (from: string, to: string, name: string) => boolean
): string[][] => {
  // Union-find over the entries: `parent[at]` leads to its group's first.
  const parent = sorted.map((_, at) => at);
  const rootOf = (at: number): number => {
    let root = at;
    while (parent[root] !== root) {
      root = parent[root] ?? root;
    }
    return root;
  };
  // The first entry to reach each package.
  const reachedBy = new Map<string, number>();
  for (const [at, entry] of sorted.entries()) {
    const name = entryPackage(entry);
    const version = Object.hasOwn(lock.direct, name)
      ? lock.direct[name]
      : undefined;
    const pending = version === undefined ? [] : [`${name}@${version}`];
    const seen = new Set<string>();
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      if (!seen.has(key)) {
        seen.add(key);
        const other = reachedBy.get(key);
        if (other === undefined) {
          reachedBy.set(key, at);
        } else {
          // The two groups as one, under the first of them by name.
          const [mine, theirs] = [rootOf(at), rootOf(other)];
          parent[Math.max(mine, theirs)] = Math.min(mine, theirs);
        }
        for (const [dependency, its] of Object.entries(
          lock.packages[key]?.dependencies ?? {}
        )) {
          const to = `${dependency}@${its}`;
          if (follows(key, to, dependency)) {
            pending.push(to);
          }
        }
      }
    }
  }
  const groups = new Map<number, string[]>();
  for (const [at, entry] of sorted.entries()) {
    const root = rootOf(at);
    groups.set(root, [...(groups.get(root) ?? []), entry]);
  }
  return [...groups.values()];
};

/**
 * `entries` (the App imports each) in groups that share no package, each
 * group's entries and the groups by name: two entries are in one group
 * where the packages they reach in the lock, each from its own package
 * through the dependencies its code names, meet: what its stored index
 * says (`StoredPackage.unnamed`). React's are left out in a page, where
 * they are the kit's and never bundled, and so is a package that holds no
 * code (`StoredPackage.holdsCode`). Each group is one build,
 * so what two entries could share, they share once. Only a first guess,
 * to save builds: `buildLock` joins groups whose builds loaded the same
 * module and splits a group too large into the entries whose own builds
 * really share modules, so a wrong guess costs builds, never a copy or a
 * refusal.
 *
 * The lock's links come first; only entries they join are narrowed by
 * the names. Nothing of the packages' code is read here.
 */
const groupsOf = (
  lock: GraspLock,
  entries: readonly string[],
  target: PackageTarget,
  stored: Readonly<Record<string, StoredPackage>>
): string[][] => {
  const linked = (name: string, to: string): boolean =>
    (target !== "browser" || !reactPackages.has(name)) &&
    stored[to]?.holdsCode === true;
  const named = (from: string, name: string): boolean => {
    const unnamed = stored[from]?.unnamed;
    return unnamed !== undefined && !unnamed.includes(name);
  };
  return groupedBy(lock, entries.toSorted(), (_, to, name) => linked(name, to))
    .flatMap((group) =>
      group.length === 1
        ? [group]
        : groupedBy(
            lock,
            group,
            (from, to, name) => linked(name, to) && named(from, name)
          )
    )
    .toSorted(([a = ""], [b = ""]) => (a < b ? -1 : 1));
};

/**
 * Why `entry` of a group (`entries`) isn't built, where the group only
 * together loads more than one build may: its entries share packages, so
 * they are one build, never one copy of a package each. Said as core says
 * a package or a set is too large: of one package, that it is; of
 * several, that the App's are together.
 */
const tooLargeTogether = (entries: readonly string[], entry: string): string =>
  tooLargeSentence(
    entryPackage(entry),
    new Set(entries.map((each) => entryPackage(each))).size === 1
  );

/** What a build of a lock knows between its groups, as `buildLock` holds it. */
interface Standing {
  starts: Map<string, Start>;
  unbuilt: Record<string, string[]>;
  alone: Map<
    string,
    { loaded: ReadonlySet<string>; built?: Kept } | { refused: string[] }
  >;
  outcomes: Map<string, Made & { group: string[] }>;
  splitOnce: Set<string>;
}

/** Fills `standing` with where an earlier call left the build (`from`), each map in its order. */
const restore = (from: PackageBuildState, standing: Standing): void => {
  for (const [entry, start] of from.starts) {
    standing.starts.set(entry, start);
  }
  Object.assign(standing.unbuilt, from.unbuilt);
  for (const [entry, known] of from.alone) {
    standing.alone.set(
      entry,
      "refused" in known
        ? known
        : {
            loaded: new Set(known.loaded),
            ...(known.written === undefined ? {} : { built: known.written }),
          }
    );
  }
  for (const { group, written, loaded } of from.outcomes) {
    standing.outcomes.set(group[0] ?? "", {
      group,
      built: written,
      loaded: new Set(loaded),
    });
  }
  for (const id of from.splitOnce) {
    standing.splitOnce.add(id);
  }
};

/**
 * `standing` for the next call: each map in its order, each build's
 * files named by `written` (and written back by it, once).
 */
const stateOf = async (
  { starts, unbuilt, alone, outcomes, splitOnce }: Standing,
  written: (built: Kept) => Promise<Written>
): Promise<Omit<PackageBuildState, "pending" | "next" | "made">> => {
  const aloneNow: PackageBuildState["alone"] = [];
  for (const [entry, known] of alone) {
    if ("refused" in known) {
      aloneNow.push([entry, known]);
    } else {
      aloneNow.push([
        entry,
        known.built === undefined
          ? { loaded: [...known.loaded] }
          : {
              loaded: [...known.loaded],
              // oxlint-disable-next-line no-await-in-loop -- each written once, in order
              written: await written(known.built),
            },
      ]);
    }
  }
  const outcomesNow: PackageBuildState["outcomes"] = [];
  for (const { group, built, loaded } of outcomes.values()) {
    outcomesNow.push({
      group,
      // oxlint-disable-next-line no-await-in-loop -- as above
      written: await written(built),
      loaded: [...loaded],
    });
  }
  return {
    starts: [...starts],
    unbuilt,
    alone: aloneNow,
    outcomes: outcomesNow,
    splitOnce: [...splitOnce],
  };
};

/**
 * Places for reads under way: at most `count` at once, holding at most
 * `bytes` together (one larger than that alone), each read taking its
 * place, in the order asked, before it allocates anything, and giving it
 * up once done. All within one build call: no request waits on another's.
 */
const readPlaces = (
  count: number,
  bytes: number
): (<Answer>(
  wants: number,
  read: () => Promise<Answer>
) => Promise<Answer>) => {
  let active = 0;
  let held = 0;
  const waiting: { wants: number; go: () => void }[] = [];
  const fits = (wants: number): boolean =>
    active < count && (held + wants <= bytes || active === 0);
  const letWaitingIn = (): void => {
    for (;;) {
      const [first] = waiting;
      if (first === undefined || !fits(first.wants)) {
        return;
      }
      waiting.shift();
      active += 1;
      held += first.wants;
      first.go();
    }
  };
  return async (wants, read) => {
    if (waiting.length === 0 && fits(wants)) {
      active += 1;
      held += wants;
    } else {
      const { promise, resolve } = Promise.withResolvers<null>();
      waiting.push({
        wants,
        go: () => {
          resolve(null);
        },
      });
      await promise;
    }
    try {
      return await read();
    } finally {
      active -= 1;
      held -= wants;
      letWaitingIn();
    }
  };
};

/**
 * Builds `lock` for the App, each entry the App's code imports down to
 * what it takes of it (`imports`), from the tarballs core checked
 * against it, each taken as it is unpacked: none is held once its code
 * is, so give each only as it is asked for. An entry it doesn't import is
 * an empty module, so with no imports this only unpacks the graph, under
 * the same limits.
 *
 * The entries are built in groups that share no package, each group one
 * esbuild build, the code its entries share split into
 * chunks (`splitting`), as Vite's dependency optimizer bundles an app's
 * dependencies: one copy of each package in the graph, as npm installs
 * it, so a package's state (a React context, a registry of modules) is
 * the same whichever entry reaches it, and each module is parsed once.
 * Each entry's module is named for the entry (`packageFileName`) and each
 * chunk for a hash of its content (`packageChunkPrefix`), the entries
 * taken by name, so the same graph and imports make the same files,
 * whatever order the lock lists its entries in; the files import each
 * other by those names (`./<file>`).
 *
 * The groups are first guessed from the lock and the packages' code
 * (`groupsOf`), only to save builds. What decides is what each build
 * loads, module by module (`name@version/file`, as npm installs one copy
 * of each file): two groups whose builds loaded the same module are
 * joined and built again as one, under the limits as one. A group whose
 * build fails has each entry built on its own (once: kept for every later
 * need), and is split into the entries whose own builds share modules;
 * an entry that builds alone and shares nothing keeps that build. So
 * every module is in the files once, or its entries are refused: never
 * two copies, and never a refusal the guess made.
 *
 * Refused, then: an entry that can't run here (a page's chart in an
 * isolate, say) or loads more than a build may on its own, for itself;
 * and entries that each build alone but share modules and together load
 * more than a build may, each saying so.
 */
export const buildLock = async (
  lock: GraspLock,
  stored: Readonly<Record<string, StoredPackage>>,
  read: StoredRead,
  target: PackageTarget,
  imports: PackageImports,
  wasmModule: WebAssembly.Module,
  from: PackageBuildState | undefined,
  keep: (made: string, built: Built) => Promise<unknown>
): Promise<PackageBuildStep> => {
  const build = await startedEsbuild(wasmModule);
  // The stored packages read back other than they were stored: nothing
  // built from them is answered. And the first read storage couldn't
  // answer, which fails the whole call: it is no package's doing.
  const corrupt = new Set<string>();
  let unanswered: { error: unknown } | undefined;
  /** What `reading` comes to: undefined where storage answered other bytes, or didn't answer. */
  const answered = async <Answer>(
    key: string,
    reading: () => Promise<Answer>
  ): Promise<Answer | undefined> => {
    try {
      return await reading();
    } catch (error) {
      if (error instanceof CorruptError) {
        corrupt.add(key);
      } else {
        unanswered ??= { error };
      }
      return undefined;
    }
  };
  /** What the build answers once it is done: why it isn't, if it isn't. */
  const unbuildable = (): PackageBuildAnswer | undefined => {
    if (unanswered !== undefined) {
      throw unanswered.error;
    }
    return corrupt.size > 0
      ? { ok: false, corrupt: [...corrupt].toSorted() }
      : undefined;
  };
  // Each package as a build first reaches it, from its index, read then:
  // never one the build doesn't reach. What the call reads of indexes is
  // bounded (`buildIndexBytes`), counted in index text, the JSON each
  // index inflates to (`StoredPackage.size`), not the heap they take
  // parsed: about twice that, their paths as strings and each file's
  // entry an array (@mui/icons-material's 2.3 MB of text parsed to
  // 5.1 MB, measured under Node), so 8 MB of text is about 18 MB of
  // heap at most. Past it, every build of
  // the call stops, and what it then refuses says the packages are too
  // large together (`pastIndexesRefusal`), not that a build loads too
  // much.
  const unpacked = new Map<string, Unpacked | undefined>();
  const reaching = new Map<string, Promise<void>>();
  // Every index and file read waits for its place before it allocates
  // anything: an esbuild that loads hundreds of modules at once, or a
  // barrel's `export *` read ahead, holds no more than these bound.
  const inPlace = readPlaces(
    packageLimits.buildReads,
    packageLimits.buildReadBytes
  );
  let held = 0;
  let pastIndexes = false;
  const reachIndex = async (key: string): Promise<void> => {
    const at = stored[key];
    if (at !== undefined && held + at.size > packageLimits.buildIndexBytes) {
      pastIndexes = true;
    }
    if (at === undefined || pastIndexes) {
      unpacked.set(key, undefined);
      return;
    }
    held += at.size;
    // Read and parsed in its place among the reads under way: what it
    // holds is its deflated bytes and their text.
    const pkg = await inPlace(at.length + at.size, async () => {
      const bytes = await answered(
        key,
        async () => await storedIndexBytes(read, key, at)
      );
      let found: Unpacked | undefined;
      try {
        found =
          bytes === undefined
            ? undefined
            : unpackedOf(storedIndex(key, bytes, at.size));
      } catch (error) {
        if (!(error instanceof CorruptError)) {
          throw error;
        }
        corrupt.add(key);
      }
      return found;
    });
    unpacked.set(key, pkg);
  };
  const packages: Packages = {
    get: (key) => {
      if (!unpacked.has(key) && Object.hasOwn(stored, key)) {
        throw new IndexWantedError(key);
      }
      return unpacked.get(key);
    },
    reach: async (key) => {
      let reached = reaching.get(key);
      if (reached === undefined) {
        reached = reachIndex(key);
        reaching.set(key, reached);
      }
      await reached;
    },
    past: () => pastIndexes,
  };
  // The reads under way: a read ahead (`exportResolver`) the build
  // finished without still has storage's answer to come, which the build
  // waits for before it answers.
  const reading = new Set<Promise<unknown>>();
  /** Module `at`'s code, read from storage as it is asked for. */
  const readFile = async (at: Located): Promise<Uint8Array | undefined> => {
    const underWay = (async () => {
      await packages.reach(at.key);
      const file = unpacked.get(at.key)?.files.get(at.file);
      return file === undefined || file[2] < 0
        ? undefined
        : await inPlace(
            file[3] + file[1],
            async () =>
              await answered(
                at.key,
                async () => await storedFile(read, at.key, file)
              )
          );
    })();
    reading.add(underWay);
    try {
      return await underWay;
    } finally {
      reading.delete(underWay);
    }
  };
  const takenOf = (entry: string): readonly string[] =>
    (Object.hasOwn(imports, entry) ? imports[entry] : undefined) ?? [];
  const { plugin, resolve, specifierOf, facades, loaded, resolving } =
    lockPlugin(lock, packages, readFile, target);
  const resolveReading: ResolveReading = async (...args) =>
    await resolving(() => resolve(...args));
  const bundled = async (
    entries: readonly (readonly [string, Start])[]
  ): Promise<Built & { loaded: ReadonlySet<string> }> => {
    facades.clear();
    for (const [entry, { facade }] of entries) {
      if (facade !== undefined) {
        facades.set(entry, facade);
      }
    }
    const { outputFiles } = await build({
      entryPoints: entries.map(([entry]) => ({
        in: entry,
        out: packageFileName(entry).slice(0, -".js".length),
      })),
      bundle: true,
      splitting: true,
      outdir: "/",
      chunkNames: `${packageChunkPrefix}[hash]`,
      format: "esm",
      platform: "neutral",
      // Smaller to keep, send and parse in a page or an isolate; the
      // packages' licence comments stay, at the end of each file
      // (esbuild's `legalComments` when bundling).
      minify: true,
      write: false,
      logLevel: "silent",
      // Packages branch on it for their production build; neither a page
      // nor an isolate has a `process` to read it from.
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [plugin],
    });
    const files = new Map(
      outputFiles.map(({ path, text }) => [
        path.slice(path.lastIndexOf("/") + 1),
        text,
      ])
    );
    return {
      modules: Object.fromEntries(
        entries.map(([entry]) => [
          entry,
          files.get(packageFileName(entry)) ?? "",
        ])
      ),
      chunks: Object.fromEntries(
        [...files].filter(([file]) => file.startsWith(packageChunkPrefix))
      ),
      loaded: loaded(),
    };
  };
  /**
   * Why `entry` isn't built once the call's indexes passed what it reads
   * of them: its package is too large, or the App's packages are
   * together, as a graph past a limit is told (`tooLargeSentence`).
   */
  const pastIndexesRefusal = (entry: string): string =>
    tooLargeSentence(
      entryPackage(entry),
      new Set(lock.entries.map((each) => entryPackage(each))).size === 1
    );
  /**
   * Why a build of `entry` stopped, from its `messages`, or why it could
   * start none (a `RefusedError`).
   */
  const refusalOf = (
    entry: string,
    messages: readonly Pick<Message, "text">[]
  ): string[] => {
    if (!messages.some(({ text }) => text === pastLimits)) {
      return refusalsOf(messages);
    }
    return [
      packages.past()
        ? pastIndexesRefusal(entry)
        : tooLarge(entry, takenOf(entry)),
    ];
  };
  /** esbuild's messages, or a refusal's, for `error`; anything else is thrown on. */
  const failedWith = (error: unknown): Pick<Message, "text" | "location">[] => {
    const messages =
      error instanceof RefusedError
        ? [{ text: error.message, location: null }]
        : messagesOf(error);
    if (messages === undefined) {
      throw error;
    }
    return messages;
  };
  /**
   * The entries of `starts` whose modules stand in for them by name and
   * name what they lack (every message is in one), each now whole: the
   * entry, whose exports the compiler holds the App's imports to. None
   * when the messages say anything else.
   */
  const lacking = (
    starts: readonly (readonly [string, Start])[],
    messages: readonly Pick<Message, "text" | "location">[]
  ): [string, Start][] | undefined => {
    const narrowed = new Set(
      starts.flatMap(([entry, { narrowed: by }]) =>
        by ? [`facade:${entry}`] : []
      )
    );
    const named = new Set(messages.map(({ location }) => location?.file));
    return messages.some(({ text }) => text === pastLimits) ||
      ![...named].every((file) => file !== undefined && narrowed.has(file))
      ? undefined
      : starts.map(([entry, start]) => [
          entry,
          named.has(`facade:${entry}`)
            ? { narrowed: false, commonJs: false }
            : start,
        ]);
  };
  const unbuilt: Record<string, string[]> = {};
  const starts = new Map<string, Start>();
  /**
   * `group` built as one, each entry whole where the module standing in
   * for it lacks a name (and so for its next build too), or what esbuild
   * said stopped it.
   */
  const tried = async (
    group: readonly string[]
  ): Promise<Made | { messages: Pick<Message, "text" | "location">[] }> => {
    let at: [string, Start][] = group.flatMap((entry) => {
      const start = starts.get(entry);
      return start === undefined ? [] : [[entry, start]];
    });
    for (;;) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- again only as it says
        const { modules, chunks, loaded: by } = await bundled(at);
        for (const [entry, start] of at) {
          starts.set(entry, start);
        }
        return { built: { modules, chunks }, loaded: by };
      } catch (error) {
        const messages = failedWith(error);
        const whole = lacking(at, messages);
        if (whole === undefined) {
          return { messages };
        }
        at = whole;
      }
    }
  };
  // Each entry built on its own, once: what it loaded (and made, while
  // that may still be its group's files), or why it doesn't build.
  const alone = new Map<
    string,
    { loaded: ReadonlySet<string>; built?: Kept } | { refused: string[] }
  >();
  /** Entry `entry` on its own, built once and kept. */
  const aloneOf = async (entry: string) => {
    let known = alone.get(entry);
    if (known === undefined) {
      const one = await tried([entry]);
      known =
        "messages" in one ? { refused: refusalOf(entry, one.messages) } : one;
      alone.set(entry, known);
    }
    return known;
  };
  // Each group built, by its first entry.
  const outcomes = new Map<string, Made & { group: string[] }>();
  // The groups split, by their entries. A group's build loads what its
  // entries' own builds do, so the sets a split makes never meet again:
  // were one joined again, the builder says so rather than build forever.
  const splitOnce = new Set<string>();
  /** Refuses each of `group` as too large, or failing, only together. */
  const refuseTogether = (
    group: readonly string[],
    messages: readonly Pick<Message, "text">[]
  ): void => {
    const past = messages.some(({ text }) => text === pastLimits);
    for (const entry of group) {
      if (!past) {
        unbuilt[entry] = refusalsOf(messages);
      } else if (packages.past()) {
        unbuilt[entry] = [pastIndexesRefusal(entry)];
      } else {
        unbuilt[entry] = [tooLargeTogether(group, entry)];
      }
    }
  };
  /**
   * `group`, whose build stopped with `messages`, split: each entry built
   * on its own, those that can't refused, the rest in the groups whose
   * own builds share modules. One alone keeps its own build; the others
   * are to build. All of it one group still, it is refused together.
   */
  const split = async (
    group: readonly string[],
    messages: readonly Pick<Message, "text">[]
  ): Promise<string[][]> => {
    splitOnce.add(group.join("\n"));
    const loads: [string, ReadonlySet<string>][] = [];
    for (const entry of group) {
      // oxlint-disable-next-line no-await-in-loop -- one build at a time: esbuild's memory is the isolate's
      const known = await aloneOf(entry);
      if ("refused" in known) {
        unbuilt[entry] = known.refused;
      } else {
        loads.push([entry, known.loaded]);
      }
    }
    const parts = overlapping(loads);
    if (parts.length === 1 && parts[0]?.length === group.length) {
      refuseTogether(group, messages);
      return [];
    }
    return parts.flatMap((part) => {
      const [first = ""] = part;
      const known = alone.get(first);
      const own =
        part.length === 1 && known !== undefined && "loaded" in known
          ? known
          : undefined;
      if (own?.built !== undefined) {
        outcomes.set(first, {
          group: part,
          built: own.built,
          loaded: own.loaded,
        });
        return [];
      }
      // Built with others: its own files are no longer needed.
      for (const entry of part) {
        const kept = alone.get(entry);
        if (kept !== undefined && "loaded" in kept) {
          alone.set(entry, { loaded: kept.loaded });
        }
      }
      return [part];
    });
  };
  const taken = lock.entries.filter((entry) => Object.hasOwn(imports, entry));
  let pending: string[][];
  let next: string[][];
  let made: number;
  if (from === undefined) {
    for (const entry of taken) {
      try {
        starts.set(
          entry,
          // oxlint-disable-next-line no-await-in-loop -- one entry at a time, as before any build
          await startOf(
            entry,
            takenOf(entry),
            resolveReading,
            specifierOf,
            packages,
            readFile
          )
        );
      } catch (error) {
        unbuilt[entry] = refusalOf(entry, failedWith(error));
      }
    }
    pending = groupsOf(lock, [...starts.keys()], target, stored);
    next = [];
    made = 0;
  } else {
    restore(from, { starts, unbuilt, alone, outcomes, splitOnce });
    ({ pending, next, made } = from);
  }
  /** Builds `group`, or what of it can: the groups to build after it. */
  const builtGroup = async (group: string[]): Promise<string[][]> => {
    const [first = ""] = group;
    if (splitOnce.has(group.join("\n"))) {
      throw new Error("The package builder joined again a group it split.");
    }
    const known = group.length === 1 ? alone.get(first) : undefined;
    if (known !== undefined && "refused" in known) {
      unbuilt[first] = known.refused;
      return [];
    }
    if (known?.built !== undefined) {
      outcomes.set(first, { group, built: known.built, loaded: known.loaded });
      return [];
    }
    const one = await tried(group);
    if (!("messages" in one)) {
      outcomes.set(first, { group, ...one });
      if (group.length === 1) {
        alone.set(first, one);
      }
      return [];
    }
    if (group.length === 1) {
      // Its build on its own: kept, never tried again.
      const refusal = refusalOf(first, one.messages);
      alone.set(first, { refused: refusal });
      unbuilt[first] = refusal;
      return [];
    }
    return await split(group, one.messages);
  };
  // Built on only while what it read was answered as stored.
  const readWell = (): boolean =>
    corrupt.size === 0 && unanswered === undefined;
  // One group a call: the next is built in an isolate of its own, so no
  // group's memory adds to another's.
  const group = pending.shift();
  if (group !== undefined && readWell()) {
    next.push(...(await builtGroup(group)));
  }
  if (pending.length === 0 && readWell()) {
    // Groups whose builds loaded the same module: one group, built again.
    const joined = overlapping(
      [...outcomes].map(([id, { loaded: by }]) => [id, by] as const)
    ).filter((ids) => ids.length > 1);
    for (const ids of joined) {
      next.push(
        ids
          .flatMap((id) => {
            const { group: was = [] } = outcomes.get(id) ?? {};
            outcomes.delete(id);
            return was;
          })
          .toSorted()
      );
    }
    pending = next;
    next = [];
  }
  while (reading.size > 0) {
    // oxlint-disable-next-line no-await-in-loop -- until the last read is in
    await Promise.all(reading);
  }
  const stopped = unbuildable();
  if (stopped !== undefined) {
    return { done: stopped };
  }
  // Each build's files this call made and still holds, written back once
  // under a name of their own, which the next call, or the answer, names.
  const names = new Map<Built, Written>();
  const written = async (built: Kept): Promise<Written> => {
    if ("made" in built) {
      return built;
    }
    let was = names.get(built);
    if (was === undefined) {
      was = {
        made: `m${made}`,
        modules: Object.keys(built.modules),
        chunks: Object.keys(built.chunks),
      };
      made += 1;
      names.set(built, was);
      await keep(was.made, built);
    }
    return was;
  };
  if (pending.length > 0) {
    const state = await stateOf(
      { starts, unbuilt, alone, outcomes, splitOnce },
      written
    );
    return { next: { ...state, pending, next, made } };
  }
  // Each file by the build that made it; one an earlier build made too
  // is the later's, as one object assigned over another.
  const madeBy = {
    modules: new Map<string, string>(),
    chunks: new Map<string, string>(),
  };
  for (const outcome of outcomes.values()) {
    // oxlint-disable-next-line no-await-in-loop -- each written once, in order
    const { made: by, modules, chunks } = await written(outcome.built);
    for (const file of modules) {
      madeBy.modules.set(file, by);
    }
    for (const file of chunks) {
      madeBy.chunks.set(file, by);
    }
  }
  return {
    done: {
      ok: true,
      // An entry the App doesn't import is an empty module: made by none.
      modules: Object.fromEntries(
        lock.entries
          .toSorted()
          .flatMap((entry) =>
            Object.hasOwn(unbuilt, entry)
              ? []
              : [[entry, madeBy.modules.get(entry) ?? ""]]
          )
      ),
      chunks: Object.fromEntries(
        [...madeBy.chunks].toSorted(([a], [b]) => (a < b ? -1 : 1))
      ),
      refused: Object.fromEntries(
        Object.entries(unbuilt).toSorted(([a], [b]) => (a < b ? -1 : 1))
      ),
      // Which built modules stand in for a CommonJS entry: their `"*"`
      // export is its namespace, whatever an ES module may call one of its
      // names.
      commonJs: taken
        .toSorted()
        .filter(
          (entry) =>
            starts.get(entry)?.commonJs === true &&
            !Object.hasOwn(unbuilt, entry)
        ),
    },
  };
};

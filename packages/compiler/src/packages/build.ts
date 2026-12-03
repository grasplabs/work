/**
 * Builds one package version of an approved lock into one ES module, its
 * dependencies left to their own builds (`buildPackage`), in the package
 * builder's isolate (worker.ts): no network, no bindings, nothing of the
 * packages run. Each package version was stored once from a tarball core
 * checked against the lock's integrity (stored.ts); a build reads the
 * package's index, then only the files it loads, each checked against
 * what was stored. What a package could try here, and what stops it:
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
  kitPeerPackages,
  kitPeers,
  megabytes,
  entryFileOf,
  packageChunkNameOf,
  packageFileOf,
  packageLimits,
  tooLargeSentence,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  PackageBuildAnswer,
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
 * The package a build reads, from its index, read when the build first
 * reaches it (`reach`): `get` throws `IndexWantedError` while its index
 * isn't read yet, and answers no other package, whose modules are their
 * own builds'.
 */
interface Packages {
  get: (key: string) => Unpacked | undefined;
  reach: (key: string) => Promise<void>;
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
 * bytes than one build may (`packageLimits`), or a module past what one
 * build loads on its own: the package is then refused (`tooLarge`).
 */
const pastLimits = "The build loads more than a build holds.";

/**
 * What the plugin stops a build with that reaches a module past what one
 * build loads on its own (`packageLimits.buildBytes`), never stored: its
 * package is too large to use, whatever is taken of it.
 */
const pastFile = "The build loads a module larger than a build holds.";

/**
 * How a built file marks an import of another package that isn't a plain
 * one: from a module Node runs as an ES module (`.mjs`, `.mts`), whose
 * default import of a CommonJS module is its `module.exports` whatever it
 * says of itself, as esbuild bundling it gives (`nodeMark`); or of a name
 * one of the package's modules gives only through an `export *` of the
 * other package, which may not have it (`starMark`). Neither can start a
 * package's name.
 */
const nodeMark = "grasp-node:";
const starMark = "grasp-star:";

/** Whether esbuild reads file `file` as Node does an ES module: by its extension, as a plugin's module has no package.json for it. */
const isNodeModule = (file: string): boolean =>
  file.endsWith(".mjs") || file.endsWith(".mts");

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
  built: LockedPackage,
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>,
  target: PackageTarget
): {
  plugin: Plugin;
  resolve: Resolve;
  specifierOf: (at: Located) => string;
  elsewhereOf: (found: Elsewhere) => string;
  facades: Map<string, string>;
  startModules: Map<string, string>;
  required: ReadonlySet<string>;
  reaching: (entry: string) => Set<string>;
  reachesEffects: (entry: string) => boolean;
  resolving: <Answer>(run: () => Answer) => Promise<Answer>;
} => {
  const conditions = conditionsOf[target];
  const resolving = resolvingIn(packages);
  // The package built: what its entries resolve to.
  const direct: Record<string, string> = { [built.name]: built.version };
  // The other packages' specifiers its CommonJS requires (`require()`),
  // which esbuild leaves to a `require` of the module's own.
  const required = new Set<string>();
  const locatedIn = (at: Located): OnResolveResult =>
    located(at, packages.get(at.key)?.sideEffectFree(at.file) === true);
  // What the module standing in for an entry imports by the module itself,
  // past the entry's re-exports, or another package by a name one of the
  // package's modules re-exports from it (`export *`): names no package's
  // import can have.
  const standIns = new Map<string, Located>();
  const starredIns = new Map<string, Elsewhere>();
  const facades = new Map<string, string>();
  const startModules = new Map<string, string>();
  const specifierOf = (at: Located): string => {
    const specifier = `\0${at.key}/${at.file}`;
    standIns.set(specifier, at);
    return specifier;
  };
  const elsewhereOf = (found: Elsewhere): string => {
    const specifier = `\0${found.at.key}/${found.at.file}\0${found.specifier}`;
    starredIns.set(specifier, found);
    return specifier;
  };
  // What each module of the last build imports, by esbuild's name for it
  // (`namespace:path`, as its messages place them): which entries reach
  // the module a message is about.
  const imported = new Map<string, Set<string>>();
  // The modules of the last build its package says may have side effects.
  const effectful = new Set<string>();
  const reaching = (entry: string): Set<string> => {
    const seen = new Set<string>();
    const next = [`facade:${entry}`];
    for (let id = next.pop(); id !== undefined; id = next.pop()) {
      if (!seen.has(id)) {
        seen.add(id);
        next.push(...(imported.get(id) ?? []));
      }
    }
    return seen;
  };
  /** Package `name` as `from` depends on it, or as the package built. */
  const dependency = (name: string, from?: Located): string | undefined => {
    const edges =
      from === undefined ? direct : lock.packages[from.key]?.dependencies;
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
  /**
   * Another package's module, which is its own build's (`buildPackage`),
   * never this one's: left as it is imported, pointed at that build's
   * module once this one is made.
   */
  const elsewhere = (
    specifier: string,
    kind: ImportKind,
    from: Located
  ): OnResolveResult => {
    if (kind === "require-call") {
      required.add(specifier);
      return { path: specifier, external: true };
    }
    return {
      path: isNodeModule(from.file) ? `${nodeMark}${specifier}` : specifier,
      external: true,
    };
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
    if (target === "browser" && kitPeerPackages.has(name)) {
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
    if (from !== undefined && key !== undefined && key !== from.key) {
      return elsewhere(specifier, kind, from);
    }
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
      const past = (): boolean =>
        counted.size > packageLimits.buildModules ||
        size > packageLimits.buildBytes;
      const count = (result: OnResolveResult): OnResolveResult => {
        const at: unknown = result.pluginData;
        if (result.namespace !== "pkg" || !isLocated(at)) {
          return result;
        }
        const file = packages.get(at.key)?.files.get(at.file);
        // Past what one build loads on its own, never stored.
        if (file !== undefined && file[2] < 0) {
          return { errors: [{ text: pastFile }] };
        }
        const id = `${at.key}/${at.file}`;
        if (!counted.has(id)) {
          counted.add(id);
          size += file?.[1] ?? 0;
        }
        return past() ? { errors: [{ text: pastLimits }] } : result;
      };
      on.onResolve({ filter: anything, namespace: "kit" }, ({ path }) => ({
        path,
        external: true,
      }));
      imported.clear();
      effectful.clear();
      /** What `importer` imports, `result`: kept for `reaching`. */
      const edge = (
        importer: string,
        result: OnResolveResult
      ): OnResolveResult => {
        if (result.external !== true && result.path !== undefined) {
          const id = `${result.namespace ?? "file"}:${result.path}`;
          const has = imported.get(importer) ?? new Set<string>();
          has.add(id);
          imported.set(importer, has);
          if (result.namespace === "pkg" && result.sideEffects !== false) {
            effectful.add(id);
          }
        }
        return result;
      };
      on.onResolve(
        { filter: anything },
        async ({ path, importer, pluginData, kind, namespace }) =>
          edge(
            `${namespace}:${importer}`,
            await resolving(() => {
              // A module a build starts from (`startModules`), and the
              // entries it re-exports: the modules standing in for them.
              if (kind === "entry-point") {
                return { path, namespace: "start" };
              }
              if (namespace === "start") {
                return facades.has(path)
                  ? { path, namespace: "facade" }
                  : refused(`Nothing stands in for ${path}.`);
              }
              const standIn =
                namespace === "facade" ? standIns.get(path) : undefined;
              if (standIn !== undefined) {
                return count(locatedIn(standIn));
              }
              const starredIn =
                namespace === "facade" ? starredIns.get(path) : undefined;
              if (starredIn !== undefined) {
                const result = resolve(starredIn.specifier, starredIn.at, kind);
                return result.external === true
                  ? { ...result, path: `${starMark}${starredIn.specifier}` }
                  : result;
              }
              // The entry itself, as the module standing in for it imports
              // it: the package built.
              if (namespace === "facade") {
                return count(resolve(path, undefined, kind));
              }
              const from = isLocated(pluginData) ? pluginData : undefined;
              return from === undefined
                ? refused(`Nothing imports ${path}.`)
                : count(resolve(path, from, kind));
            })
          )
      );
      on.onLoad({ filter: anything, namespace: "start" }, ({ path }) => ({
        contents: startModules.get(path) ?? "",
        loader: "js",
      }));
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
          const file = packages.get(pluginData.key)?.files.get(pluginData.file);
          if (file === undefined) {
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
    elsewhereOf,
    facades,
    startModules,
    required,
    reaching,
    reachesEffects: (entry) =>
      [...reaching(entry)].some((id) => effectful.has(id)),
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
 * A name an ES module gives only through an `export *` of another
 * package (`specifier`, as module `at` imports it): that package's own
 * build gives it, the import pointed there by name.
 */
interface Elsewhere {
  at: Located;
  specifier: string;
}

/**
 * What resolving a name an ES module exports comes to (`resolveExport`):
 * where it is defined; `null`, no export of that name; `ambiguous`, two
 * `export *` giving it from different modules, which the module system
 * makes no export, and an import of it an error; or `unknown`, where a
 * module on the way can't be read (CommonJS, JSON, outside the build).
 */
type Resolution = Origin | Elsewhere | null | "ambiguous" | "unknown";

/** A module's export statements, as es-module-lexer reads them, types left out. */
type Statements = ReturnType<typeof parseModule>[1];

/**
 * The most modules a name is followed through, one re-exporting the
 * next: far past any package's barrel, and what keeps the walk's stack
 * bounded wherever it runs.
 */
const maxReexportDepth = 64;

const isElsewhere = (found: Origin | Elsewhere): found is Elsewhere =>
  "specifier" in found;

/** Whether two resolutions of a name are the same binding: one module's name, or one package's star. */
const sameOrigin = (
  one: Origin | Elsewhere,
  other: Origin | Elsewhere
): boolean => {
  if (isElsewhere(one) || isElsewhere(other)) {
    return (
      isElsewhere(one) &&
      isElsewhere(other) &&
      one.specifier === other.specifier
    );
  }
  return (
    one.name === other.name &&
    one.at.key === other.at.key &&
    one.at.file === other.at.file
  );
};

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
  /**
   * The module `from` names in `at`, if it is one of the build's; the
   * package it names, if it is another package's (`external`).
   */
  const targetOf = async (
    from: string,
    at: Located
  ): Promise<Located | { external: string } | undefined> => {
    const resolved = await resolve(from, at, "import-statement");
    if (resolved.external === true && resolved.path !== undefined) {
      return { external: from };
    }
    return resolved.namespace === "pkg" && isLocated(resolved.pluginData)
      ? resolved.pluginData
      : undefined;
  };
  const moduleOf = async (
    from: string,
    at: Located
  ): Promise<Located | undefined> => {
    const target = await targetOf(from, at);
    return target === undefined || "external" in target ? undefined : target;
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
    return found === here ||
      typeof found !== "object" ||
      found === null ||
      isElsewhere(found)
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
  /**
   * What the `export *` of `at` give as `name`: one module's, or none. A
   * name none of the package's own gives, where one star is of another
   * package, is that package's (`Elsewhere`); where two are, it is
   * `unknown`, as only their builds know what they export.
   */
  const starred = async (
    at: Located,
    name: string,
    statements: Statements,
    seen: Set<string>,
    depth: number
  ): Promise<Resolution> => {
    let given: Origin | Elsewhere | null = null;
    let unknown = false;
    // Every star is followed, each in turn: their modules read at once.
    const targets = await Promise.all(
      statements.flatMap((each) =>
        each.type === "reexport-all" ? [targetOf(each.from, at)] : []
      )
    );
    const elsewhere = targets.flatMap((target) =>
      target !== undefined && "external" in target ? [target.external] : []
    );
    const stars = targets.filter(
      (target): target is Located | undefined =>
        target === undefined || !("external" in target)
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
    if (unknown || (given === null && elsewhere.length > 1)) {
      return "unknown";
    }
    const [specifier] = elsewhere;
    return given === null && specifier !== undefined
      ? { at, specifier }
      : given;
  };
  return async (name) => await resolveIn(start, name, new Set(), 0);
};

const quoted = (text: string): string => JSON.stringify(text);

/**
 * What another package's `require()` of an entry takes: a function
 * giving what CommonJS reads of it (a CommonJS entry's `module.exports`,
 * an ES module's namespace with `__esModule`, as esbuild's interop gives)
 * that runs the entry only when called, as a bundle runs a module it
 * requires only once `require()` is called: a require inside a `try` or a
 * function stays lazy, and two packages that require each other as they
 * load each get the other's exports so far, as in Node. A declared
 * function, so a package's module that imports it can call it before its
 * own module has run, round a cycle. An identifier no package is known to
 * export.
 */
const requireName = "$require$";

/**
 * What a module Node runs as an ES module (`.mjs`) takes of an entry as
 * its default, and as its namespace, where the plain import reads the
 * default a module compiled from an ES module says it has (`__esModule`):
 * a CommonJS entry's `module.exports` as it is, as esbuild gives such a
 * module in a bundle (`__toESM(…, 1)`). Identifiers no package is known
 * to export.
 */
const nodeDefault = "$nodeDefault$";
const nodeWhole = "$nodeWhole$";

/**
 * How a name is taken that a package re-exports through an `export *` of
 * the entry (`starMark`): it may not be there, as the star gives what
 * there is. Such a name the entry lacks is `undefined`, as reading it off
 * the star's namespace would be, never an error. A lone surrogate first,
 * so it can never be a name a module exports (`entryLoads`).
 */
const maybe = "\uDC00";
const maybeName = (name: string): string => `${maybe}${name}`;
const isMaybe = (name: string): boolean => name.startsWith(maybe);

/** The name a module exports that `name`, as taken, stands for. */
const exportedAs = (name: string): string =>
  isMaybe(name) ? name.slice(maybe.length) : name;

/** Names taken that say how, not what: what loads, what requires. */
const isHow = (name: string): boolean =>
  name === entryLoads || name === requireName;

/** A CommonJS module's namespace as Node gives an ES module that imports it: its own properties, and itself as `default`. */
const nodeWholeSource =
  'const nodeWholeOf = (entry) => ({ ...(typeof entry === "function" || (typeof entry === "object" && entry !== null && !Array.isArray(entry)) ? entry : {}), default: entry });';

/**
 * What stands in for the CommonJS entry `entry`, exporting what is taken
 * of it (`names`), each read off its `module.exports` as the module runs,
 * which is how Vite's dev server gives an ES module that imports a
 * CommonJS one its names (`interopNamedImports`): a name exists once the
 * code runs, whether or not a lexer finds it there. A name it doesn't
 * have is `undefined`, as in Vite: nothing refuses it before it runs. Its
 * default is the default a module compiled from an ES module
 * (`__esModule`) has, whatever its value, `null` included, else
 * `module.exports`, a compiled module without one included, as Node
 * gives it (Vite gives that one `undefined`); a module Node runs as an ES
 * module takes `module.exports` (`nodeDefault`). Its whole (`*`) is the
 * namespace Vite's interop helper makes: `module.exports` for a compiled
 * module, else its own properties and itself as `default`. Where only a
 * `require()` takes it, it runs only when that is called (`requireName`).
 */
const commonJsFacade = (entry: string, names: readonly string[]): string => {
  const from = quoted(entry);
  const lines = names.some((name) => name !== requireName)
    ? [`const entry = require(${from});`]
    : [];
  if (names.includes(wholeEntry) || names.includes(nodeWhole)) {
    lines.push(nodeWholeSource);
  }
  let at = 0;
  for (const name of names) {
    if (name === requireName) {
      lines.push(
        `export function ${requireName}() { return require(${from}); }`
      );
    } else if (name === "default") {
      lines.push(
        'export default entry?.__esModule && "default" in Object(entry) ? entry.default : entry;'
      );
    } else if (name === nodeDefault) {
      lines.push(`export { entry as ${nodeDefault} };`);
    } else if (name === wholeEntry) {
      lines.push(
        `const whole = entry?.__esModule ? entry : nodeWholeOf(entry);\nexport { whole as ${quoted(wholeEntry)} };`
      );
    } else if (name === nodeWhole) {
      lines.push(
        `const asNode = nodeWholeOf(entry);\nexport { asNode as ${nodeWhole} };`
      );
    } else if (name !== entryLoads) {
      at += 1;
      lines.push(
        `const e${at} = entry?.[${quoted(exportedAs(name))}];\nexport { e${at} as ${quoted(exportedAs(name))} };`
      );
    }
  }
  return lines.join("\n");
};

/** What a module standing in for an ES module entry says of itself. */
interface Facade {
  text: string;
  /** The names taken it gives. */
  gives: string[];
  /** Whether it re-exports each name from the module that defines it. */
  traced: boolean;
}

/**
 * What stands in for the ES module entry `entry`, re-exporting what is
 * taken of it by name (`names`), so the bundler's tree shaking leaves out
 * the rest. Each name is re-exported from the module that defines it
 * where every module it passes through on the way is free of side effects
 * by its package (`sideEffects`): those the bundler would leave out of the
 * build anyway, so it never reads the others they name (the barrel files
 * of icon sets name thousands). A name only another package's `export *`
 * gives is re-exported from that package by name, for its build to give
 * (`Elsewhere`). A name the entry surely doesn't export is left out: the
 * compiler refuses an import of it, where the App's code imports it; one
 * a package takes through an `export *` (`maybe`), or that a build found
 * it lacks (`absent`), is `undefined`. One that is ambiguous, or that
 * this can't follow for sure, is re-exported from the entry, for the
 * bundler to resolve; every name is, from a facade built `whole`. Where
 * the entry is imported for what it does as it loads (`entryLoads`), it
 * imports it so; a `require()` of it runs it only when called
 * (`requireName`); its whole (`*`) is its namespace.
 */
const moduleFacade = async (
  entry: string,
  names: readonly string[],
  absent: ReadonlySet<string>,
  whole: boolean,
  start: Located | undefined,
  resolve: ResolveReading,
  places: {
    specifierOf: (at: Located) => string;
    elsewhereOf: (found: Elsewhere) => string;
  },
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>
): Promise<Facade> => {
  const from = quoted(entry);
  const resolveExport =
    whole || start === undefined
      ? undefined
      : exportResolver(entry, start, resolve, packages, readFile);
  const named = (name: string): boolean =>
    !isHow(name) && name !== wholeEntry && name !== nodeWhole;
  // Each name resolved on its own, all at once, the lines in their order.
  const origins = await Promise.all(
    names.map(async (name): Promise<Resolution | undefined> =>
      !named(name) ||
      resolveExport === undefined ||
      absent.has(exportedAs(name))
        ? undefined
        : await resolveExport(
            name === nodeDefault ? "default" : exportedAs(name)
          )
    )
  );
  const gives: string[] = [];
  let traced = true;
  let blanks = 0;
  const lines = names.flatMap((name, at) => {
    if (name === entryLoads) {
      return [`import ${from};`];
    }
    if (name === requireName) {
      gives.push(name);
      return [`export function ${requireName}() { return require(${from}); }`];
    }
    if (name === wholeEntry || name === nodeWhole) {
      gives.push(name);
      traced = false;
      return [
        `import * as whole${at} from ${from};\nexport { whole${at} as ${quoted(name)} };`,
      ];
    }
    const as = quoted(name === nodeDefault ? nodeDefault : exportedAs(name));
    const local = quoted(name === nodeDefault ? "default" : exportedAs(name));
    const origin = origins[at];
    if (absent.has(exportedAs(name)) || (origin === null && isMaybe(name))) {
      gives.push(name);
      blanks += 1;
      return [`let absent${blanks};\nexport { absent${blanks} as ${as} };`];
    }
    if (origin === null) {
      return [];
    }
    gives.push(name);
    if (typeof origin === "object" && isElsewhere(origin)) {
      return [
        `export { ${local} as ${as} } from ${quoted(places.elsewhereOf(origin))};`,
      ];
    }
    // Ambiguous, or not known for sure: never guessed, but left to the
    // bundler, from the entry itself, whose answer stands.
    if (typeof origin === "object" && origin.passes && origin.passedFree) {
      return [
        `export { ${quoted(origin.name)} as ${as} } from ${quoted(places.specifierOf(origin.at))};`,
      ];
    }
    // Defined in the entry itself, it is traced; passed through modules
    // with side effects, or unknown, the build reads the whole entry.
    traced &&= typeof origin === "object" && !origin.passes;
    return [`export { ${local} as ${as} } from ${from};`];
  });
  return {
    text: lines.join("\n"),
    gives,
    traced: traced && resolveExport !== undefined,
  };
};

/** What a build of an entry starts from: the module standing in for it, and what it says of itself. */
interface Start extends Facade {
  commonJs: boolean;
  /**
   * Whether its package says the entry's module has no side effects, it
   * is an ES module, and nothing takes it for what it does as it loads:
   * where it runs, and when, is then nothing anyone can tell, so it shares
   * its package's one module with the others like it (`packageFileOf`),
   * unless a build finds it reaches a module of its package that has
   * them (`reachesEffects`).
   */
  free: boolean;
  /** Whether its names are re-exported from the entry itself (`moduleFacade`'s `whole`). */
  whole: boolean;
}

/**
 * What a build of `entry` starts from, given what is taken of it
 * (`names`; `absent`, the names a build found it lacks): the module
 * standing in for it, exporting just that.
 */
const startOf = async (
  entry: string,
  names: readonly string[],
  absent: ReadonlySet<string>,
  whole: boolean,
  resolve: ResolveReading,
  places: {
    specifierOf: (at: Located) => string;
    elsewhereOf: (found: Elsewhere) => string;
  },
  packages: Packages,
  readFile: (at: Located) => Promise<Uint8Array | undefined>
): Promise<Start> => {
  const resolved = await resolve(entry, undefined, "entry-point");
  if (resolved.errors !== undefined && resolved.errors.length > 0) {
    throw new RefusedError(resolved.errors.map(({ text }) => text).join(" "));
  }
  const free = resolved.sideEffects === false && !names.includes(entryLoads);
  const read = await sourceOf(resolved, readFile);
  if (read !== undefined && !isModule(read.source)) {
    return {
      text: commonJsFacade(entry, names),
      gives: [...names],
      traced: false,
      commonJs: true,
      whole: true,
      // Its body runs whenever its module is imported, whatever is taken.
      free: false,
    };
  }
  // JSON, or a module this can't read: its names from the entry itself.
  const facade = await moduleFacade(
    entry,
    names,
    absent,
    whole || read === undefined,
    read?.located,
    resolve,
    places,
    packages,
    readFile
  );
  return {
    ...facade,
    commonJs: false,
    whole: whole || read === undefined,
    free,
  };
};

/**
 * Why `entry`, of package `name`, isn't built past `packageLimits`, by
 * what is taken of it (`names`) and how its build started (`start`):
 * taken whole, it is to take names instead; taken by names its build
 * couldn't trace to modules of their own (one it lacks, a barrel with side
 * effects, CommonJS on the way), it read the whole entry, so the names
 * are to be checked or taken from a subpath; else the package is too
 * large to use (`tooLargeSentence`).
 */
const tooLarge = (
  name: string,
  entry: string,
  names: readonly string[],
  start: Start | undefined
): string => {
  const limits = `more than ${packageLimits.buildModules} modules or ${megabytes(packageLimits.buildBytes)} of code, more than a build holds`;
  if (names.includes(wholeEntry) || names.includes(nodeWhole)) {
    return `${entry}, taken whole, reaches ${limits}: import the names you use from it rather than the whole package (import { a, b } from, never import * as, export * or import()).`;
  }
  return start?.traced === true
    ? tooLargeSentence(name)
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
 * What one import statement of another package in a built file takes
 * (`text`, as esbuild prints it): nothing but what it does as it loads,
 * its namespace, or names, each as `[name taken, name here]`, the default
 * as `default`. esbuild never prints an `export *` of another package: a
 * build starts from modules standing in for its entries, which re-export
 * by name, and it reads a star of another package past them off its
 * namespace.
 */
type Clause =
  | { kind: "loads" }
  | { kind: "names"; export: boolean; names: [string, string][] };

/** A name in an import clause, then what it is called here: an identifier, or a string. */
const namePair =
  /(?<name>"(?:[^"\\]|\\.)*"|[\w$\u0080-￿]+)(?:\s+as\s+(?<local>"(?:[^"\\]|\\.)*"|[\w$\u0080-￿]+))?/gu;

/** `import d, * as n from` and `export * as n from`: the default, if any, and the namespace's name. */
const namespaceClause =
  /^(?<statement>import|export)\s*(?:(?<defaulted>"(?:[^"\\]|\\.)*"|[\w$\u0080-￿]+)\s*,\s*)?\*\s*as\s*(?<local>"(?:[^"\\]|\\.)*"|[\w$\u0080-￿]+)\s*from/u;

/** `import d, { … } from`, `import d from`, `export { … } from`: the default, if any, and the list. */
const namedClause =
  /^(?<statement>import|export)\s*(?:(?<defaulted>[\w$\u0080-￿]+)\s*,?\s*)?(?:\{(?<list>[\s\S]*)\})?\s*from/u;

/** A name token's text: a string's value, or the identifier itself. */
const tokenText = (token: string): string =>
  token.startsWith('"') ? String(JSON.parse(token)) : token;

const clauseOf = (text: string): Clause | undefined => {
  if (/^import\s*["']/u.test(text)) {
    return { kind: "loads" };
  }
  const starAs = namespaceClause.exec(text);
  if (starAs !== null) {
    const [, statement = "", defaulted, local = ""] = starAs;
    return {
      kind: "names",
      export: statement === "export",
      names: [
        ...(defaulted === undefined
          ? []
          : [["default", tokenText(defaulted)] satisfies [string, string]]),
        [wholeEntry, tokenText(local)],
      ],
    };
  }
  const named = namedClause.exec(text);
  if (named === null) {
    return undefined;
  }
  const [, statement = "", defaulted, list = ""] = named;
  return {
    kind: "names",
    export: statement === "export",
    names: [
      ...(defaulted === undefined
        ? []
        : [["default", defaulted] satisfies [string, string]]),
      ...[...list.matchAll(namePair)].map(
        ([, name = "", local]): [string, string] => [
          tokenText(name),
          tokenText(local ?? name),
        ]
      ),
    ],
  };
};

/** Why package `name`'s build can't be used: one of its files imports `specifier` in a way that can't be pointed at that package's build. */
const unpointable = (name: string, specifier: string): string =>
  `${name} imports ${specifier} in a way a package's build can't follow.`;

/** Another package's specifier as a built file imports it (`nodeMark`, `starMark`), and how. */
const unmarked = (
  marked: string
): { specifier: string; how: "plain" | "node" | "star" } => {
  if (marked.startsWith(nodeMark)) {
    return { specifier: marked.slice(nodeMark.length), how: "node" };
  }
  return marked.startsWith(starMark)
    ? { specifier: marked.slice(starMark.length), how: "star" }
    : { specifier: marked, how: "plain" };
};

const utf8Bytes = new TextEncoder();

/**
 * What names of a package's build start with that stand for an entry's
 * name other than the name itself (`packageExportName`).
 */
const qualifiedMark = "$$";

/**
 * The name `name` of entry `entry` has in its package's build: a name of
 * the root entry as it is, unless it starts with `qualifiedMark`; any
 * other as the mark, the entry's subpath in hex (none for the root), `$`
 * and the name. No two entries' names meet where they share a module
 * (`packageFileOf`), whatever names they export: a qualified name's
 * third character is a hex digit for a subpath, `$` for the root, and a
 * root name as it is never starts with the mark. An identifier's
 * characters, as esbuild takes a name through any module as one.
 */
export const packageExportName = (entry: string, name: string): string => {
  const subpath = entry.slice(entryPackage(entry).length + 1);
  if (subpath === "" && !name.startsWith(qualifiedMark)) {
    return name;
  }
  const hex = [...utf8Bytes.encode(subpath)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${qualifiedMark}${hex}$${name}`;
};

/** The name a module standing in for an entry exports name `name`, as taken, by. */
const givenAs = (name: string): string =>
  isMaybe(name) ? exportedAs(name) : name;

/**
 * The module a build starts from for `entries` (each with what it gives
 * of what is taken, `Start.gives`, and whether it is taken for what it
 * does as it loads): each name re-exported from the module standing in
 * for its entry under its name in the package's build
 * (`packageExportName`), each entry run in its order.
 */
const startModuleOf = (
  entries: readonly (readonly [string, readonly string[], boolean])[]
): string =>
  entries
    .flatMap(([entry, gives, loads]) => [
      ...(loads ? [`import ${quoted(entry)};`] : []),
      ...[
        ...new Set(gives.filter((name) => name !== entryLoads).map(givenAs)),
      ].map(
        (name) =>
          `export { ${quoted(name)} as ${quoted(packageExportName(entry, name))} } from ${quoted(entry)};`
      ),
    ])
    .join("\n");

/** What a module Node runs as an ES module takes as name `name`. */
const asNode = (name: string): string => {
  if (name === "default") {
    return nodeDefault;
  }
  return name === wholeEntry ? nodeWhole : name;
};

/**
 * What built file `code` reads off the namespace its import statement
 * (`clause`, from `start` to `end`) takes of another package, where it
 * only ever reads names off it (`ns.Color`, as esbuild prints a package's
 * `import * as THREE from "three"`): those names, each as one that may
 * not be there, as a namespace has what there is. A bundle of both
 * packages would leave the rest out the same way. Undefined where any use
 * of it does more (passes it on, spreads it, indexes it, or, in a module
 * Node runs as an ES module, reads its `default`): the whole namespace is
 * taken then. A name read off another binding of the same name only adds
 * a name that may not be there.
 */
const namespaceRead = (
  code: string,
  start: number,
  end: number,
  clause: { names: [string, string][] },
  how: "plain" | "node" | "star"
): { local: string; names: string[]; defaulted?: string } | undefined => {
  const local = clause.names.find(([name]) => name === wholeEntry)?.[1];
  const others = clause.names.filter(
    ([name]) => name !== wholeEntry && name !== "default"
  );
  if (local === undefined || others.length > 0 || how === "star") {
    return undefined;
  }
  const rest = `${code.slice(0, start)};${code.slice(end)}`;
  const names = new Set<string>();
  const uses = new RegExp(
    `(?<![\\w$.\\u0080-\\uffff])${local.replaceAll("$", "\\$")}(?![\\w$\\u0080-\\uffff])`,
    "gu"
  );
  for (const use of rest.matchAll(uses)) {
    const name = /^\??\.(?<name>[A-Za-z_$][\w$]*)/u.exec(
      rest.slice(use.index + local.length)
    )?.groups?.name;
    if (
      name === undefined ||
      name.startsWith(qualifiedMark) ||
      (how === "node" && name === "default")
    ) {
      return undefined;
    }
    names.add(name);
  }
  const defaulted = clause.names.find(([name]) => name === "default")?.[1];
  return {
    local,
    names: [...names].toSorted(),
    ...(defaulted === undefined ? {} : { defaulted }),
  };
};

/** Whether a built file's import of `specifier` stays as it is: its own files', or, in a page, the kit's React. */
const isKept = (specifier: string, target: PackageTarget): boolean =>
  specifier.startsWith(".") ||
  (target === "browser" && kitPeers.includes(specifier));

/**
 * Built file `code` of package `own`, its imports of other packages
 * pointed at their entries' files (`files`, by specifier), each by name,
 * a default or namespace a module Node runs as an ES module takes as
 * such (`nodeDefault`, `nodeWhole`), a name re-exported through an
 * `export *` as one that may not be there (`maybe`); its CommonJS
 * `require()`s of them (`required`, by specifier) given a `require` of
 * its own that calls each entry's `requireName` as it is called; and
 * what it takes of each, added to `taken` (by package key, then entry).
 * React's own modules in a page stay as they are, for the page build to
 * point at the kit's.
 */
const pointedAtPackages = (
  code: string,
  own: LockedPackage,
  files: ReadonlyMap<string, string>,
  required: readonly string[],
  target: PackageTarget,
  taken: Map<string, Map<string, Set<string>>>
): string => {
  const take = (specifier: string, names: readonly string[]): string => {
    const name = entryPackage(specifier);
    const key = `${name}@${own.dependencies[name]}`;
    const file = files.get(specifier);
    if (file === undefined) {
      throw new RefusedError(
        `${own.name} imports ${specifier}, which it doesn't depend on in the lock.`
      );
    }
    const entries = taken.get(key) ?? new Map<string, Set<string>>();
    taken.set(key, entries);
    const given = entries.get(specifier) ?? new Set<string>();
    entries.set(specifier, given);
    for (const each of names) {
      given.add(each);
    }
    return `./${file}`;
  };
  let out = "";
  let at = 0;
  for (const site of parseModule(code)[0]) {
    const marked = site.specifier;
    if (typeof marked === "string" && !isKept(marked, target)) {
      const { specifier, how } = unmarked(marked);
      let replaced: string;
      if (site.type === "dynamic") {
        const whole = how === "node" ? nodeWhole : wholeEntry;
        replaced = `import(${quoted(take(specifier, [whole]))}).then((m)=>m[${quoted(packageExportName(specifier, whole))}])`;
      } else {
        const clause = clauseOf(code.slice(site.importStart, site.importEnd));
        if (clause === undefined) {
          throw new RefusedError(unpointable(own.name, specifier));
        }
        // Names read off a namespace are its root entry's own, as only
        // they are named as they are in the package's build.
        const read =
          clause.kind === "names" &&
          !clause.export &&
          entryPackage(specifier) === specifier
            ? namespaceRead(code, site.importStart, site.importEnd, clause, how)
            : undefined;
        if (clause.kind === "loads") {
          replaced = `import${quoted(take(specifier, [entryLoads]))}`;
        } else if (read === undefined) {
          const names = clause.names.map(([name, local]): [string, string] => [
            how === "node" ? asNode(name) : name,
            local,
          ]);
          const file = take(
            specifier,
            names.map(([name]) => (how === "star" ? maybeName(name) : name))
          );
          replaced = `${clause.export ? "export" : "import"}{${names
            .map(
              ([name, local]) =>
                `${quoted(packageExportName(specifier, name))} as ${clause.export ? quoted(local) : local}`
            )
            .join(",")}}from${quoted(file)}`;
        } else {
          const file = quoted(
            take(specifier, [
              entryLoads,
              ...read.names.map((name) => maybeName(name)),
              ...(read.defaulted === undefined ? [] : ["default"]),
            ])
          );
          replaced = `import*as ${read.local} from${file}${
            read.defaulted === undefined
              ? ""
              : `;import{"default" as ${read.defaulted}}from${file}`
          }`;
        }
      }
      out += code.slice(at, site.importStart) + replaced;
      at = site.importEnd;
    }
  }
  out += code.slice(at);
  // esbuild's helper for a `require()` it can't bundle reads a `require`
  // in scope, which this module gives (as esm.sh does): each package it
  // requires as that package's entry says CommonJS sees it, run as it is
  // called.
  if (required.length === 0 || !out.includes("Dynamic require of")) {
    return out;
  }
  const imports = required.map(
    (specifier, index) =>
      `import{${quoted(packageExportName(specifier, requireName))} as __required${index}}from${quoted(take(specifier, [requireName]))};`
  );
  const cases = required.map(
    (specifier, index) =>
      `case ${quoted(specifier)}:return __required${index}();`
  );
  return `${imports.join("")}var require=(name)=>{switch(name){${cases.join("")}}throw new Error("Cannot find module "+name)};${out}`;
};

/**
 * The module of entry `entry` the App's code imports (`names`, what it
 * takes of it), re-exporting those names from the file that holds it
 * (`file`) that it exports (`given`, by `packageExportName`), and running
 * it where the App imports it for what it does as it loads. A name the file doesn't export is left out: the
 * compiler refuses the App's import of it.
 */
const appModuleOf = (
  entry: string,
  names: readonly string[],
  file: string,
  given: ReadonlySet<string>
): string => {
  const from = quoted(`./${file}`);
  const pairs = names
    .filter((name) => given.has(packageExportName(entry, name)))
    .toSorted()
    .map(
      (name) => `${quoted(packageExportName(entry, name))} as ${quoted(name)}`
    );
  return [
    ...(names.includes(entryLoads) ? [`import ${from};`] : []),
    `export { ${pairs.join(", ")} } from ${from};`,
  ].join("\n");
};

/**
 * The name an esbuild message says a module doesn't export, if it says
 * so: none does (`No matching export in "…" for import "…"`), or two
 * `export *` give it from different modules, which makes it none
 * (`Ambiguous import "…" has multiple matching exports`).
 */
const unexported = (text: string): string | undefined =>
  /^(?:No matching export in "[^"]*" for import|Ambiguous import) "(?<name>[^"]*)"/u.exec(
    text
  )?.groups?.name;

/** Why `entry` isn't built: it lacks `names`, which a package that uses it imports. */
const lacksFor = (entry: string, names: readonly string[]): string[] =>
  names.map(
    (name) =>
      `${entry} doesn't export "${name}", which a package that uses it imports.`
  );

/**
 * One package version's stored code as a build reads it: its index once
 * the build first reaches it (`packages`), each file as esbuild asks for
 * it (`readFile`), checked against what was stored. What storage read
 * back other than stored (`corrupt`) or couldn't answer (`unanswered`) is
 * kept for the answer.
 */
const storedCodeOf = (
  key: string,
  stored: Readonly<Record<string, StoredPackage>>,
  read: StoredRead
) => {
  const corrupt = new Set<string>();
  const failed: { error?: unknown } = {};
  const answered = async <Answer>(
    reading: () => Promise<Answer>
  ): Promise<Answer | undefined> => {
    try {
      return await reading();
    } catch (error) {
      if (error instanceof CorruptError) {
        corrupt.add(key);
      } else if (!("error" in failed)) {
        failed.error = error;
      }
      return undefined;
    }
  };
  const inPlace = readPlaces(
    packageLimits.buildReads,
    packageLimits.buildReadBytes
  );
  const where = Object.hasOwn(stored, key) ? stored[key] : undefined;
  /** Its index, or undefined where it isn't stored or reads back other than stored. */
  const indexOf = async (): Promise<Unpacked | undefined> =>
    where === undefined
      ? undefined
      : await inPlace(where.length + where.size, async () => {
          const bytes = await answered(
            async () => await storedIndexBytes(read, key, where)
          );
          let found: Unpacked | undefined;
          try {
            found =
              bytes === undefined
                ? undefined
                : unpackedOf(storedIndex(key, bytes, where.size));
          } catch (error) {
            if (!(error instanceof CorruptError)) {
              throw error;
            }
            corrupt.add(key);
          }
          return found;
        });
  let reaching: Promise<Unpacked | undefined> | undefined;
  let index: { pkg: Unpacked | undefined } | undefined;
  const packages: Packages = {
    get: (at) => {
      if (at === key && index === undefined) {
        throw new IndexWantedError(at);
      }
      return at === key ? index?.pkg : undefined;
    },
    reach: async () => {
      reaching ??= indexOf();
      index = { pkg: await reaching };
    },
  };
  const reading = new Set<Promise<unknown>>();
  const readFile = async (at: Located): Promise<Uint8Array | undefined> => {
    const underWay = (async () => {
      await packages.reach(at.key);
      const file = packages.get(at.key)?.files.get(at.file);
      return file === undefined || file[2] < 0
        ? undefined
        : await inPlace(
            file[3] + file[1],
            async () =>
              await answered(async () => await storedFile(read, key, file))
          );
    })();
    reading.add(underWay);
    try {
      return await underWay;
    } finally {
      reading.delete(underWay);
    }
  };
  /** Waits for every read under way, then says why nothing built is answered, if so. */
  const settled = async (): Promise<PackageBuildAnswer | undefined> => {
    while (reading.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- until every read under way is done
      await Promise.all(reading);
    }
    if ("error" in failed) {
      throw failed.error;
    }
    return corrupt.size > 0 ? { ok: false, corrupt: [key] } : undefined;
  };
  return { packages, readFile, settled, broken: () => corrupt.size > 0 };
};

/** `messages` about an esbuild message's `location`, or a refusal's, for `error`; anything else is thrown on. */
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

/** `pairs` sorted by their first item. */
const byKey = <Value>(
  pairs: Iterable<readonly [string, Value]>
): [string, Value][] =>
  [...pairs]
    .map(([at, value]): [string, Value] => [at, value])
    .toSorted(([a], [b]) => (a < b ? -1 : 1));

/** The name an import of `name`, as taken, reads in the entry itself. */
const readAs = (name: string): string =>
  name === nodeDefault ? "default" : exportedAs(name);

/** `name`, as taken, as a person reads it in a refusal. */
const shownAs = (name: string): string =>
  name === nodeWhole ? wholeEntry : readAs(name);

/**
 * The names taken of an entry, once each: a name taken through an
 * `export *` (`maybe`) is left out where it is also taken by name, which
 * holds it to being there.
 */
const takenOnce = (names: readonly string[]): Set<string> =>
  new Set(
    names.filter((name) => !isMaybe(name) || !names.includes(exportedAs(name)))
  );

/**
 * What a failed build of the package says to change, by its `messages`,
 * if they are all about the modules standing in for its entries
 * (`starts`), and the entries to start again: one that traced its names
 * is built `whole`, its names read off the entry itself; one built whole
 * that lacks a name has it left out where only the App takes it
 * (`byApp`), `absent` where a package takes it through an `export *`,
 * and is refused (`refusals`) where a package takes it by name.
 */
const afterFailure = (
  messages: readonly Pick<Message, "text" | "location">[],
  starts: Map<string, Start>,
  wanted: ReadonlyMap<string, Set<string>>,
  byApp: (entry: string, name: string) => boolean,
  refusals: Record<string, string[]>,
  absent: Map<string, Set<string>>,
  wholes: Set<string>
): string[] | undefined => {
  const again: string[] = [];
  const placed = new Set<Pick<Message, "text" | "location">>();
  for (const [entry, start] of starts) {
    // About the module standing in for it, or about a name it gives in
    // the module a build starts from, which esbuild says where that
    // module re-exports it.
    const startsFrom = start.free
      ? "start:\0package"
      : `start:\0entry\0${entry}`;
    const said = messages.filter(
      ({ text, location }) =>
        location?.file === `facade:${entry}` ||
        (location?.file === startsFrom &&
          start.gives.map(givenAs).includes(unexported(text) ?? "\0"))
    );
    const lacking = said.flatMap(({ text }) => {
      const name = unexported(text);
      return name === undefined ? [] : [name];
    });
    for (const one of said) {
      placed.add(one);
    }
    if (said.length === 0) {
      continue;
    }
    if (!start.whole) {
      wholes.add(entry);
      again.push(entry);
      continue;
    }
    const given = wanted.get(entry) ?? new Set<string>();
    const lacks = [...given].filter(
      (name) => !isHow(name) && lacking.includes(readAs(name))
    );
    const needed = lacks.filter(
      (name) => !isMaybe(name) && !byApp(entry, name)
    );
    if (lacking.length < said.length) {
      return undefined;
    }
    if (needed.length > 0) {
      refusals[entry] = lacksFor(entry, needed.map(shownAs));
      starts.delete(entry);
      continue;
    }
    const blanks = absent.get(entry) ?? new Set<string>();
    absent.set(entry, blanks);
    for (const name of lacks) {
      if (isMaybe(name)) {
        blanks.add(exportedAs(name));
      } else {
        given.delete(name);
      }
    }
    again.push(entry);
  }
  return placed.size === messages.length && placed.size > 0 ? again : undefined;
};

/**
 * The most esbuild builds one package's build runs: its first; again with
 * the modules standing in for its entries rebuilt whole, then with the
 * names those lack dealt with (`afterFailure`); and once more without the
 * entries a failure is traced to. Every one within the one call.
 */
const maxAttempts = 4;

/**
 * Refuses the entries of `starts` a failure (`messages`) is about
 * (`failing`, each with what was said of it), or all of them where it
 * names none or every one: each by `refusalOf`, given what was said of
 * it, or nothing where the package is past the limits only with all its
 * entries together, as it is then too large to use whatever is taken of
 * each.
 */
const refuseAfter = (
  failing: ReadonlyMap<string, Pick<Message, "text" | "location">[]>,
  messages: readonly Pick<Message, "text" | "location">[],
  starts: Map<string, Start>,
  refusals: Record<string, string[]>,
  refusalOf: (
    entry: string,
    said: readonly Pick<Message, "text">[] | undefined
  ) => string[]
): void => {
  const all = failing.size === 0 || failing.size === starts.size;
  const jointly =
    failing.size === 0 &&
    starts.size > 1 &&
    messages.some(({ text }) => text === pastLimits);
  for (const entry of all ? [...starts.keys()] : failing.keys()) {
    refusals[entry] = refusalOf(
      entry,
      jointly ? undefined : (failing.get(entry) ?? messages)
    );
    starts.delete(entry);
  }
};

/**
 * Gives each entry of `starts` that shares its package's one module but
 * reaches a module with side effects (`reachesEffects`, one its package's
 * `sideEffects` lists) a module of its own: whether any was.
 */
const untied = (
  starts: Map<string, Start>,
  reachesEffects: (entry: string) => boolean
): boolean => {
  const tied = [...starts].filter(
    ([entry, start]) => start.free && reachesEffects(entry)
  );
  for (const [entry, start] of tied) {
    starts.set(entry, { ...start, free: false });
  }
  return tied.length > 0;
};

/**
 * The most entries a package's build past the limits builds each alone,
 * once, to tell which are past them on their own: more are refused
 * together, as one build past them. Each such build is no larger than
 * the one that failed, all within the one call.
 */
const maxAlone = 3;

/**
 * The file of entry `entry`, refused (`why`), that another package's
 * `require()` of it calls: it fails as Node's does for a module that
 * isn't there (`MODULE_NOT_FOUND`), saying why, when called.
 */
const unbuiltRequire = (entry: string, why: readonly string[]): string =>
  `function unbuilt() { throw Object.assign(new Error(${quoted(`Cannot find module '${entry}': ${why.join(" ")}`)}), { code: "MODULE_NOT_FOUND" }); }\nexport { unbuilt as ${quoted(packageExportName(entry, requireName))} };`;

/**
 * The answer of package `own`'s build that made `output`: its files, each
 * import of another package pointed at that package's entry's file
 * (`pointedAtPackages`), and what it takes of each; the module of each
 * entry the App imports (`appModuleOf`, on its file, `files`); and why
 * each entry that isn't built isn't (`refusals`). A file that imports
 * what a build can't point refuses every entry built.
 */
const answerOf = async (
  own: LockedPackage,
  target: PackageTarget,
  output: readonly { path: string; text: string }[],
  required: readonly string[],
  starts: ReadonlyMap<string, Start>,
  holders: ReadonlyMap<string, string>,
  files: ReadonlyMap<string, string>,
  wanted: ReadonlyMap<string, ReadonlySet<string>>,
  app: PackageImports,
  byApp: (entry: string, name: string) => boolean,
  refusals: Record<string, string[]>
): Promise<PackageBuildAnswer> => {
  const specifiers = new Set(required);
  for (const { text } of output) {
    for (const { specifier } of parseModule(text)[0]) {
      if (typeof specifier === "string" && !isKept(specifier, target)) {
        specifiers.add(unmarked(specifier).specifier);
      }
    }
  }
  const theirs = new Map(
    await Promise.all(
      [...specifiers].flatMap((specifier) => {
        const name = entryPackage(specifier);
        const version = Object.hasOwn(own.dependencies, name)
          ? own.dependencies[name]
          : undefined;
        return version === undefined
          ? []
          : [
              (async (): Promise<[string, string]> => [
                specifier,
                await entryFileOf(`${name}@${version}`, specifier),
              ])(),
            ];
      })
    )
  );
  const imports = new Map<string, Map<string, Set<string>>>();
  const chunks: Record<string, string> = {};
  try {
    for (const { path, text } of output) {
      chunks[path] = pointedAtPackages(
        text,
        own,
        theirs,
        required,
        target,
        imports
      );
    }
  } catch (error) {
    if (!(error instanceof RefusedError)) {
      throw error;
    }
    for (const entry of starts.keys()) {
      refusals[entry] = [error.message];
    }
    return {
      ok: true,
      modules: {},
      chunks: {},
      aliases: {},
      refused: Object.fromEntries(byKey(Object.entries(refusals))),
      imports: {},
    };
  }
  // An entry refused where only other packages' `require()`s take it:
  // a file whose require fails as it is called, as a module that isn't
  // installed does, so a require inside a `try` falls back as in Node.
  const unbuilt = new Set<string>();
  for (const [entry, why] of Object.entries(refusals)) {
    const file = files.get(entry);
    const names = [...(wanted.get(entry) ?? [])];
    if (
      file !== undefined &&
      names.length > 0 &&
      names.every((name) => name === requireName)
    ) {
      chunks[file] = unbuiltRequire(entry, why);
      unbuilt.add(entry);
    }
  }
  const modules = byKey(
    Object.keys(app).map((entry) => [entry, entry] as const)
  )
    .filter(([entry]) => starts.has(entry))
    .flatMap(([entry]): [string, string][] => {
      const file = holders.get(entry);
      if (file === undefined) {
        return [];
      }
      const given = new Set(
        parseModule(chunks[file] ?? "")[1].flatMap((each) =>
          each.type === "reexport-all" ? [] : [each.name]
        )
      );
      return [
        [
          entry,
          appModuleOf(
            entry,
            [...(wanted.get(entry) ?? [])].filter((name) => byApp(entry, name)),
            file,
            given
          ),
        ],
      ];
    });
  return {
    ok: true,
    modules: Object.fromEntries(modules),
    chunks,
    // Each entry file another package's files import that its package's
    // one module holds.
    aliases: Object.fromEntries(
      byKey(
        [...holders].flatMap(([entry, holder]): [string, string][] => {
          const file = files.get(entry);
          return file === undefined || file === holder ? [] : [[file, holder]];
        })
      )
    ),
    refused: Object.fromEntries(
      byKey(Object.entries(refusals)).filter(([entry]) => !unbuilt.has(entry))
    ),
    imports: Object.fromEntries(
      byKey(imports).map(([at, entries]) => [
        at,
        Object.fromEntries(
          byKey(entries).map(([entry, names]) => [entry, [...names].toSorted()])
        ),
      ])
    ),
  };
};

/**
 * Builds package version `key` of approved `lock` for `target`, each of
 * its entries the App or another package imports down to what they take
 * of it (`taken`; `app`, what the App's own code takes), from the
 * package as stored, reading only the files it loads, into one ES module
 * per entry (`entryFileOf`, the same file in every build of it) and the
 * chunks they share or load as they run, as esm.sh builds each package
 * with `?exports=`: the code its entries share is in a chunk once, so a
 * package's state (a React context, a registry) is the same whichever
 * entry reaches it, and an entry runs only where something imports it,
 * in the order the imports say.
 *
 * Every other package it imports is left to that package's own build,
 * the import pointed at its entry's file (`pointedAtPackages`), so a
 * build loads one package and the memory it takes is that package's,
 * never the set the App uses. What it takes of each is answered
 * (`imports`), for the caller to build that package down to it. In a
 * page, React and React DOM are the kit's, never built.
 *
 * Answered too: each entry the App imports as a module of its own
 * (`modules`), re-exporting what the App takes from the entry's file;
 * and why each entry that can't be built isn't (`refused`): one that
 * can't run here (a page's chart in an isolate), takes a name a package
 * needs that it doesn't export, or a package past what a build loads
 * (`packageLimits`). A failure is traced to the entries whose modules it
 * is about, which are refused, and the rest built again, once; one that
 * can't be traced, and the package past what a build loads, refuse every
 * entry: its build is one.
 */
export const buildPackage = async (
  lock: GraspLock,
  stored: Readonly<Record<string, StoredPackage>>,
  read: StoredRead,
  target: PackageTarget,
  key: string,
  taken: PackageImports,
  app: PackageImports,
  wasmModule: WebAssembly.Module
): Promise<PackageBuildAnswer> => {
  const own = Object.hasOwn(lock.packages, key)
    ? lock.packages[key]
    : undefined;
  if (own === undefined) {
    throw new Error(`${key} isn't a package of the lock.`);
  }
  const build = await startedEsbuild(wasmModule);
  const { packages, readFile, settled, broken } = storedCodeOf(
    key,
    stored,
    read
  );
  const {
    plugin,
    resolve,
    specifierOf,
    elsewhereOf,
    facades,
    startModules,
    required,
    reaching,
    reachesEffects,
    resolving,
  } = lockPlugin(lock, own, packages, readFile, target);
  const resolveReading: ResolveReading = async (...args) =>
    await resolving(() => resolve(...args));
  const refusals: Record<string, string[]> = {};
  // What is taken of each entry, by name; and what the App's own code
  // takes, which alone may name what the entry doesn't export: the
  // compiler then refuses the App's import of it.
  const wanted = new Map(
    byKey(Object.entries(taken)).map(([entry, names]) => [
      entry,
      takenOnce(names),
    ])
  );
  const byApp = (entry: string, name: string): boolean =>
    Object.hasOwn(app, entry) && (app[entry]?.includes(name) ?? false);
  const absent = new Map<string, Set<string>>();
  const wholes = new Set<string>();
  const starts = new Map<string, Start>();
  const refusalOf = (
    entry: string,
    messages: readonly Pick<Message, "text">[]
  ): string[] => {
    if (messages.some(({ text }) => text === pastFile)) {
      return [tooLargeSentence(own.name)];
    }
    return messages.some(({ text }) => text === pastLimits)
      ? [
          tooLarge(
            own.name,
            entry,
            [...(wanted.get(entry) ?? [])],
            starts.get(entry)
          ),
        ]
      : refusalsOf(messages);
  };
  /** Starts `entry`'s build, or refuses it: what it can't start from, or a name a package takes that it surely lacks. */
  const begin = async (entry: string): Promise<void> => {
    const names = wanted.get(entry) ?? new Set<string>();
    let found: Start;
    try {
      found = await startOf(
        entry,
        [...names],
        absent.get(entry) ?? new Set(),
        wholes.has(entry),
        resolveReading,
        { specifierOf, elsewhereOf },
        packages,
        readFile
      );
    } catch (error) {
      refusals[entry] = refusalOf(entry, failedWith(error));
      starts.delete(entry);
      return;
    }
    const missing = [...names].filter(
      (name) => !isHow(name) && !found.gives.includes(name)
    );
    const needed = missing.filter((name) => !byApp(entry, name));
    if (needed.length > 0) {
      refusals[entry] = lacksFor(entry, needed.map(shownAs));
      starts.delete(entry);
      return;
    }
    for (const name of missing) {
      names.delete(name);
    }
    starts.set(entry, found);
  };
  for (const entry of wanted.keys()) {
    // oxlint-disable-next-line no-await-in-loop -- one entry after another, each reading its own modules
    await begin(entry);
  }
  const files = new Map(
    await Promise.all(
      [...wanted.keys()].map(async (entry): Promise<[string, string]> => [
        entry,
        await entryFileOf(key, entry),
      ])
    )
  );
  const shared = await packageFileOf(key);
  const chunkNames = `${await packageChunkNameOf(key)}[hash]`;
  /** The file that holds `entry`'s names: its package's one module where it is free of side effects, else its own. */
  const holderOf = (entry: string): string =>
    starts.get(entry)?.free === true ? shared : (files.get(entry) ?? "");
  /** The package built from `only` of its entries, or what esbuild threw. */
  const attempt = async (
    only: ReadonlyMap<string, Start>
  ): Promise<{ path: string; text: string }[]> => {
    facades.clear();
    startModules.clear();
    const startsFrom = new Map<string, string>();
    const lines = (entry: string, { gives }: Start) =>
      [
        entry,
        gives,
        wanted.get(entry)?.has(entryLoads) === true || gives.length === 0,
      ] as const;
    const free = [...only].filter(([, start]) => start.free);
    if (free.length > 0) {
      startModules.set(
        "\0package",
        startModuleOf(free.map(([entry, start]) => lines(entry, start)))
      );
      startsFrom.set("\0package", shared);
    }
    for (const [entry, start] of only) {
      facades.set(entry, start.text);
      if (!start.free) {
        startModules.set(
          `\0entry\0${entry}`,
          startModuleOf([lines(entry, start)])
        );
        startsFrom.set(`\0entry\0${entry}`, files.get(entry) ?? "");
      }
    }
    const { outputFiles } = await build({
      entryPoints: [...startsFrom].map(([from, file]) => ({
        in: from,
        out: file.slice(0, -".js".length),
      })),
      bundle: true,
      splitting: true,
      outdir: "/",
      chunkNames,
      format: "esm",
      platform: "neutral",
      minify: true,
      write: false,
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [plugin],
    });
    return outputFiles.map(({ path, text }) => ({
      path: path.slice(path.lastIndexOf("/") + 1),
      text,
    }));
  };
  /**
   * The entries a failure (`messages`) is about, each with what it said
   * of them: those whose modules it is about (`reaching`); or, past the
   * limits, which no module is about, those that fail built alone, where
   * there are few enough to build each (`maxAlone`). None where it can't
   * tell.
   */
  const failingFor = async (
    messages: readonly Pick<Message, "text" | "location">[]
  ): Promise<Map<string, Pick<Message, "text" | "location">[]>> => {
    const failing = new Map<string, Pick<Message, "text" | "location">[]>();
    if (!messages.some(({ text }) => text === pastLimits)) {
      for (const entry of starts.keys()) {
        const reached = reaching(entry);
        const said = messages.filter(
          ({ location }) => location !== null && reached.has(location.file)
        );
        if (said.length > 0) {
          failing.set(entry, said);
        }
      }
      return failing;
    }
    if (starts.size > maxAlone) {
      return failing;
    }
    for (const [entry, start] of starts) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one entry after another, each its own build
        await attempt(new Map([[entry, start]]));
      } catch (error) {
        failing.set(entry, failedWith(error));
      }
    }
    return failing;
  };
  let output: { path: string; text: string }[] | undefined;
  let split = false;
  for (
    let attempts = 1;
    output === undefined && starts.size > 0 && !broken();
    attempts += 1
  ) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- built again only for what the last build said
      output = await attempt(starts);
      // An entry that shares its package's one module but reaches a
      // module with side effects gets a module of its own, built again
      // within the same count: that module then runs only where the entry
      // is imported.
      if (attempts < maxAttempts && untied(starts, reachesEffects)) {
        output = undefined;
      }
    } catch (error) {
      const messages = failedWith(error);
      const again =
        attempts < maxAttempts
          ? afterFailure(
              messages,
              starts,
              wanted,
              byApp,
              refusals,
              absent,
              wholes
            )
          : undefined;
      if (again === undefined) {
        // The entries it is about are refused, the rest built again,
        // once; where it can't tell, or the rest fail again, all are.
        const failing =
          split || attempts >= maxAttempts
            ? new Map<string, Pick<Message, "text" | "location">[]>()
            : // oxlint-disable-next-line no-await-in-loop -- once
              await failingFor(messages);
        split = true;
        refuseAfter(failing, messages, starts, refusals, (entry, said) =>
          said === undefined
            ? [tooLargeSentence(own.name)]
            : refusalOf(entry, said)
        );
      } else {
        for (const entry of again) {
          // oxlint-disable-next-line no-await-in-loop -- one entry after another, as above
          await begin(entry);
        }
      }
    }
  }
  const stopped = await settled();
  if (stopped !== undefined) {
    return stopped;
  }
  return await answerOf(
    own,
    target,
    output ?? [],
    [...required].toSorted(),
    starts,
    new Map([...starts.keys()].map((entry) => [entry, holderOf(entry)])),
    files,
    wanted,
    app,
    byApp,
    refusals
  );
};

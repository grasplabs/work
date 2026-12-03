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
  packageChunkPrefix,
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
  facades: Map<string, string>;
  packageModule: { text: string };
  required: ReadonlySet<string>;
  resolving: <Answer>(run: () => Answer) => Promise<Answer>;
} => {
  const conditions = conditionsOf[target];
  const resolving = resolvingIn(packages);
  // The package built: what its entries resolve to.
  const direct: Record<string, string> = { [built.name]: built.version };
  // The other packages' specifiers its CommonJS requires (`require()`),
  // which esbuild leaves to a `require` of the module's own.
  const required = new Set<string>();
  // The module a build starts from (`packageModuleOf`), set before each.
  const packageModule = { text: "" };
  const locatedIn = (at: Located): OnResolveResult =>
    located(at, packages.get(at.key)?.sideEffectFree(at.file) === true);
  // What the module standing in for an entry imports by the module itself,
  // past the entry's re-exports: a name no package's import can have.
  const standIns = new Map<string, Located>();
  const facades = new Map<string, string>();
  const specifierOf = (at: Located): string => {
    const specifier = `\0${at.key}/${at.file}`;
    standIns.set(specifier, at);
    return specifier;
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
  const elsewhere = (specifier: string, kind: ImportKind): OnResolveResult => {
    if (kind === "require-call") {
      required.add(specifier);
    }
    return { path: specifier, external: true };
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
      return elsewhere(specifier, kind);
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
      on.onResolve(
        { filter: anything },
        async ({ path, pluginData, kind, namespace }) =>
          await resolving(() => {
            // The module the build starts from (`packageModule`), which
            // imports each entry built.
            if (kind === "entry-point") {
              return { path, namespace: "package" };
            }
            // An entry: the module standing in for it, if one does.
            if (namespace === "package" && facades.has(path)) {
              return { path, namespace: "facade" };
            }
            const standIn =
              namespace === "facade" ? standIns.get(path) : undefined;
            if (standIn !== undefined) {
              return count(locatedIn(standIn));
            }
            // The entry itself, or what the module standing in for it
            // imports: the package built.
            if (namespace === "package" || namespace === "facade") {
              return count(resolve(path, undefined, kind));
            }
            const from = isLocated(pluginData) ? pluginData : undefined;
            return from === undefined
              ? refused(`Nothing imports ${path}.`)
              : count(resolve(path, from, kind));
          })
      );
      on.onLoad({ filter: anything, namespace: "package" }, () => ({
        contents: packageModule.text,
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
    facades,
    packageModule,
    required,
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
 * What another package's `require()` takes of an entry, by name in its
 * package's module (`packageExportName`): a CommonJS entry's
 * `module.exports`, or an ES module entry's namespace as CommonJS reads
 * one (`__esModule`). An identifier, as esbuild re-exports names through
 * modules as identifiers, that no package is known to export.
 */
const requireName = "$require$";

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
    (name) =>
      name !== "default" &&
      name !== wholeEntry &&
      name !== entryLoads &&
      name !== requireName
  );
  return [
    `const entry = require(${quoted(entry)});`,
    ...(names.includes(requireName)
      ? [`export { entry as ${quoted(requireName)} };`]
      : []),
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
): Promise<{ text: string; gives: string[] }> => {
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
  const gives: string[] = [];
  const lines = names.flatMap((name, at) => {
    if (name === entryLoads) {
      return [`import ${quoted(entry)};`];
    }
    const origin = origins[at];
    if (origin === null || origin === undefined) {
      return [];
    }
    gives.push(name);
    // Ambiguous, or not known for sure: never guessed, but left to the
    // bundler, from the entry itself, whose answer stands.
    return [
      typeof origin === "object" && origin.passes && origin.passedFree
        ? `export { ${quoted(origin.name)} as ${quoted(name)} } from ${quoted(specifierOf(origin.at))};`
        : `export { ${quoted(name)} } from ${quoted(entry)};`,
    ];
  });
  return { text: lines.join("\n"), gives };
};

/**
 * What a build of an entry starts from: the module standing in for it
 * (`facade`), if one does, by name for an ES module entry (`narrowed`,
 * the names it exports in `gives`), or for a CommonJS one
 * (`commonJs`); else the entry itself.
 */
interface Start {
  facade?: string;
  narrowed: boolean;
  commonJs: boolean;
  gives?: readonly string[];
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
        ...(await moduleFacade(
          entry,
          names,
          read.located,
          resolve,
          specifierOf,
          packages,
          readFile
        ).then(({ text, gives }) => ({ facade: text, gives }))),
        narrowed: true,
        commonJs: false,
      };
};

/**
 * Why `entry`, of package `name`, isn't built past `packageLimits`, by
 * what is taken of it (`names`): taken whole, it is to take names
 * instead; else the package is too large to use (`tooLargeSentence`).
 */
const tooLarge = (
  name: string,
  entry: string,
  names: readonly string[]
): string =>
  names.includes(wholeEntry)
    ? `${entry}, taken whole, reaches more than ${packageLimits.buildModules} modules or ${megabytes(packageLimits.buildBytes)} of code, more than a build holds: import the names you use from it rather than the whole package (import { a, b } from, never import * as, export * or import()).`
    : tooLargeSentence(name);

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

/** A short tag of `text`, the same every time: its djb2 hash, in base 36. */
const tagOf = (text: string): string => {
  let hash = 5381;
  for (const unit of text) {
    hash = (hash * 33 + (unit.codePointAt(0) ?? 0)) % 2 ** 32;
  }
  return hash.toString(36);
};

/**
 * The name `name` of entry `entry` has in its package's one module: a
 * name of the root entry as it is, one of a subpath (`date-fns/format`)
 * behind a tag of the subpath, so no two entries' names meet. A tag and
 * `$` keep it a name esbuild can take through any module, as an
 * identifier.
 */
export const packageExportName = (entry: string, name: string): string => {
  const subpath = entry.slice(entryPackage(entry).length + 1);
  return subpath === "" ? name : `$${tagOf(subpath)}$${name}`;
};

/** What a CommonJS `require()` of an ES module reads: its names, live, and `__esModule`, as esbuild's interop gives. */
const commonJsOfSource =
  'const commonJsOf = (namespace) => { const exports = Object.defineProperty({}, "__esModule", { value: true }); for (const name of Object.keys(namespace)) Object.defineProperty(exports, name, { enumerable: true, get: () => namespace[name] }); return exports; };';

/** What the module a package build starts from is loaded as. */
const packageStart = "package";

/**
 * The module a package build starts from (`packageStart`): each entry
 * taken (`taken`, the names of each) from the module standing in for it
 * (`starts`), each name under its name in the package's module
 * (`packageExportName`): each name by name; the whole (`*`) as the
 * namespace, or a CommonJS entry's stand-in for one; what a `require()`
 * takes (`requireName`); and the entry run where it is taken for what it
 * does as it loads (`entryLoads`).
 */
const packageModuleOf = (
  taken: ReadonlyMap<string, ReadonlySet<string>>,
  starts: ReadonlyMap<string, Start>
): string => {
  const lines: string[] = [];
  let interop = false;
  let at = 0;
  for (const [entry, names] of taken) {
    const start = starts.get(entry);
    if (start !== undefined) {
      const from = quoted(entry);
      const as = (name: string): string =>
        quoted(packageExportName(entry, name));
      for (const name of [...names].toSorted()) {
        if (name === entryLoads) {
          lines.push(`import ${from};`);
        } else if (name === wholeEntry) {
          lines.push(
            start.commonJs
              ? `export { ${quoted(wholeEntry)} as ${as(wholeEntry)} } from ${from};`
              : `export * as ${as(wholeEntry)} from ${from};`
          );
        } else if (name === requireName && start.commonJs) {
          lines.push(
            `export { ${quoted(requireName)} as ${as(requireName)} } from ${from};`
          );
        } else if (name === requireName) {
          at += 1;
          interop = true;
          lines.push(
            `import * as required${at} from ${from};`,
            `const commonJs${at} = commonJsOf(required${at});`,
            `export { commonJs${at} as ${as(requireName)} };`
          );
        } else {
          lines.push(`export { ${quoted(name)} as ${as(name)} } from ${from};`);
        }
      }
    }
  }
  return [...(interop ? [commonJsOfSource] : []), ...lines].join("\n");
};

/**
 * What one import statement of another package in a built file takes
 * (`text`, as esbuild prints it): nothing but what it does as it loads,
 * everything (`export *`), its namespace, or names, each as
 * `[name taken, name here]`, the default as `default`.
 */
type Clause =
  | { kind: "loads" }
  | { kind: "all" }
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
  if (/^export\s*\*\s*from/u.test(text)) {
    return { kind: "all" };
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

/** Why package `name` can't be built: its code re-exports all of `specifier`, whose names a build can't follow. */
const reexportsAll = (name: string, specifier: string): string =>
  `${name} re-exports everything of ${specifier}, which a package's build can't follow.`;

/**
 * Built file `code` of package `own`, its imports of other packages
 * pointed at their builds' modules (`files`, by package key), each name
 * as that module exports it (`packageExportName`), its CommonJS
 * `require()`s of them (`required`, by specifier) given a `require` of
 * its own that reads `requireName`; and what it takes of each, added to
 * `taken` (by package key, then entry). React's own modules in a page
 * stay as they are, for the page build to point at the kit's.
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
    const version = Object.hasOwn(own.dependencies, name)
      ? own.dependencies[name]
      : undefined;
    const key = `${name}@${version}`;
    const file = files.get(key);
    if (version === undefined || file === undefined) {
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
  const kept = (specifier: string): boolean =>
    specifier.startsWith(".") ||
    (target === "browser" && kitPeers.includes(specifier));
  let out = "";
  let at = 0;
  for (const site of parseModule(code)[0]) {
    const { specifier } = site;
    if (typeof specifier === "string" && !kept(specifier)) {
      let replaced: string;
      if (site.type === "dynamic") {
        replaced = `import(${quoted(take(specifier, [wholeEntry]))}).then((m)=>m[${quoted(packageExportName(specifier, wholeEntry))}])`;
      } else {
        const clause = clauseOf(code.slice(site.importStart, site.importEnd));
        if (clause === undefined || clause.kind === "all") {
          throw new RefusedError(reexportsAll(own.name, specifier));
        }
        if (clause.kind === "loads") {
          replaced = `import${quoted(take(specifier, [entryLoads]))}`;
        } else {
          const file = take(
            specifier,
            clause.names.map(([name]) => name)
          );
          replaced = `${clause.export ? "export" : "import"}{${clause.names
            .map(
              ([name, local]) =>
                `${quoted(packageExportName(specifier, name))} as ${clause.export ? quoted(local) : local}`
            )
            .join(",")}}from${quoted(file)}`;
        }
      }
      out += code.slice(at, site.importStart) + replaced;
      at = site.importEnd;
    }
  }
  out += code.slice(at);
  // esbuild's helper for a `require()` it can't bundle reads a `require`
  // in scope, which this module gives (as esm.sh does): each package it
  // requires as that package's module says CommonJS sees it.
  if (required.length === 0 || !out.includes("Dynamic require of")) {
    return out;
  }
  const imports = required.map(
    (specifier, index) =>
      `import{${quoted(packageExportName(specifier, requireName))} as __required${index}}from${quoted(take(specifier, [requireName]))};`
  );
  const cases = required.map(
    (specifier, index) => `case ${quoted(specifier)}:return __required${index};`
  );
  return `${imports.join("")}var require=(name)=>{switch(name){${cases.join("")}}throw new Error("Cannot find module "+name)};${out}`;
};

/**
 * The module of entry `entry` the App's code imports (`names`, what it
 * takes of it), pointing at the names its package's module (`file`)
 * exports of it (`given`): each by the name the App takes it by, and
 * the module run where the App takes it for what it does as it loads. A
 * name the package's module doesn't export is left out: the compiler
 * refuses the App's import of it.
 */
const appModuleOf = (
  entry: string,
  names: readonly string[],
  file: string,
  given: ReadonlySet<string>
): string => {
  const pairs = names
    .filter((name) => given.has(packageExportName(entry, name)))
    .toSorted()
    .map(
      (name) => `${quoted(packageExportName(entry, name))} as ${quoted(name)}`
    );
  return [
    ...(names.includes(entryLoads) ? [`import ${quoted(`./${file}`)};`] : []),
    `export { ${pairs.join(", ")} } from ${quoted(`./${file}`)};`,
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

/**
 * What each entry wanted (`wanted`, the names taken of it) starts from
 * (`start`), or, in `refusals`, why it can't be built: a name a package
 * takes that it surely doesn't export, or what `start` stopped on. A
 * `require()` of an ES module takes its whole namespace. A name only the
 * App takes that it doesn't export is left out (`byApp`).
 */
const startsOf = async (
  wanted: ReadonlyMap<string, Set<string>>,
  byApp: (entry: string, name: string) => boolean,
  refusals: Record<string, string[]>,
  refusalOf: (
    entry: string,
    messages: readonly Pick<Message, "text">[]
  ) => string[],
  start: (entry: string, names: readonly string[]) => Promise<Start>
): Promise<Map<string, Start>> => {
  const starts = new Map<string, Start>();
  const started = async (
    entry: string,
    names: readonly string[]
  ): Promise<Start | undefined> => {
    try {
      return await start(entry, names);
    } catch (error) {
      refusals[entry] = refusalOf(entry, failedWith(error));
      return undefined;
    }
  };
  for (const [entry, names] of wanted) {
    // oxlint-disable-next-line no-await-in-loop -- one entry after another, each reading its own modules
    let found = await started(entry, [...names]);
    if (found !== undefined && !found.commonJs && names.has(requireName)) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      found = await started(entry, [
        ...[...names].filter((name) => name !== requireName),
        wholeEntry,
      ]);
    }
    const gives = found?.gives;
    const missing =
      gives === undefined
        ? []
        : [...names].filter(
            (name) =>
              name !== entryLoads &&
              name !== wholeEntry &&
              name !== requireName &&
              !gives.includes(name)
          );
    const needed = missing.filter((name) => !byApp(entry, name));
    if (needed.length > 0) {
      refusals[entry] = lacksFor(entry, needed);
    } else if (found !== undefined) {
      for (const name of missing) {
        names.delete(name);
      }
      starts.set(entry, found);
    }
  }
  return starts;
};

/**
 * What a failed build of the package says to change, by its `messages`,
 * and whether they say so: an entry whose stand-in names what it lacks is
 * built whole, its names then read off the entry itself; a name the
 * package's module re-exports that an entry taken whole doesn't export
 * is left out where only the App takes it (`byApp`), its entry refused
 * (`refusals`) where a package does.
 */
const afterFailure = (
  messages: readonly Pick<Message, "text" | "location">[],
  starts: Map<string, Start>,
  wanted: ReadonlyMap<string, Set<string>>,
  byApp: (entry: string, name: string) => boolean,
  refusals: Record<string, string[]>
): boolean => {
  const lacking = [...starts].filter(
    ([entry, { narrowed }]) =>
      narrowed &&
      messages.some(({ location }) => location?.file === `facade:${entry}`)
  );
  const inFacades = messages.filter(({ location }) =>
    lacking.some(([entry]) => location?.file === `facade:${entry}`)
  );
  const names = messages.flatMap(({ text, location }) => {
    const name =
      location?.file === `${packageStart}:${packageStart}`
        ? unexported(text)
        : undefined;
    return name === undefined ? [] : [name];
  });
  if (
    lacking.length > 0 &&
    inFacades.length + names.length === messages.length
  ) {
    for (const [entry] of lacking) {
      starts.set(entry, { narrowed: false, commonJs: false });
    }
    return true;
  }
  if (names.length > 0 && names.length === messages.length) {
    for (const [entry, given] of wanted) {
      const needed = names.filter(
        (name) => given.has(name) && !byApp(entry, name)
      );
      if (needed.length > 0) {
        refusals[entry] = lacksFor(entry, needed);
        starts.delete(entry);
      } else {
        for (const name of names) {
          given.delete(name);
        }
      }
    }
    return true;
  }
  return false;
};

/** The entries of `starts` whose build alone (`attempt`) fails, each with what it threw. */
const failingAlone = async (
  starts: ReadonlyMap<string, Start>,
  attempt: (only: ReadonlyMap<string, Start>) => Promise<unknown>
): Promise<Map<string, unknown>> => {
  const failing = new Map<string, unknown>();
  for (const [entry, start] of starts) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one entry after another, each its own build
      await attempt(new Map([[entry, start]]));
    } catch (error) {
      failing.set(entry, error);
    }
  }
  return failing;
};

/** The entries refused after a failure: those that fail alone (`failing`), or, where none does, every entry of `starts`. */
const refusalsFor = (
  failing: ReadonlyMap<string, unknown>,
  starts: ReadonlyMap<string, Start>
): string[] => [...(failing.size > 0 ? failing.keys() : starts.keys())];

/**
 * The answer of package `own`'s build that made `output`: its files, each
 * import of another package pointed at that package's module
 * (`pointedAtPackages`), and what it takes of each; the module of each
 * entry the App imports (`appModuleOf`); and why each entry that isn't
 * built isn't (`refusals`). A file that imports what a build can't point
 * refuses every entry built.
 */
const answerOf = async (
  own: LockedPackage,
  target: PackageTarget,
  main: string,
  output: readonly { path: string; text: string }[],
  required: readonly string[],
  starts: ReadonlyMap<string, Start>,
  wanted: ReadonlyMap<string, ReadonlySet<string>>,
  app: PackageImports,
  byApp: (entry: string, name: string) => boolean,
  refusals: Record<string, string[]>
): Promise<PackageBuildAnswer> => {
  const files = new Map(
    await Promise.all(
      Object.entries(own.dependencies).map(
        async ([name, version]): Promise<[string, string]> => [
          `${name}@${version}`,
          await packageFileOf(`${name}@${version}`),
        ]
      )
    )
  );
  const imports = new Map<string, Map<string, Set<string>>>();
  const chunks: Record<string, string> = {};
  try {
    for (const { path, text } of output) {
      chunks[path] = pointedAtPackages(
        text,
        own,
        files,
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
      refused: Object.fromEntries(byKey(Object.entries(refusals))),
      imports: {},
    };
  }
  const given = new Set(
    parseModule(chunks[main] ?? "")[1].flatMap((each) =>
      each.type === "reexport-all" ? [] : [each.name]
    )
  );
  return {
    ok: true,
    modules: Object.fromEntries(
      byKey(Object.keys(app).map((entry) => [entry, entry] as const))
        .filter(([entry]) => starts.has(entry))
        .map(([entry]) => [
          entry,
          appModuleOf(
            entry,
            [...(wanted.get(entry) ?? [])].filter((name) => byApp(entry, name)),
            main,
            given
          ),
        ])
    ),
    chunks,
    refused: Object.fromEntries(byKey(Object.entries(refusals))),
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
 * (`packageFileOf`, the same file in every build of it) and the chunks it
 * loads as it runs (`import()`), as esm.sh builds each package with
 * `?exports=`: the code its entries share is in it once, so a package's
 * state (a React context, a registry) is the same whichever entry
 * reaches it.
 *
 * Every other package it imports is left to that package's own build,
 * the import pointed at its module (`pointedAtPackages`), so a build
 * loads one package and the memory it takes is that package's, never the
 * set the App uses. What it takes of each is answered (`imports`), for
 * the caller to build that package down to it. In a page, React and
 * React DOM are the kit's, never built.
 *
 * Answered too: each entry the App imports as a module of its own
 * (`modules`), re-exporting what the App takes from the package's module;
 * and why each entry that can't be built isn't (`refused`): one that
 * can't run here (a page's chart in an isolate), takes a name a package
 * needs that it doesn't export, or a package past what a build loads
 * (`packageLimits`). A failure no entry alone causes refuses the rest of
 * the package with it: its build is one.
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
    facades,
    packageModule,
    required,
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
      new Set(names),
    ])
  );
  const byApp = (entry: string, name: string): boolean =>
    Object.hasOwn(app, entry) && (app[entry]?.includes(name) ?? false);
  const refusalOf = (
    entry: string,
    messages: readonly Pick<Message, "text">[]
  ): string[] => {
    if (messages.some(({ text }) => text === pastFile)) {
      return [tooLargeSentence(own.name)];
    }
    return messages.some(({ text }) => text === pastLimits)
      ? [tooLarge(own.name, entry, [...(wanted.get(entry) ?? [])])]
      : refusalsOf(messages);
  };
  const starts = await startsOf(
    wanted,
    byApp,
    refusals,
    refusalOf,
    async (entry, names) =>
      await startOf(
        entry,
        names,
        resolveReading,
        specifierOf,
        packages,
        readFile
      )
  );
  const main = await packageFileOf(key);
  /** The package built from `only` of its entries, or what esbuild threw. */
  const attempt = async (
    only: ReadonlyMap<string, Start>
  ): Promise<{ path: string; text: string }[]> => {
    facades.clear();
    for (const [entry, { facade }] of only) {
      if (facade !== undefined) {
        facades.set(entry, facade);
      }
    }
    packageModule.text = packageModuleOf(wanted, only);
    const { outputFiles } = await build({
      entryPoints: [{ in: packageStart, out: main.slice(0, -".js".length) }],
      bundle: true,
      splitting: true,
      outdir: "/",
      chunkNames: `${packageChunkPrefix}[hash]`,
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
  let output: { path: string; text: string }[] | undefined;
  let split = false;
  while (output === undefined && starts.size > 0 && !broken()) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- built again only for what the last build said
      output = await attempt(starts);
    } catch (error) {
      const messages = failedWith(error);
      if (!afterFailure(messages, starts, wanted, byApp, refusals)) {
        // What fails no entry alone causes is the package's: every entry
        // is refused. Else each entry that fails alone is refused, and the
        // rest built again, once.
        const failing =
          split || starts.size === 1
            ? new Map<string, unknown>()
            : // oxlint-disable-next-line no-await-in-loop -- once, each entry alone
              await failingAlone(starts, attempt);
        split = true;
        // Past the limits only beside the package's other entries: the
        // package is too large to use, whatever is taken of each.
        const jointly =
          failing.size === 0 &&
          starts.size > 1 &&
          messages.some(({ text }) => text === pastLimits);
        for (const entry of refusalsFor(failing, starts)) {
          refusals[entry] = jointly
            ? [tooLargeSentence(own.name)]
            : refusalOf(
                entry,
                failing.has(entry) ? failedWith(failing.get(entry)) : messages
              );
          starts.delete(entry);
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
    main,
    output ?? [],
    [...required].toSorted(),
    starts,
    wanted,
    app,
    byApp,
    refusals
  );
};

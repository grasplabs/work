/**
 * Builds an approved lock into one ES module per entry, in the package
 * builder's isolate (worker.ts): no network, no bindings, nothing of the
 * packages run. Core checked every tarball against the lock's integrity
 * before it handed it over. What a package could try here, and what
 * stops it:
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
 * - An archive bomb: unpacking counts gzip's output as it streams and
 *   stops past `packageLimits.unpackedBytes` for the whole graph; only
 *   the JavaScript and JSON a build reads are held, at most
 *   `packageLimits.codeBytes`, and the rest is read past.
 *
 * What the code does once it runs is bounded where it runs: a page's
 * sandbox, or an App's server isolate.
 */
import { entryPackage, packageLimits } from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageTarball,
} from "@grasp-os/shared/packages";
import { parse as parseCommonJs } from "cjs-module-lexer";
import { parse as parseModule } from "es-module-lexer/js";
import type {
  ImportKind,
  Message,
  OnResolveResult,
  Plugin,
} from "esbuild-wasm";
import { build, initialize } from "esbuild-wasm/esm/browser.js";
import { unpackTar } from "modern-tar";
import type { TarHeader } from "modern-tar";
import {
  exports as exportsOf,
  imports as importsOf,
  legacy,
} from "resolve.exports";

import { kitPeers } from "../kit.ts";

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

/** What a build reads of a package: its JavaScript and JSON, package.json among them. */
const codeExtensions = [".js", ".mjs", ".cjs", ".json"];

const isCode = (path: string): boolean =>
  codeExtensions.some((extension) => path.endsWith(extension));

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

/**
 * One package's code, by path within it, the paths of its other files
 * (read past, never held), its package.json and its `browser` map.
 */
interface Unpacked {
  files: Map<string, Uint8Array>;
  others: Set<string>;
  manifest: Record<string, unknown>;
  browser: BrowserMap;
}

/** A path within a package, normalised, or undefined if it would leave it. */
export const withinPackage = (path: string): string | undefined => {
  if (path.startsWith("/") || path.includes("\\")) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) {
        return undefined;
      }
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return segments.includes("node_modules") ? undefined : segments.join("/");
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

/** Why a build stops, in words the person who asked for it reads. */
class RefusedError extends Error {
  override name = "RefusedError";
}

/** What a graph's unpacking may still spend: every byte gunzip makes, and the code it keeps. */
interface Budget {
  unpacked: number;
  code: number;
}

/** `bytes` as a size a person reads. */
const megabytes = (bytes: number): string => `${bytes / 1024 / 1024} MB`;

/**
 * A gzipped tarball's bytes, decompressed as they are read, failing past
 * `budget.unpacked` bytes, which it spends.
 */
const gunzipped = (
  tarball: Uint8Array,
  budget: Budget
): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(tarball);
      controller.close();
    },
  })
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          budget.unpacked -= chunk.byteLength;
          if (budget.unpacked < 0) {
            throw new RefusedError(
              `The packages unpack to more than ${megabytes(packageLimits.unpackedBytes)}, more than a build reads.`
            );
          }
          controller.enqueue(chunk);
        },
      })
    );

/**
 * One tarball's code, its first directory (npm's `package/`) taken off:
 * plain files only, each inside the package. Only its JavaScript and
 * JSON are held, spending `budget.code`; every other file is read past.
 */
const unpack = async (
  key: string,
  tarball: Uint8Array,
  budget: Budget
): Promise<Unpacked> => {
  const others = new Set<string>();
  const kept = (header: TarHeader): boolean => {
    const path = withinPackage(header.name);
    if (
      (header.type ?? "file") !== "file" ||
      path === undefined ||
      path === ""
    ) {
      return false;
    }
    // Every name is held, the code's and the rest's: each counts too.
    budget.code -= path.length;
    if (isCode(path)) {
      budget.code -= header.size;
    } else {
      others.add(path);
    }
    if (budget.code < 0) {
      throw new RefusedError(
        `The packages hold more than ${megabytes(packageLimits.codeBytes)} of JavaScript and JSON, more than a build holds.`
      );
    }
    return isCode(path);
  };
  let entries: Awaited<ReturnType<typeof unpackTar>>;
  try {
    entries = await unpackTar(gunzipped(tarball, budget), {
      strict: true,
      strip: 1,
      filter: kept,
    });
  } catch (error) {
    throw error instanceof RefusedError
      ? error
      : new RefusedError(`${key}: its tarball can't be read.`);
  }
  const files = new Map<string, Uint8Array>();
  for (const { header, data } of entries) {
    const path = withinPackage(header.name);
    if (path !== undefined) {
      files.set(path, data ?? new Uint8Array());
    }
  }
  const json = files.get("package.json");
  let manifest: unknown;
  try {
    manifest = json === undefined ? undefined : JSON.parse(utf8.decode(json));
  } catch {
    manifest = undefined;
  }
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    Array.isArray(manifest)
  ) {
    throw new RefusedError(`${key}: its package.json can't be read.`);
  }
  const read: Record<string, unknown> = { ...manifest };
  return { files, others, manifest: read, browser: browserMapOf(read) };
};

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
 * peer: what the lock leaves out, as npm does with `--omit=optional`,
 * and which npm's docs leave the package to do without ("it is still
 * your program's responsibility to handle the lack of the dependency").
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

const located = ({ key, file }: Located): OnResolveResult => ({
  path: `${key}/${file}`,
  namespace: "pkg",
  pluginData: { key, file } satisfies Located,
});

const refused = (text: string): OnResolveResult => ({ errors: [{ text }] });

const isLocated = (value: unknown): value is Located =>
  typeof value === "object" &&
  value !== null &&
  "key" in value &&
  "file" in value &&
  typeof value.key === "string" &&
  typeof value.file === "string";

/** What a file is once the last build loaded it: still there, no longer held. */
const loaded = new Uint8Array();

/** How the lock's plugin resolves an import of `path` from `from`. */
type Resolve = (
  path: string,
  from: Located | undefined,
  kind: ImportKind
) => OnResolveResult;

/**
 * The plugin that resolves and loads every module of a build from the
 * lock's packages alone (see the top of this file), and how it resolves.
 */
const lockPlugin = (
  lock: GraspLock,
  packages: ReadonlyMap<string, Unpacked>,
  target: PackageTarget,
  /** Whether this build is the last to read the files: it lets each go once loaded. */
  last: boolean
): { plugin: Plugin; resolve: Resolve } => {
  const conditions = conditionsOf[target];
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
   * can. Anything else is refused.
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
          `${who} imports ${name}, an optional dependency of its, which isn't installed.`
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
      return located({ key, file });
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
      on.onResolve({ filter: anything, namespace: "kit" }, ({ path }) => ({
        path,
        external: true,
      }));
      on.onResolve(
        { filter: anything },
        ({ path, pluginData, kind, importer }) => {
          const from = isLocated(pluginData) ? pluginData : undefined;
          // The entry, or what the module standing in for it imports: the
          // App's own dependency.
          if (kind === "entry-point" || importer === "<stdin>") {
            return resolve(path, undefined, kind);
          }
          return from === undefined
            ? refused(`Nothing imports ${path}.`)
            : resolve(path, from, kind);
        }
      );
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
      on.onLoad({ filter: anything, namespace: "pkg" }, ({ pluginData }) => {
        if (!isLocated(pluginData)) {
          return {
            errors: [{ text: "A module was loaded without its package." }],
          };
        }
        // Only code was kept as it unpacked.
        const files = packages.get(pluginData.key)?.files;
        const bytes = files?.get(pluginData.file);
        if (files === undefined || bytes === undefined) {
          return {
            errors: [{ text: `${pluginData.key} has no ${pluginData.file}.` }],
          };
        }
        // esbuild loads each file once a build, and holds what it loaded.
        if (last) {
          files.set(pluginData.file, loaded);
        }
        // Its imports are resolved from where it is.
        return {
          contents: bytes,
          loader: pluginData.file.endsWith(".json") ? "json" : "js",
          pluginData,
        };
      });
    },
  };
  return { plugin, resolve };
};

/**
 * The names Node's lexer finds exported by the CommonJS module `at`
 * resolves to, and by the modules it re-exports: undefined when it is an
 * ES module, JSON, or nothing of a package's.
 */
const commonJsNames = (
  at: OnResolveResult,
  resolve: Resolve,
  packages: ReadonlyMap<string, Unpacked>,
  seen: Set<string>
): Set<string> | undefined => {
  const where: unknown = at.pluginData;
  if (
    at.namespace !== "pkg" ||
    !isLocated(where) ||
    where.file.endsWith(".json")
  ) {
    return undefined;
  }
  const id = `${where.key}/${where.file}`;
  const bytes = packages.get(where.key)?.files.get(where.file);
  if (bytes === undefined || seen.has(id)) {
    return undefined;
  }
  seen.add(id);
  let found: { exports: string[]; reexports: string[] };
  try {
    const source = utf8.decode(bytes);
    if (parseModule(source)[3]) {
      return undefined;
    }
    found = parseCommonJs(source);
  } catch {
    return undefined;
  }
  const names = new Set(found.exports);
  for (const reexported of found.reexports) {
    for (const name of commonJsNames(
      resolve(reexported, where, "require-call"),
      resolve,
      packages,
      seen
    ) ?? []) {
      names.add(name);
    }
  }
  return names;
};

/**
 * What stands in for `entry` when its module is CommonJS: an ES module
 * exporting each name Node's lexer finds, as Node gives an ES module
 * that imports a CommonJS one (nodejs.org/api/esm.html, "CommonJS
 * namespaces"). A module compiled from an ES module (`__esModule`) that
 * has a `default` export gives that, whatever its value, `null`
 * included; any other gives `module.exports`, as bundlers do. A page or an App's
 * server imports a package by name from a module of its own, which a
 * CommonJS module's `export default` alone would leave without them.
 * Undefined for an ES module, which is built as it is.
 */
const commonJsEntry = (
  entry: string,
  resolve: Resolve,
  packages: ReadonlyMap<string, Unpacked>
): string | undefined => {
  const names = commonJsNames(
    resolve(entry, undefined, "entry-point"),
    resolve,
    packages,
    new Set()
  );
  if (names === undefined) {
    return undefined;
  }
  const named = [...names].filter((name) => name !== "default").toSorted();
  return [
    `const entry = require(${JSON.stringify(entry)});`,
    'export default entry?.__esModule && "default" in Object(entry) ? entry.default : entry;',
    ...named.map(
      (name, at) => `const e${at} = entry?.[${JSON.stringify(name)}];`
    ),
    `export { ${named.map((name, at) => `e${at} as ${JSON.stringify(name)}`).join(", ")} };`,
  ].join("\n");
};

/** esbuild, started once per isolate on the module it was loaded with. */
let started: Promise<void> | undefined;

/** Most refusals one answer carries, each cut to what core takes. */
const maxRefusals = 50;
const refusalLength = 500;

const isMessage = (item: unknown): item is Message =>
  typeof item === "object" &&
  item !== null &&
  "text" in item &&
  typeof item.text === "string";

const refusalsOf = (messages: readonly Message[]): string[] =>
  [...new Set(messages.map(({ text }) => text.slice(0, refusalLength)))].slice(
    0,
    maxRefusals
  );

/**
 * Builds each entry of `lock` into one self-contained ES module, from the
 * tarballs core checked against it, each taken as it is unpacked: none
 * is held once its code is, so give each only as it is asked for.
 */
export const buildLock = async (
  lock: GraspLock,
  tarballs: Iterable<PackageTarball> | AsyncIterable<PackageTarball>,
  target: PackageTarget,
  wasmModule: WebAssembly.Module
): Promise<PackageBuildAnswer> => {
  started ??= initialize({ wasmModule, worker: false });
  await started;
  const packages = new Map<string, Unpacked>();
  const budget: Budget = {
    unpacked: packageLimits.unpackedBytes,
    code: packageLimits.codeBytes,
  };
  try {
    // One at a time: each spends the graph's budget as it unpacks.
    for await (const { key, tarball } of tarballs) {
      packages.set(key, await unpack(key, tarball, budget));
    }
  } catch (error) {
    if (error instanceof RefusedError) {
      return { ok: false, refusals: [error.message] };
    }
    throw error;
  }
  const modules: Record<string, string> = {};
  // Each entry on its own: one that can't run here (a page's chart in an
  // isolate, say) leaves the others, and says why.
  const unbuilt: Record<string, string[]> = {};
  for (const [at, entry] of lock.entries.entries()) {
    try {
      const { plugin, resolve } = lockPlugin(
        lock,
        packages,
        target,
        at === lock.entries.length - 1
      );
      const commonJs = commonJsEntry(entry, resolve, packages);
      // One entry at a time: esbuild's memory is the isolate's.
      // oxlint-disable-next-line no-await-in-loop
      const result = await build({
        ...(commonJs === undefined
          ? { entryPoints: [entry] }
          : { stdin: { contents: commonJs, loader: "js" } }),
        bundle: true,
        format: "esm",
        platform: "neutral",
        // Smaller to keep, send and parse in a page or an isolate; the
        // packages' licence comments stay, at the end (esbuild's
        // `legalComments` when bundling).
        minify: true,
        write: false,
        logLevel: "silent",
        // Packages branch on it for their production build; neither a page
        // nor an isolate has a `process` to read it from.
        define: { "process.env.NODE_ENV": '"production"' },
        plugins: [plugin],
      });
      modules[entry] = result.outputFiles[0]?.text ?? "";
    } catch (error) {
      // esbuild fails a build with its messages; anything else is thrown on.
      const errors: unknown =
        typeof error === "object" && error !== null
          ? Reflect.get(error, "errors")
          : undefined;
      if (!Array.isArray(errors)) {
        throw error;
      }
      unbuilt[entry] = refusalsOf(errors.filter(isMessage));
    }
  }
  return { ok: true, modules, refused: unbuilt };
};

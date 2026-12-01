/**
 * Builds an approved lock into one ES module per entry, the code entries
 * share split into chunks they import, in the package builder's isolate
 * (worker.ts): no network, no bindings, nothing of the packages run. Core
 * checked every tarball against the lock's integrity before it handed it
 * over. What a package could try here, and what stops it:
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
 *   the JavaScript and JSON are held, each file deflated as it streams
 *   in, at most `packageLimits.codeBytes` with every file's name; the
 *   rest is read past.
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
  wholeEntry,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageImports,
  PackageTarball,
} from "@grasp-os/shared/packages";
import { parse as parseModule } from "es-module-lexer/js";
import type {
  ImportKind,
  Message,
  OnResolveResult,
  Plugin,
} from "esbuild-wasm";
import { deflateSync, inflateSync } from "fflate";
import { createTarDecoder } from "modern-tar";
import {
  exports as exportsOf,
  imports as importsOf,
  legacy,
} from "resolve.exports";

import { kitPeers, packageFileName } from "../kit.ts";
import { startedEsbuild } from "./esbuild.ts";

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
 * One file of a package's code as a build holds it: deflated, and its
 * size; only its size for one past what one build may load, which no
 * build can read.
 */
interface Held {
  size: number;
  deflated?: Uint8Array;
}

/**
 * One package's code, by path within it, held deflated; the paths of its
 * other files (read past, never held); its package.json, its `browser`
 * map, and which of its files its `sideEffects` says have none.
 */
interface Unpacked {
  files: Map<string, Held>;
  others: Set<string>;
  manifest: Record<string, unknown>;
  browser: BrowserMap;
  sideEffectFree: (file: string) => boolean;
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

/** A file of a package's code, inflated as a build reads it. */
const inflated = (held: Held | undefined): Uint8Array | undefined =>
  held?.deflated === undefined
    ? undefined
    : inflateSync(held.deflated, { out: new Uint8Array(held.size) });

/**
 * Which files of a package have no side effects, by the `sideEffects` of
 * the package.json nearest each file, as esbuild reads it (the enclosing
 * package.json of the file's folder), and webpack: a folder's own
 * package.json (`dist/esm/package.json` saying only `"type": "module"`)
 * stands for its files whatever the package's says, and one without the
 * field, or that can't be read, says they have them. Each is read as the
 * package is unpacked, before a build loads any file.
 */
const sideEffectsByFolder = (
  files: ReadonlyMap<string, Held>,
  manifest: Record<string, unknown>
): ((file: string) => boolean) => {
  const folders = new Map<string, (path: string) => boolean>([
    ["", sideEffectFreeOf(manifest)],
  ]);
  for (const [path, held] of files) {
    if (path.endsWith("/package.json")) {
      // One at a time, and only its rule kept: never every manifest
      // inflated at once.
      let nested: unknown;
      try {
        nested = JSON.parse(utf8.decode(inflated(held) ?? new Uint8Array()));
      } catch {
        nested = undefined;
      }
      folders.set(
        path.slice(0, -"/package.json".length),
        typeof nested === "object" && nested !== null && !Array.isArray(nested)
          ? sideEffectFreeOf({ ...nested })
          : () => false
      );
    }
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

/** Why a build stops, in words the person who asked for it reads. */
class RefusedError extends Error {
  override name = "RefusedError";
  /** The limit of `packageLimits` the packages are past, when that is why. */
  readonly limit: "unpackedBytes" | "codeBytes" | undefined;

  constructor(message: string, limit?: "unpackedBytes" | "codeBytes") {
    super(message);
    this.limit = limit;
  }
}

/**
 * What a graph's build may still spend: every byte gunzip makes as it is
 * unpacked, and what it holds: every file's name and its code, deflated.
 */
interface Budget {
  unpacked: number;
  code: number;
}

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
              `The packages unpack to more than ${megabytes(packageLimits.unpackedBytes)}, more than a build reads.`,
              "unpackedBytes"
            );
          }
          controller.enqueue(chunk);
        },
      })
    );

/**
 * What holding one file costs besides its name and its bytes: its entry,
 * object and buffer. Measured in workerd and Node at 280 to 340 bytes a
 * file for tarballs of 100,000 to 450,000 empty modules, which otherwise
 * held 127 MB within every limit; the largest graph measured (MUI with
 * its icons, 49,344 files) counts 17 MB of it.
 */
const fileBytes = 340;

/** Spends `bytes` of what a build holds, failing past it. */
const hold = (budget: Budget, bytes: number): void => {
  budget.code -= bytes;
  if (budget.code < 0) {
    throw new RefusedError(
      `The packages' files take more than ${megabytes(packageLimits.codeBytes)} to hold, even compressed.`,
      "codeBytes"
    );
  }
};

/**
 * Reads `body` to its end, its bytes let go as they come: skipping an
 * entry this way, never by cancelling it, keeps modern-tar's decoder
 * going, and the bytes still count as unpacked.
 */
const drained = async (body: ReadableStream<Uint8Array>): Promise<void> => {
  const reader = body.getReader();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one chunk after another
    const { done } = await reader.read();
    if (done) {
      return;
    }
  }
};

/**
 * One tarball's code, its first directory (npm's `package/`) taken off:
 * plain files only, each inside the package. Each file of its JavaScript
 * and JSON is deflated as the tarball streams in (fflate, level 1: about
 * a quarter of its size), so no more than one is ever held inflated, and
 * a build inflates each as it reads it. A file past what one build may
 * load is read past, and only its size kept: no build can load it. Every
 * file's name and entry (`fileBytes`) and every deflated byte spend
 * `budget.code`; every other file is read past.
 */
const unpack = async (
  key: string,
  tarball: Uint8Array,
  budget: Budget
): Promise<Unpacked> => {
  const files = new Map<string, Held>();
  const others = new Set<string>();
  const entries = gunzipped(tarball, budget)
    .pipeThrough(createTarDecoder({ strict: true }))
    .getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one entry after another, as the tarball streams
      const next = await entries.read();
      if (next.done) {
        break;
      }
      const { header, body } = next.value;
      // npm's `package/` taken off, as modern-tar's `strip: 1` does.
      const path = withinPackage(
        header.name.split("/").filter(Boolean).slice(1).join("/")
      );
      const file =
        (header.type ?? "file") === "file" && path !== undefined && path !== "";
      if (file) {
        hold(budget, path.length + fileBytes);
      }
      if (!file || !isCode(path)) {
        if (file) {
          others.add(path);
        }
        // oxlint-disable-next-line no-await-in-loop -- read past, as above
        await drained(body);
        continue;
      }
      // A package.json is read as metadata, never loaded as a module:
      // held whatever its size, within what a build holds.
      if (
        header.size > packageLimits.buildBytes &&
        path !== "package.json" &&
        !path.endsWith("/package.json")
      ) {
        files.set(path, { size: header.size });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await drained(body);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      const deflated = deflateSync(bytes, { level: 1 });
      hold(budget, deflated.byteLength);
      files.set(path, { size: bytes.byteLength, deflated });
    }
  } catch (error) {
    throw error instanceof RefusedError
      ? error
      : new RefusedError(`${key}: its tarball can't be read.`);
  }
  const json = inflated(files.get("package.json"));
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
  const parsed: Record<string, unknown> = { ...manifest };
  return {
    files,
    others,
    manifest: parsed,
    browser: browserMapOf(parsed),
    sideEffectFree: sideEffectsByFolder(files, parsed),
  };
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
 * bytes than one build may (`packageLimits`): the entries are then built
 * one at a time, and one past them on its own refused for what the App
 * takes of it (`tooLarge`).
 */
const pastLimits = "The build loads more than a build holds.";

/** How the lock's plugin resolves an import of `path` from `from`. */
type Resolve = (
  path: string,
  from: Located | undefined,
  kind: ImportKind
) => OnResolveResult;

/**
 * The plugin that resolves and loads every module of a build from the
 * lock's packages alone (see the top of this file), how it resolves, the
 * specifier the module standing in for an entry imports a module it
 * located by, and the modules standing in for the entries of the next
 * build, by entry (`facades`), each loaded in place of its entry.
 */
const lockPlugin = (
  lock: GraspLock,
  packages: ReadonlyMap<string, Unpacked>,
  target: PackageTarget
): {
  plugin: Plugin;
  resolve: Resolve;
  specifierOf: (at: Located) => string;
  facades: Map<string, string>;
} => {
  const conditions = conditionsOf[target];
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
      const past = (): boolean =>
        counted.size > packageLimits.buildModules ||
        size > packageLimits.buildBytes;
      const count = (result: OnResolveResult): OnResolveResult => {
        const at: unknown = result.pluginData;
        if (result.namespace !== "pkg" || !isLocated(at)) {
          return result;
        }
        const id = `${at.key}/${at.file}`;
        if (!counted.has(id)) {
          counted.add(id);
          size += packages.get(at.key)?.files.get(at.file)?.size ?? 0;
        }
        return past() ? { errors: [{ text: pastLimits }] } : result;
      };
      on.onResolve({ filter: anything, namespace: "kit" }, ({ path }) => ({
        path,
        external: true,
      }));
      on.onResolve(
        { filter: anything },
        ({ path, pluginData, kind, namespace }) => {
          // An entry: the module standing in for it, if one does.
          if (kind === "entry-point" && facades.has(path)) {
            return { path, namespace: "facade" };
          }
          const standIn =
            namespace === "facade" ? standIns.get(path) : undefined;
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
      on.onLoad({ filter: anything, namespace: "pkg" }, ({ pluginData }) => {
        if (!isLocated(pluginData)) {
          return {
            errors: [{ text: "A module was loaded without its package." }],
          };
        }
        // Only code was kept as it unpacked.
        const pkg = packages.get(pluginData.key);
        if (pkg?.files.has(pluginData.file) !== true) {
          return {
            errors: [{ text: `${pluginData.key} has no ${pluginData.file}.` }],
          };
        }
        // Asked for before the build went past them: nothing more is read.
        if (past()) {
          return { errors: [{ text: pastLimits }] };
        }
        // Its imports are resolved from where it is.
        return {
          contents: inflated(pkg.files.get(pluginData.file)),
          loader: pluginData.file.endsWith(".json") ? "json" : "js",
          pluginData,
        };
      });
    },
  };
  return { plugin, resolve, specifierOf, facades };
};

/** Module `at`'s source, if it is a package's JavaScript the build holds. */
const sourceOf = (
  at: OnResolveResult,
  packages: ReadonlyMap<string, Unpacked>
): { located: Located; source: string } | undefined => {
  const where: unknown = at.pluginData;
  if (
    at.namespace !== "pkg" ||
    !isLocated(where) ||
    where.file.endsWith(".json")
  ) {
    return undefined;
  }
  const bytes = inflated(packages.get(where.key)?.files.get(where.file));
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
  resolve: Resolve,
  packages: ReadonlyMap<string, Unpacked>
): ((name: string) => Resolution) => {
  // Each module's export statements, read once; undefined for one this
  // can't read.
  const exportsByModule = new Map<string, Statements | undefined>();
  const statementsOf = (at: Located) => {
    const id = `${at.key}/${at.file}`;
    if (!exportsByModule.has(id)) {
      const read = sourceOf(
        { namespace: "pkg", pluginData: at satisfies Located },
        packages
      );
      exportsByModule.set(
        id,
        read === undefined || !isModule(read.source)
          ? undefined
          : parseModule(read.source)[1].filter((each) => !each.typeOnly)
      );
    }
    return exportsByModule.get(id);
  };
  /** The module `from` names in `at`, if it is one of the build's. */
  const moduleOf = (from: string, at: Located): Located | undefined => {
    const resolved = resolve(from, at, "import-statement");
    return resolved.namespace === "pkg" && isLocated(resolved.pluginData)
      ? resolved.pluginData
      : undefined;
  };
  const resolveIn = (
    at: Located,
    name: string,
    seen: Set<string>,
    depth: number
  ): Resolution => {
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
    const statements = statementsOf(at);
    if (statements === undefined) {
      return "unknown";
    }
    const free = packages.get(at.key)?.sideEffectFree(at.file) === true;
    const here: Origin = { at, name, passes: false, passedFree: true };
    // oxlint-disable-next-line no-use-before-define -- each resolves through the other
    const own = byName(at, here, statements, seen, depth);
    const found =
      own ??
      // oxlint-disable-next-line no-use-before-define -- as above
      (name === "default" ? null : starred(at, name, statements, seen, depth));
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
  const byName = (
    at: Located,
    here: Origin,
    statements: Statements,
    seen: Set<string>,
    depth: number
  ): Resolution | undefined => {
    const { name } = here;
    const own = statements.find(
      (each) => each.type !== "reexport-all" && each.name === name
    );
    if (own === undefined) {
      return undefined;
    }
    const inner =
      own.type === "reexport" && own.importName !== null
        ? moduleOf(own.from, at)
        : undefined;
    if (inner === undefined || own.type !== "reexport") {
      return here;
    }
    const found = resolveIn(inner, own.importName ?? name, seen, depth + 1);
    return found === "unknown" ? here : found;
  };
  /** What the `export *` of `at` give as `name`: one module's, or none. */
  const starred = (
    at: Located,
    name: string,
    statements: Statements,
    seen: Set<string>,
    depth: number
  ): Resolution => {
    let given: Origin | null = null;
    let unknown = false;
    for (const each of statements) {
      if (each.type === "reexport-all") {
        const inner = moduleOf(each.from, at);
        const found =
          inner === undefined
            ? "unknown"
            : resolveIn(inner, name, seen, depth + 1);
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
    }
    // A star this can't read may give the name too, from elsewhere.
    return unknown ? "unknown" : given;
  };
  return (name) => resolveIn(start, name, new Set(), 0);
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
const moduleFacade = (
  entry: string,
  names: readonly string[],
  start: Located,
  resolve: Resolve,
  specifierOf: (at: Located) => string,
  packages: ReadonlyMap<string, Unpacked>
): string => {
  const resolveExport = exportResolver(entry, start, resolve, packages);
  const lines = names.flatMap((name) => {
    if (name === entryLoads) {
      return [`import ${quoted(entry)};`];
    }
    const origin = resolveExport(name);
    if (origin === null) {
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
const startOf = (
  entry: string,
  names: readonly string[],
  resolve: Resolve,
  specifierOf: (at: Located) => string,
  packages: ReadonlyMap<string, Unpacked>
): Start => {
  const read = sourceOf(resolve(entry, undefined, "entry-point"), packages);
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
        facade: moduleFacade(
          entry,
          names,
          read.located,
          resolve,
          specifierOf,
          packages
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
interface Built {
  modules: Record<string, string>;
  chunks: Record<string, string>;
}

/**
 * Builds `lock` for the App, each entry the App's code imports down to
 * what it takes of it (`imports`), from the tarballs core checked
 * against it, each taken as it is unpacked: none is held once its code
 * is, so give each only as it is asked for. An entry it doesn't import is
 * an empty module, so with no imports this only unpacks the graph, under
 * the same limits.
 *
 * The entries are one esbuild build, the code two of them share split
 * into chunks (`splitting`), as Vite's dependency optimizer bundles an
 * app's dependencies: one copy of each package in the graph, as npm
 * installs it, so a package's state (a React context, a registry of
 * modules) is the same whichever entry reaches it, and each module is
 * parsed once. Each entry's module is named for the entry
 * (`packageFileName`) and each chunk for a hash of its content
 * (`packageChunkPrefix`), so the same graph and imports make the same
 * files, which import each other by those names (`./<file>`). Where that
 * build fails (an entry that can't run here, a page's chart in an isolate
 * say, or entries that together load more than one build may), each
 * entry is built on its own, so one that can't leaves the others and says
 * why.
 */
export const buildLock = async (
  lock: GraspLock,
  tarballs: Iterable<PackageTarball> | AsyncIterable<PackageTarball>,
  target: PackageTarget,
  imports: PackageImports,
  wasmModule: WebAssembly.Module
): Promise<PackageBuildAnswer> => {
  const build = await startedEsbuild(wasmModule);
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
      return {
        ok: false,
        refusals: [error.message],
        ...(error.limit === undefined ? {} : { limit: error.limit }),
      };
    }
    throw error;
  }
  const takenOf = (entry: string): readonly string[] =>
    (Object.hasOwn(imports, entry) ? imports[entry] : undefined) ?? [];
  const { plugin, resolve, specifierOf, facades } = lockPlugin(
    lock,
    packages,
    target
  );
  const bundled = async (
    entries: readonly (readonly [string, Start])[]
  ): Promise<Built> => {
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
    };
  };
  /** Why the build of `entry` stopped, as `error`, if it is a build's refusal. */
  const refusalOf = (entry: string, error: unknown): string[] | undefined => {
    // esbuild fails a build with its messages, among them the plugin's
    // past the limits, and following the entry's re-exports with a
    // refusal; anything else is thrown on.
    const messages =
      error instanceof RefusedError
        ? [{ text: error.message }]
        : messagesOf(error);
    return messages === undefined
      ? undefined
      : refusalsOf(
          messages.some(({ text }) => text === pastLimits)
            ? [{ text: tooLarge(entry, takenOf(entry)) }]
            : messages
        );
  };
  /** `entry` built on its own: the entry whole where the module standing in for it names what it lacks. */
  const alone = async (entry: string, start: Start): Promise<Built> => {
    try {
      return await bundled([[entry, start]]);
    } catch (error) {
      // A name the module standing in for the entry re-exports that the
      // entry doesn't have, where its exports couldn't all be read: the
      // entry whole, whose exports the compiler holds the App's imports to.
      const messages = messagesOf(error);
      if (
        !start.narrowed ||
        messages === undefined ||
        !messages.every(
          ({ location }) => location?.file === `facade:${entry}`
        ) ||
        messages.some(({ text }) => text === pastLimits)
      ) {
        throw error;
      }
      return await bundled([[entry, { narrowed: false, commonJs: false }]]);
    }
  };
  const unbuilt: Record<string, string[]> = {};
  const starts: [string, Start][] = [];
  for (const entry of lock.entries) {
    if (Object.hasOwn(imports, entry)) {
      try {
        starts.push([
          entry,
          startOf(entry, takenOf(entry), resolve, specifierOf, packages),
        ]);
      } catch (error) {
        const refusal = refusalOf(entry, error);
        if (refusal === undefined) {
          throw error;
        }
        unbuilt[entry] = refusal;
      }
    }
  }
  const built: Built = { modules: {}, chunks: {} };
  const take = ({ modules, chunks }: Built): void => {
    Object.assign(built.modules, modules);
    Object.assign(built.chunks, chunks);
  };
  /** Whether the entries built together; else each is built on its own. */
  const together = async (): Promise<boolean> => {
    // One entry is the same build on its own.
    if (starts.length < 2) {
      return false;
    }
    try {
      take(await bundled(starts));
      return true;
    } catch (error) {
      if (messagesOf(error) === undefined) {
        throw error;
      }
      return false;
    }
  };
  if (!(await together())) {
    for (const [entry, start] of starts) {
      try {
        // One entry at a time: esbuild's memory is the isolate's.
        // oxlint-disable-next-line no-await-in-loop
        take(await alone(entry, start));
      } catch (error) {
        const refusal = refusalOf(entry, error);
        if (refusal === undefined) {
          throw error;
        }
        unbuilt[entry] = refusal;
      }
    }
  }
  return {
    ok: true,
    modules: Object.fromEntries(
      lock.entries.flatMap((entry) =>
        Object.hasOwn(unbuilt, entry)
          ? []
          : [[entry, built.modules[entry] ?? ""]]
      )
    ),
    chunks: Object.fromEntries(
      Object.entries(built.chunks).toSorted(([a], [b]) => (a < b ? -1 : 1))
    ),
    refused: unbuilt,
    // Which built modules stand in for a CommonJS entry: their `"*"`
    // export is its namespace, whatever an ES module may call one of its
    // names.
    commonJs: starts.flatMap(([entry, { commonJs }]) =>
      commonJs && !Object.hasOwn(unbuilt, entry) ? [entry] : []
    ),
  };
};

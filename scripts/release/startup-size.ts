/**
 * The JavaScript core imports as it starts, in a built release, checked
 * against `startupSizeBudget`: its main module and every module that one
 * imports statically, and those in turn, by the bytes the release ships.
 * Cloudflare compiles and runs only those at startup, and refuses an
 * upload whose startup takes over 1 s of CPU (10021,
 * https://developers.cloudflare.com/workers/platform/limits/#worker-startup-time);
 * a module behind an `await import()` waits for the request that needs it
 * (apps/core/bundle.ts). Unlike a time, a size measures the same on every
 * machine: a change that pulls more into core's startup fails in the
 * merge queue here (release-checks in ci.yml), and says by how much.
 * startup-time.ts times the whole.
 *
 * And the JavaScript core imports to answer a request for one of the
 * frontend's files, checked against `staticFileSizeBudget` the same way:
 * a first load asks a new copy of core for the page and a hundred-odd
 * files, each waiting for what it imports.
 *
 * And the JavaScript core imports for a signed-in connection's first
 * round (who is behind it, and the onboarding the page reads first),
 * checked against `firstSessionSizeBudget` the same way: every page
 * signed in waits for it before it shows anything.
 *
 * And the JavaScript the app's page loads as it starts, checked against
 * `pageStartupSizeBudget` the same way: every page waits for it, on every
 * first visit and after every release.
 *
 * Usage: vp run release:startup-size <release dir> (the `--out` of release:build)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { runInNewContext } from "node:vm";

import { assetKey, moduleKey } from "@grasp-os/shared/release";
import { parseSync, Visitor } from "oxc-parser";
import { z } from "zod";

import { verifyRelease } from "./manifest-lib.ts";
import type { VerifiedRelease } from "./manifest-lib.ts";

/**
 * The most JavaScript core may import as it starts, in bytes. Core's main
 * module exports each of its classes and handlers as a shell that loads
 * its code on first use (apps/core/src/index.ts, lazy-object.ts), so it
 * imports the shells alone: 6,067 bytes (December 2026, with Teammate),
 * against 6.9 MB when it imported every class and route. About 330 bytes
 * above that: room for two more shells, while a static import of any module
 * of core's own work, the smallest a few kilobytes, fails. Change it here,
 * saying why in the pull request.
 */
export const startupSizeBudget = 6400;

/**
 * The most JavaScript core may import to answer a request for one of the
 * frontend's files, its page or a file its build named, in bytes: what it
 * imports as it starts, and what its fetch handler imports
 * (`staticFileModules`). Core answers those without its routes
 * (apps/core/src/entry.ts, frontend.ts), so a new copy of core answers the
 * hundred-odd files of a first load without first loading the code of
 * every route: 633,852 bytes (December 2026), against 5.2 MB when every
 * request imported the routes. About 65 KB above that: room for what
 * ordinary changes add to the settings and words it reads, while an
 * import of any of the routes' modules, which bring hundreds of kilobytes
 * with them, fails. Change it here, saying why in the pull request.
 */
export const staticFileSizeBudget = 700_000;

/**
 * The most JavaScript core may import to open a browser's connection
 * (`/rpc`) before anyone is signed in on it, in bytes (`connectionModules`):
 * what the sign-in page waits for on every first load, and every new
 * connection before its first answer. 1,707,988 bytes (December 2026),
 * against 5,209,086 when a connection loaded every route and every area
 * of a session with it. About 90 KB above that: room for ordinary changes
 * to the session check and the starters, while importing a session's
 * area or a route, each hundreds of kilobytes, fails. Change it here,
 * saying why in the pull request.
 */
export const connectionSizeBudget = 1_800_000;

/**
 * The most JavaScript core may import for a signed-in connection's first
 * round, in bytes (`firstSessionModules`): who is behind it (`whoami`) and
 * the onboarding (`onboarding.behind`), what every page signed in waits
 * for before it shows. 1,736,019 bytes (December 2026), against 4,872,920
 * when a session loaded every area as it opened. About 94 KB above that,
 * as the connection's budget leaves: room for ordinary changes to the
 * session and the onboarding's own code, while a static import of an area
 * that reaches the platform's own work (most of them, each 800 KB and
 * more beyond this) fails; a small area imported so is refused by
 * `eagerlyImported` instead. Not counted: Better Auth's SSO plugin, which
 * reading a session loads by `await import()` on every connection that
 * carries a cookie (apps/core/src/auth/auth.ts `loadSso`, 953,599 bytes):
 * with it a signed-in first round loads about 2.69 MB. Change it here,
 * saying why in the pull request.
 */
export const firstSessionSizeBudget = 1_830_000;

/**
 * The most JavaScript the app's page may load as it starts, in bytes: it
 * loaded 2,154,819 once its start came in a few files rather than a
 * hundred, each with its own imports and exports (December 2026). About
 * 70 KB above that: room for what ordinary changes add to the route tree,
 * yet under 125 KB, so a slip the size of the table library under the
 * data table still fails, for the same reason as core's budget above.
 * Change it here, saying why in the pull request.
 */
export const pageStartupSizeBudget = 2_225_000;

/**
 * The most files the app's page may load as it starts: 5 (December 2026),
 * as the build groups them (apps/web/vite.config.ts), against 116 when
 * Rolldown gave each set of pages that shares a module a file of its own.
 * Each is a request through the router and core before anything shows.
 */
export const pageStartupFilesBudget = 8;

/** The script index.html runs to preload the page's files (apps/web/boot-preload.ts). */
const bootPreload = /^\/assets\/boot-preload-[\w-]+\.js$/u;
/** index.html's module scripts and the modules it preloads, by their path. */
const pageModule =
  /<script\b[^>]*\btype="module"[^>]*\bsrc="(?<src>[^"]+)"|<link\b[^>]*\brel="modulepreload"[^>]*\bhref="(?<href>[^"]+)"/gu;

/**
 * The JavaScript the app's page loads as it starts, in `release`, each
 * file with its size, once: the module scripts index.html runs and the
 * modules it preloads, then what its preload script (apps/web/boot-preload.ts)
 * asks for at the app's addresses, run as the page runs it. That is the
 * app's entry and its route tree, with all they import statically: every
 * route's loader, its checks and what stands in its place while it loads,
 * fails or isn't found, but no route's page, which is a file of its own
 * (apps/web/vite.config.ts). A file named that the release doesn't ship
 * fails.
 */
export const pageStartupFiles = (
  { manifest, blobs }: VerifiedRelease,
  worker: string
): { name: string; size: number }[] => {
  const files = new Map(
    Object.entries(manifest.workers[worker]?.assets?.manifest ?? {})
  );
  const text = (name: string): string => {
    const file = files.get(name);
    const bytes =
      file === undefined ? undefined : blobs.get(assetKey(file.hash));
    if (bytes === undefined) {
      throw new Error(`the release lacks ${worker}'s ${name}`);
    }
    return bytes.toString("utf-8");
  };
  const scripts = [...files.keys()].filter((name) => bootPreload.test(name));
  const [script] = scripts;
  if (script === undefined || scripts.length > 1) {
    throw new Error(
      `${worker} ships ${scripts.length} preload scripts for the page, not one`
    );
  }
  const asked = [...text("/index.html").matchAll(pageModule)].map(
    ({ groups }) => String(groups?.src ?? groups?.href)
  );
  runInNewContext(text(script), {
    document: {
      createElement: () => ({}),
      head: {
        append: ({ href }: { href?: unknown }) => {
          asked.push(String(href));
        },
      },
    },
    location: { pathname: "/" },
  });
  return [...new Set(asked)].map((name) => {
    const file = files.get(name);
    if (file === undefined) {
      throw new Error(`the page loads ${name}, which ${worker} doesn't ship`);
    }
    return { name, size: file.size };
  });
};

/** The relative modules `source` imports or re-exports statically. */
const staticImportsOf = (name: string, source: string): string[] => {
  const { module, errors } = parseSync(name, source);
  const [error] = errors;
  if (error !== undefined) {
    throw new Error(`${name} doesn't parse: ${error.message}`);
  }
  return [
    ...module.staticImports.map(({ moduleRequest }) => moduleRequest.value),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest }) =>
        moduleRequest === null ? [] : [moduleRequest.value]
      )
    ),
  ].filter((request) => request.startsWith("./"));
};

/**
 * The modules `source` loads both when first used (`await import()` of a
 * literal path) and as it is evaluated (an import or a re-export that
 * isn't for types alone): what it imports that way loads with it, whatever
 * its own `await import()` says. Throws on a source that doesn't parse.
 */
export const eagerlyImported = (name: string, source: string): string[] => {
  const { module, errors } = parseSync(name, source);
  const [error] = errors;
  if (error !== undefined) {
    throw new Error(`${name} doesn't parse: ${error.message}`);
  }
  const lazy = new Set(
    module.dynamicImports.flatMap(({ moduleRequest }) => {
      const text = source.slice(moduleRequest.start, moduleRequest.end);
      return /^["'][^"']+["']$/u.test(text) ? [text.slice(1, -1)] : [];
    })
  );
  return [
    ...new Set([
      ...module.staticImports
        .filter(
          ({ entries }) =>
            entries.length === 0 || entries.some(({ isType }) => !isType)
        )
        .map(({ moduleRequest }) => moduleRequest.value),
      // A re-export of a value (`export { X } from`, `export * from`)
      // evaluates its module with this one, as an import does.
      ...module.staticExports.flatMap(({ entries }) =>
        entries.flatMap(({ moduleRequest, isType }) =>
          moduleRequest === null || isType ? [] : [moduleRequest.value]
        )
      ),
    ]),
  ].filter((request) => lazy.has(request));
};

/**
 * Where a signed-in session's areas load, each at its first call: what it
 * imports for its own evaluation can't be one of them, or that area loads
 * with every session (`eagerlyImported`).
 */
const sessionAreasSource = path.join(
  import.meta.dirname,
  "../../apps/core/src/session-rpc.ts"
);

/**
 * The modules the main module's fetch handler imports (`await import()`
 * in the value of a `fetch` property of an object it makes: its default
 * export's), by name. Throws when it finds none: a handler written another
 * way would otherwise leave the budget counting the startup alone.
 */
const fetchImportsOf = (name: string, source: string): string[] => {
  const { program, module, errors } = parseSync(name, source);
  const [error] = errors;
  if (error !== undefined) {
    throw new Error(`${name} doesn't parse: ${error.message}`);
  }
  const handlers: { start: number; end: number }[] = [];
  new Visitor({
    Property: ({ key, value }) => {
      if (key.type === "Identifier" && key.name === "fetch") {
        handlers.push(value);
      }
    },
  }).visit(program);
  const imported = module.dynamicImports
    .filter(({ start }) =>
      handlers.some((handler) => start >= handler.start && start < handler.end)
    )
    .map(({ moduleRequest }) =>
      z
        .string()
        .parse(JSON.parse(source.slice(moduleRequest.start, moduleRequest.end)))
    )
    .filter((request) => request.startsWith("./"));
  if (imported.length === 0) {
    throw new Error(
      `${name}'s fetch handler imports no module of its own by name, as an \`await import("./…")\` in a \`fetch\` property of the object it exports: what core imports to answer a request can't be followed (scripts/release/startup-size.ts)`
    );
  }
  return imported;
};

/**
 * The JavaScript modules of `worker` of `release` that `starts` import
 * statically, followed through, each with its size. An import of a
 * module the release doesn't ship fails: Cloudflare would refuse the
 * upload.
 */
const modulesReached = (
  { manifest, blobs }: VerifiedRelease,
  worker: string,
  starts: (main: string, source: (name: string) => string) => string[]
): { name: string; size: number }[] => {
  const entry = manifest.workers[worker];
  if (entry === undefined) {
    throw new Error(`the release has no ${worker}`);
  }
  const modules = new Map(entry.modules.map((module) => [module.name, module]));
  const source = (name: string): string => {
    const module = modules.get(name);
    const bytes =
      module === undefined ? undefined : blobs.get(moduleKey(module.sha256));
    if (bytes === undefined) {
      throw new Error(`the release lacks ${worker}'s ${name}`);
    }
    return bytes.toString("utf-8");
  };
  const reached = new Map<string, number>();
  const pending = starts(entry.mainModule, source).map((name) => ({
    name: path.posix.normalize(name),
    from: "the release's manifest",
  }));
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { name, from } = next;
    const module = modules.get(name);
    if (module === undefined) {
      throw new Error(`${from} imports ${name}, which ${worker} doesn't ship`);
    }
    if (module.type !== "esm" || reached.has(name)) {
      continue;
    }
    reached.set(name, module.size);
    for (const request of staticImportsOf(name, source(name))) {
      pending.push({ name: path.posix.normalize(request), from: name });
    }
  }
  return [...reached].map(([name, size]) => ({ name, size }));
};

/**
 * The JavaScript modules `worker` of `release` imports as it starts, each
 * with its size: its main module's static imports, followed through.
 */
export const startupModules = (
  release: VerifiedRelease,
  worker: string
): { name: string; size: number }[] =>
  modulesReached(release, worker, (main) => [main]);

const sourceMapSchema = z.object({ sources: z.array(z.string()) });

/**
 * The modules of `worker` holding each of `sources` (paths from the
 * repository's root), by their source maps: every one that does. Throws
 * for a source no module holds: the check would follow nothing.
 */
const modulesHolding = (
  { manifest, blobs }: VerifiedRelease,
  worker: string,
  sources: readonly string[]
): string[] => {
  const maps = (manifest.workers[worker]?.modules ?? []).flatMap(
    ({ name, type, sha256 }) => {
      const bytes =
        type === "sourcemap" ? blobs.get(moduleKey(sha256)) : undefined;
      const parsed =
        bytes === undefined
          ? undefined
          : sourceMapSchema.safeParse(JSON.parse(bytes.toString("utf-8")));
      return parsed?.success === true
        ? [{ module: name.replace(/\.map$/u, ""), held: parsed.data.sources }]
        : [];
    }
  );
  return sources.flatMap((wanted) => {
    const holding = maps
      .filter(({ held }) =>
        held.some(
          (source) => source === wanted || source.endsWith(`/${wanted}`)
        )
      )
      .map(({ module }) => module);
    if (holding.length === 0) {
      throw new Error(`no module of ${worker}'s holds ${wanted}`);
    }
    return holding;
  });
};

/**
 * What a browser's connection (`/rpc`) runs before it opens, past the
 * fetch handler: its own code, and what each copy of core starts with its
 * first request past the frontend's files (apps/core/src/entry.ts).
 */
const connectionSources = [
  "apps/core/src/rpc.ts",
  "apps/core/src/isolate-start.ts",
];

/**
 * What a signed-in connection's first round runs past the connection's
 * own code: its session (who is behind it) and the onboarding area its
 * page asks first. Every other area loads at the first call into it
 * (apps/core/src/session-rpc.ts).
 */
const firstSessionSources = [
  ...connectionSources,
  "apps/core/src/session-rpc.ts",
  "apps/core/src/onboarding/rpc.ts",
];

/**
 * The JavaScript modules `worker` of `release` imports to open a browser's
 * connection, each with its size: what it imports to answer one of the
 * frontend's files, and the modules holding `connectionSources`, with what
 * those import statically, followed through; never what a signed-in
 * session reaches, which loads only for one (apps/core/src/rpc.ts).
 */
export const connectionModules = (
  release: VerifiedRelease,
  worker: string
): { name: string; size: number }[] =>
  modulesReached(release, worker, (main, source) => [
    main,
    ...fetchImportsOf(main, source(main)),
    ...modulesHolding(release, worker, connectionSources),
  ]);

/**
 * The JavaScript modules `worker` of `release` imports for a signed-in
 * connection's first round, each with its size: what it imports to open
 * the connection, and the modules holding `firstSessionSources`, with what
 * those import statically, followed through; never an area of the session
 * the first round doesn't call, which loads at the first call into it.
 */
export const firstSessionModules = (
  release: VerifiedRelease,
  worker: string
): { name: string; size: number }[] =>
  modulesReached(release, worker, (main, source) => [
    main,
    ...fetchImportsOf(main, source(main)),
    ...modulesHolding(release, worker, firstSessionSources),
  ]);

/**
 * The JavaScript modules `worker` of `release` imports to answer a request
 * for one of the frontend's files, each with its size: what it imports as
 * it starts, and the modules its fetch handler imports, with what those
 * import statically, followed through; never what they import only when
 * a request needs it (core's routes, apps/core/src/entry.ts).
 */
export const staticFileModules = (
  release: VerifiedRelease,
  worker: string
): { name: string; size: number }[] =>
  modulesReached(release, worker, (main, source) => [
    main,
    ...fetchImportsOf(main, source(main)),
  ]);

/** The package or source folder of a source map's `source`. */
const placeOf = (source: string): string => {
  // pnpm's folder names the package even where its own source map names
  // its files oddly (drizzle-orm's `node_modules/src/…`).
  const installed = /\.pnpm\/(?<name>(?:@[^+/]+\+)?[^@/]+)@/u.exec(source);
  if (installed?.groups?.name !== undefined) {
    return installed.groups.name.replace("+", "/");
  }
  const at = source.lastIndexOf("node_modules/");
  if (at !== -1) {
    const [scope = "", name = ""] = source.slice(at + 13).split("/");
    return scope.startsWith("@") ? `${scope}/${name}` : scope;
  }
  const own =
    /(?<place>(?:apps|packages)\/[^/]+(?:\/src)?(?:\/[^/.]+(?=\/))?)/u.exec(
      source
    );
  return own?.groups?.place ?? source;
};

/**
 * What `module` of `worker` holds, from its source map: the packages and
 * folders it names the most sources of.
 */
const heldBy = (
  { manifest, blobs }: VerifiedRelease,
  worker: string,
  module: string
): string => {
  const map = manifest.workers[worker]?.modules.find(
    ({ name, type }) => name === `${module}.map` && type === "sourcemap"
  );
  const bytes =
    map === undefined ? undefined : blobs.get(moduleKey(map.sha256));
  if (bytes === undefined) {
    return "no source map";
  }
  const counts = new Map<string, number>();
  for (const source of sourceMapSchema.parse(
    JSON.parse(bytes.toString("utf-8"))
  ).sources) {
    const place = placeOf(source);
    counts.set(place, (counts.get(place) ?? 0) + 1);
  }
  return [...counts]
    .toSorted(([, a], [, b]) => b - a)
    .slice(0, 4)
    .map(([place, count]) => `${place} (${count} files)`)
    .join(", ");
};

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  const [releaseDir] = positionals;
  if (releaseDir === undefined) {
    throw new Error("usage: vp run release:startup-size <release dir>");
  }
  const release = await verifyRelease(path.resolve(releaseDir));
  const eager = eagerlyImported(
    sessionAreasSource,
    readFileSync(sessionAreasSource, "utf-8")
  );
  const atStartup = startupModules(release, "core");
  const size = atStartup.reduce((sum, module) => sum + module.size, 0);
  const all = (release.manifest.workers.core?.modules ?? [])
    .filter(({ type }) => type === "esm")
    .reduce((sum, module) => sum + module.size, 0);
  console.info(
    `Core imports ${size.toLocaleString("en")} bytes of JavaScript as it starts, in ${atStartup.length} modules, of ${all.toLocaleString("en")} it ships (budget ${startupSizeBudget.toLocaleString("en")}).`
  );
  const staticFile = staticFileModules(release, "core");
  const staticFileSize = staticFile.reduce(
    (sum, module) => sum + module.size,
    0
  );
  console.info(
    `Core imports ${staticFileSize.toLocaleString("en")} bytes of JavaScript to answer one of the frontend's files, in ${staticFile.length} modules (budget ${staticFileSizeBudget.toLocaleString("en")}).`
  );
  const connection = connectionModules(release, "core");
  const connectionSize = connection.reduce(
    (sum, module) => sum + module.size,
    0
  );
  console.info(
    `Core imports ${connectionSize.toLocaleString("en")} bytes of JavaScript to open a browser's connection, in ${connection.length} modules (budget ${connectionSizeBudget.toLocaleString("en")}).`
  );
  const firstSession = firstSessionModules(release, "core");
  const firstSessionSize = firstSession.reduce(
    (sum, module) => sum + module.size,
    0
  );
  console.info(
    `Core imports ${firstSessionSize.toLocaleString("en")} bytes of JavaScript for a signed-in connection's first round, in ${firstSession.length} modules (budget ${firstSessionSizeBudget.toLocaleString("en")}).`
  );
  const page = pageStartupFiles(release, "core");
  const pageSize = page.reduce((sum, file) => sum + file.size, 0);
  console.info(
    `The app's page loads ${pageSize.toLocaleString("en")} bytes of JavaScript as it starts, in ${page.length} files (budgets ${pageStartupSizeBudget.toLocaleString("en")} bytes, ${pageStartupFilesBudget} files).`
  );
  const failures: string[] = [];
  if (eager.length > 0) {
    failures.push(
      `apps/core/src/session-rpc.ts imports ${eager.join(", ")} as it is evaluated, which it also loads at the first call into an area: that area loads with every session. Import its types alone there (\`import type\`).`
    );
  }
  if (size > startupSizeBudget) {
    const largest = atStartup
      .toSorted((a, b) => b.size - a.size)
      .slice(0, 5)
      .map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes, mostly ${heldBy(release, "core", name)}`
      );
    failures.push(
      `Core imports ${size.toLocaleString("en")} bytes of JavaScript as it starts, over its budget of ${startupSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts).`,
      "The largest modules it imports as it starts:",
      ...largest,
      "Move a heavy import that only some requests need behind `await import()` where it's used, so it loads in a chunk of its own when a request needs it."
    );
  }
  if (staticFileSize > staticFileSizeBudget) {
    const largest = staticFile
      .toSorted((a, b) => b.size - a.size)
      .slice(0, 5)
      .map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes, mostly ${heldBy(release, "core", name)}`
      );
    failures.push(
      `Core imports ${staticFileSize.toLocaleString("en")} bytes of JavaScript to answer one of the frontend's files, over its budget of ${staticFileSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts).`,
      "The largest modules it imports for one:",
      ...largest,
      "What answers every request (apps/core/src/entry.ts, frontend.ts) imports only what the frontend's files need: import anything else in routes.ts, which loads for a request that needs it."
    );
  }
  if (connectionSize > connectionSizeBudget) {
    const largest = connection
      .toSorted((a, b) => b.size - a.size)
      .slice(0, 5)
      .map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes, mostly ${heldBy(release, "core", name)}`
      );
    failures.push(
      `Core imports ${connectionSize.toLocaleString("en")} bytes of JavaScript to open a browser's connection, over its budget of ${connectionSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts).`,
      "The largest modules it imports for one:",
      ...largest,
      "A connection's own code (apps/core/src/rpc.ts) and what each copy starts (isolate-start.ts) reach the objects they start and the session check alone: import what a signed-in session uses in session-rpc.ts, which loads only for one."
    );
  }
  if (firstSessionSize > firstSessionSizeBudget) {
    const largest = firstSession
      .toSorted((a, b) => b.size - a.size)
      .slice(0, 5)
      .map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes, mostly ${heldBy(release, "core", name)}`
      );
    failures.push(
      `Core imports ${firstSessionSize.toLocaleString("en")} bytes of JavaScript for a signed-in connection's first round, over its budget of ${firstSessionSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts).`,
      "The largest modules it imports for one:",
      ...largest,
      "A session (apps/core/src/session-rpc.ts) loads each area at the first call into it, and the onboarding area (onboarding/rpc.ts) imports what only some of its methods use where they use it: import an area's code in its entry of `sessionAreas`, or a heavy part of the onboarding's in the method that needs it."
    );
  }
  if (page.length > pageStartupFilesBudget) {
    failures.push(
      `The app's page loads ${page.length} files of JavaScript as it starts, over its budget of ${pageStartupFilesBudget} (scripts/release/startup-size.ts).`,
      "The files it loads as it starts:",
      ...page.map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes`
      ),
      "Its start comes in the files apps/web/vite.config.ts groups it into (`startChunks`): a module the start runs that no group takes gets a file of its own."
    );
  }
  if (pageSize > pageStartupSizeBudget) {
    const largest = page
      .toSorted((a, b) => b.size - a.size)
      .slice(0, 5)
      .map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes`
      );
    failures.push(
      `The app's page loads ${pageSize.toLocaleString("en")} bytes of JavaScript as it starts, over its budget of ${pageStartupSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts).`,
      "The largest files it loads as it starts:",
      ...largest,
      "A route's loader, its checks and what stands in its place (loading, failed, not found) come with the app (apps/web/vite.config.ts): import nothing heavy there. A skeleton draws with Skeleton and plain parts, never with what it stands in for, which comes with the page."
    );
  }
  if (failures.length > 0) {
    throw new Error(failures.join("\n"));
  }
}

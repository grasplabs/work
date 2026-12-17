/**
 * Core's bundle as it ships: what the release uploads (scripts/release/
 * build-release.ts), the on-prem smoke run serves (scripts/workerd-smoke.ts)
 * and the bundle tests read. Bundled as `wrangler deploy` bundles a Worker,
 * with the esbuild, unenv preset and settings of core's wrangler.jsonc
 * Wrangler uses, but split: `index.js` holds what the Worker imports as it
 * starts, and each `await import()` its own chunks, the code a module
 * shares with another chunk once. Wrangler refuses a split build ("More
 * than one entry-point found"), so core bundles here and uploads the
 * modules as they are.
 *
 * Why split: Cloudflare compiles and runs only the modules a Worker
 * imports at startup, and refuses an upload whose startup takes over 1 s of
 * CPU (10021), a figure that varies from upload to upload. In one file, the
 * code behind every `await import()` was compiled at startup too. Split, its
 * startup halved: 474 ms against 236 ms, the median of uploads of each
 * (December 2026). `scripts/release/startup-size.ts` holds what `index.js`
 * imports at startup to a budget.
 *
 * Every module lands in one directory, so each imports another by its
 * name, as a Worker's modules name each other: the chunks
 * (`chunk-<hash>.js`), the text and WebAssembly modules core's `rules`
 * make (`<sha1>-<name>`, as Wrangler names them), and each JavaScript
 * module's source map. `vp run dev` and the tests bundle core their own way
 * (Wrangler, the Workers Vitest pool), from the same sources.
 */
/* oxlint-disable require-unicode-regexp -- esbuild's filters are Go regular expressions, which take no `u` flag */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  getCloudflarePreset,
  nonPrefixedNodeModules,
} from "@cloudflare/unenv-preset";
import { build } from "esbuild";
import type { Plugin } from "esbuild";
import { defineEnv } from "unenv";
import { z } from "zod";

import { parseJsonc } from "../../scripts/jsonc.ts";

const coreDir = import.meta.dirname;
const require = createRequire(import.meta.url);
/**
 * Resolves as Wrangler's own code does: the unenv preset's aliases name
 * packages from Wrangler's place in node_modules.
 */
const wranglerRequire = createRequire(require.resolve("wrangler/package.json"));

/** The module a Worker's upload names as its main one. */
export const mainModule = "index.js";

/** How esbuild names a chunk: `chunk-<hash>.js`. */
const chunkNames = "chunk-[hash]";

/** Whether `file` is one of the bundle's chunks (`chunkNames`). */
export const isChunk = (file: string): boolean =>
  /^chunk-[A-Z0-9]+\.js$/u.test(file);

/** What of core's wrangler.jsonc its bundle is built with. */
const bundling = z.looseObject({
  main: z.string(),
  compatibility_date: z.string(),
  compatibility_flags: z.array(z.string()).default([]),
  minify: z.boolean().default(false),
  keep_names: z.boolean().default(true),
  define: z.record(z.string(), z.string()).default({}),
  alias: z.record(z.string(), z.string()).default({}),
  rules: z
    .array(
      z.strictObject({
        type: z.enum(["Text", "Data", "CompiledWasm"]),
        globs: z.array(z.string()),
        fallthrough: z.boolean().default(false),
      })
    )
    .default([]),
  durable_objects: z
    .object({
      bindings: z.array(z.object({ name: z.string(), class_name: z.string() })),
    })
    .default({ bindings: [] }),
  workflows: z.array(z.object({ class_name: z.string() })).default([]),
});

/** Core's bundling settings, from its wrangler.jsonc. */
export const coreBundling = (): z.infer<typeof bundling> =>
  bundling.parse(
    parseJsonc(readFileSync(path.join(coreDir, "wrangler.jsonc"), "utf-8"))
  );

type Rule = z.infer<typeof bundling>["rules"][number];

/** Wrangler's own module rules, after a Worker's own (its `DEFAULT_MODULE_RULES`). */
const defaultRules: Rule[] = [
  {
    type: "Text",
    globs: ["**/*.txt", "**/*.html", "**/*.sql"],
    fallthrough: false,
  },
  { type: "Data", globs: ["**/*.bin"], fallthrough: false },
  {
    type: "CompiledWasm",
    globs: ["**/*.wasm", "**/*.wasm?module"],
    fallthrough: false,
  },
];

/**
 * The rules that apply, in order, as Wrangler's `parseRules` takes them: a
 * Worker's own, then Wrangler's; a rule without `fallthrough` ends its
 * type, so no later rule of that type applies.
 */
const effectiveRules = (rules: readonly Rule[]): Rule[] => {
  const ended = new Set<Rule["type"]>();
  return [...rules, ...defaultRules].filter((rule) => {
    if (ended.has(rule.type)) {
      return false;
    }
    if (!rule.fallthrough) {
      ended.add(rule.type);
    }
    return true;
  });
};

/** A glob as Wrangler matches an import against it (`glob-to-regexp`). */
const globPattern = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split("*")
      .map((part) => part.replaceAll(/[.+^${}()|[\]\\?/]/gu, "\\$&"))
      .join(".*")}$`
  );

/**
 * Text, data and WebAssembly imports as modules of their own beside the
 * bundle, named by their contents' SHA-1 and their file's name, as
 * Wrangler's module collector names them, and written into `outDir`.
 */
const moduleRules = (rules: readonly Rule[], outDir: string): Plugin => ({
  name: "core-module-rules",
  setup(pluginBuild) {
    for (const { globs } of effectiveRules(rules)) {
      for (const glob of globs) {
        pluginBuild.onResolve({ filter: globPattern(glob) }, async (args) => {
          if (args.pluginData === "rule") {
            return null;
          }
          const request = args.path.replace(/\?.*$/u, "");
          const resolved = await pluginBuild.resolve(request, {
            kind: args.kind,
            importer: args.importer,
            resolveDir: args.resolveDir,
            pluginData: "rule",
          });
          const file =
            resolved.errors.length === 0 && resolved.path !== ""
              ? resolved.path
              : path.join(args.resolveDir, request);
          const bytes = readFileSync(file);
          const name = `${createHash("sha1").update(bytes).digest("hex")}-${path.basename(request)}`;
          writeFileSync(path.join(outDir, name), bytes);
          return { path: `./${name}`, external: true };
        });
      }
    }
  },
});

/**
 * Each import named in `alias` resolved as Node resolves its target from
 * core's folder, as Wrangler takes a Worker's `alias`.
 */
const aliases = (alias: Record<string, string>): Plugin => ({
  name: "core-alias",
  setup(pluginBuild) {
    const names = Object.keys(alias);
    if (names.length === 0) {
      return;
    }
    const pattern = new RegExp(
      names
        .map((name) => name.replaceAll(/[.+^${}()|[\]\\?/*]/gu, "\\$&"))
        .join("|")
    );
    pluginBuild.onResolve({ filter: pattern }, (args) => {
      const target = alias[args.path];
      return target === undefined
        ? undefined
        : { path: require.resolve(target, { paths: [coreDir] }) };
    });
  },
});

/** `cloudflare:` modules are the runtime's own. */
const cloudflareModules: Plugin = {
  name: "core-cloudflare-modules",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^cloudflare:/ }, () => ({
      external: true,
    }));
  },
};

/**
 * Node's built-in modules under `nodejs_compat`, as Wrangler's
 * `hybrid-nodejs_compat` plugin takes them: the Cloudflare unenv preset's
 * aliases for core's date and flags (the runtime's own modules stay
 * external, the rest polyfilled), and a `require()` of a built-in as an
 * import of it.
 */
const nodeCompat = (
  compatibilityDate: string,
  compatibilityFlags: string[]
): Plugin => ({
  name: "core-nodejs-compat",
  setup(pluginBuild) {
    const { alias, inject, external, polyfill } = defineEnv({
      presets: [
        getCloudflarePreset({ compatibilityDate, compatibilityFlags }),
        // Wrangler's own: debug's Node build rather than unenv's stub.
        { alias: { debug: "debug" } },
      ],
      npmShims: true,
    }).env;
    const builtIn = new RegExp(
      `^(?:${nonPrefixedNodeModules.join("|")}|node:.+)$`
    );
    pluginBuild.onResolve({ filter: builtIn }, (args) =>
      args.kind === "require-call"
        ? { path: args.path, namespace: "node-built-in-modules" }
        : undefined
    );
    pluginBuild.onLoad(
      { filter: /.*/, namespace: "node-built-in-modules" },
      (args) => ({
        contents: `import libDefault from ${JSON.stringify(args.path)};\nmodule.exports = libDefault;`,
        loader: "js",
      })
    );

    const aliased = new Map<string, string>();
    for (const [name, target] of Object.entries(alias)) {
      try {
        aliased.set(name, wranglerRequire.resolve(target));
      } catch {
        // Not installed: imported as it is, as Wrangler does.
      }
    }
    if (aliased.size > 0) {
      const aliasPattern = new RegExp(
        `^(?:${[...aliased.keys()].map((name) => name.replaceAll(/[.+^${}()|[\]\\?/*]/gu, "\\$&")).join("|")})$`
      );
      pluginBuild.onResolve({ filter: aliasPattern }, (args) => {
        const target = alias[args.path] ?? "";
        if (
          args.kind === "require-call" &&
          (target.startsWith("unenv/npm/") || target.startsWith("unenv/mock/"))
        ) {
          return { path: args.path, namespace: "required-unenv-alias" };
        }
        return {
          path: aliased.get(args.path) ?? args.path,
          external: external.includes(target),
        };
      });
      pluginBuild.onLoad(
        { filter: /.*/, namespace: "required-unenv-alias" },
        (args) => {
          // Imported by its name from its own folder, never by a path of
          // this checkout's: esbuild hashes what a module says into its
          // chunk's name, which must come out the same in every checkout.
          const target = aliased.get(args.path) ?? args.path;
          return {
            contents: `import * as esm from ${JSON.stringify(`./${path.basename(target)}`)};
module.exports = Object.entries(esm)
  .filter(([key]) => key !== "default")
  .reduce((cjs, [key, value]) => Object.defineProperty(cjs, key, { value, enumerable: true }), "default" in esm ? esm.default : {});`,
            loader: "js",
            resolveDir: path.dirname(target),
          };
        }
      );
    }

    // Wrangler injects the globals the preset polyfills; on core's date
    // and flags the runtime has them all.
    if (Object.keys(inject).length > 0 || polyfill.length > 0) {
      throw new Error(
        `The unenv preset polyfills globals on core's date and flags (${[...Object.keys(inject), ...polyfill].join(", ")}): inject them as Wrangler's hybrid-nodejs_compat plugin does`
      );
    }
  },
});

/**
 * Bundles core into `outDir` (emptied first): `index.js`, its chunks, the
 * modules core's rules make, and each JavaScript module's source map.
 * `entry` and `alias` stand in for core's own, and `minify` for core's
 * setting (the bundle tests' fixtures and stubs). Core's own entry must
 * export every Durable Object and Workflow class its config binds, as
 * Wrangler checks: a build that fails says which, where Cloudflare would
 * refuse the upload.
 */
export const bundleCore = async (
  outDir: string,
  {
    entry,
    alias = {},
    minify,
  }: { entry?: string; alias?: Record<string, string>; minify?: boolean } = {}
): Promise<void> => {
  const config = coreBundling();
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const nodeEnv = JSON.stringify("production");
  const { metafile } = await build({
    absWorkingDir: coreDir,
    entryPoints: { index: path.resolve(coreDir, entry ?? config.main) },
    outdir: outDir,
    bundle: true,
    splitting: true,
    format: "esm",
    chunkNames,
    minify: minify ?? config.minify,
    keepNames: config.keep_names,
    sourcemap: true,
    metafile: true,
    // Wrangler's (`COMMON_ESBUILD_OPTIONS`, `getBuildConditions`).
    target: "es2024",
    supported: { "import-source": true, using: true },
    loader: { ".js": "jsx", ".mjs": "jsx", ".cjs": "jsx" },
    conditions: ["workerd", "worker", "browser"],
    define: {
      // Workers have `navigator` on core's date, which Wrangler states.
      "navigator.userAgent": JSON.stringify("Cloudflare-Workers"),
      "process.env.NODE_ENV": nodeEnv,
      "global.process.env.NODE_ENV": nodeEnv,
      "globalThis.process.env.NODE_ENV": nodeEnv,
      ...config.define,
    },
    plugins: [
      aliases({ ...config.alias, ...alias }),
      moduleRules(config.rules, outDir),
      nodeCompat(config.compatibility_date, config.compatibility_flags),
      cloudflareModules,
    ],
    logLevel: "error",
  });
  if (entry !== undefined) {
    return;
  }
  const exported = new Set(
    metafile.outputs[
      path
        .relative(coreDir, path.join(outDir, mainModule))
        .split(path.sep)
        .join("/")
    ]?.exports
  );
  const missing = [
    ...config.durable_objects.bindings,
    ...config.workflows,
  ].flatMap(({ class_name: name }) => (exported.has(name) ? [] : [name]));
  if (missing.length > 0) {
    throw new Error(
      `Core's entry (${config.main}) doesn't export ${missing.join(", ")}, which its wrangler.jsonc binds: export each from it.`
    );
  }
};

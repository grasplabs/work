// What runs in isolates of its own, each bundled into one module: the
// compiler, Ultracite, the checker, the spec reader, and an App's call
// runtime with its hardening.

import { builtinModules } from "node:module";

import { build } from "vite-plus";
import type { Plugin, InlineConfig } from "vite-plus";

import { production } from "./build-bundler.ts";
import { chunksOf } from "./build-chunks.ts";
import { root, path, runtime } from "./build-sources.ts";
import { kitModule, compilerAssets, typesModule } from "./src/kit.ts";
import { ultraciteConfig } from "./ultracite-config.ts";

/** Node's built-ins, which the isolate has through `nodejs_compat`. */
const nodeBuiltins = [
  /^node:/u,
  ...builtinModules.filter((name) => !name.startsWith("_")),
];

/**
 * How App code is linted and formatted (`#ultracite-config`), worked out
 * here, where Ultracite's presets load (ultracite-config.ts), into a module
 * of Ultracite's bundle: the isolate only reads it.
 */
const ultraciteConfigModule: Plugin = {
  name: "ultracite-config",
  enforce: "pre",
  resolveId: (id) => (id === "#ultracite-config" ? "\0ultracite-config" : null),
  load: (id) =>
    id === "\0ultracite-config"
      ? `export default ${JSON.stringify(ultraciteConfig())};`
      : null,
};

/**
 * How the compiler's and Ultracite's bundles are built: one module each,
 * written in ASCII alone (V8 holds a module's source as one byte a
 * character only then, two otherwise, and these are megabytes).
 */
const isolateBuild = (entry: string, plugins: Plugin[]): InlineConfig => ({
  configFile: false,
  root,
  logLevel: "warn",
  mode: "production",
  resolve: { conditions: ["workerd", "worker", "browser"] },
  ssr: {
    noExternal: true,
    target: "webworker",
    // Production's, whatever `NODE_ENV` is (`kitResolve`).
    resolve: { conditions: ["workerd", "worker", "browser", "production"] },
  },
  define: production,
  plugins,
  build: {
    ssr: entry,
    write: false,
    // Rolldown's (`output.minify`), to write it in ASCII.
    minify: false,
    target: "es2022",
    rolldownOptions: {
      // oxc's WebAssembly is a module of the isolate: the compiler's
      // transform's and parser's, Ultracite's lint's and format's.
      external: ["cloudflare:workers", "#kit", "./oxc.wasm", ...nodeBuiltins],
      output: {
        minify: {
          compress: true,
          mangle: true,
          codegen: { asciiOnly: true },
        },
        format: "es",
        codeSplitting: false,
        paths: { "#kit": kitModule },
      },
    },
  },
});

/** The one module `config` builds to, named `what` where it doesn't. */
const oneModule = async (
  config: InlineConfig,
  what: string
): Promise<string> => {
  const [chunk, ...rest] = chunksOf(await build(config));
  if (chunk === undefined || rest.length > 0) {
    throw new Error(`${what} should build to one module`);
  }
  return chunk.code;
};

/**
 * What TanStack's route generator (src/route-tree.ts) imports but never
 * calls in the compiler: Prettier, for a route tree's formatting
 * (`enableRouteTreeFormatting` is off), jiti, for a virtual routes config
 * file (an App has none), and babel-dead-code-elimination, which
 * TanStack's router-utils re-exports for the router plugin's code splitting
 * and which loads @babel/traverse with a runtime `require`. Each stands in
 * as a module that throws if anything calls it, so a generator release
 * that starts to fails its first build here, never silently.
 */
const routeGeneratorStandIns: Record<string, string[]> = {
  prettier: ["format"],
  jiti: ["createJiti"],
  "babel-dead-code-elimination": [
    "deadCodeElimination",
    "findReferencedIdentifiers",
  ],
};

const standInPrefix = "\0route-generator-stand-in:";

const routeGeneratorStandIn: Plugin = {
  name: "route-generator-stand-in",
  enforce: "pre",
  resolveId: (id) =>
    Object.hasOwn(routeGeneratorStandIns, id) ? `${standInPrefix}${id}` : null,
  load: (id) => {
    if (!id.startsWith(standInPrefix)) {
      return null;
    }
    const name = id.slice(standInPrefix.length);
    const exported = routeGeneratorStandIns[name] ?? [];
    const stub = `() => { throw new Error(${JSON.stringify(`The route generator called ${name}, which the compiler leaves out (build-isolates.ts)`)}); }`;
    return [
      ...exported.map((each) => `export const ${each} = ${stub};`),
      "export default {};",
    ].join("\n");
  },
};

/**
 * The compiler's main module. It imports what it knows of the kit (`#kit`)
 * as a module of its own, `kit.json`, which the isolate is started with:
 * most of it is the type check's declarations, which the compiler's code
 * doesn't need to carry.
 */
export const buildCompiler = async (): Promise<string> =>
  await oneModule(
    isolateBuild("src/worker.ts", [routeGeneratorStandIn]),
    "The compiler"
  );

/**
 * The spec reader's module (src/spec-reader.ts), which core runs in a
 * fresh isolate of its own for each read of a vendor's OpenAPI spec. It
 * runs without Node.js compatibility.
 */
export const buildSpecReader = async (): Promise<string> =>
  await oneModule(isolateBuild("src/spec-reader.ts", []), "The spec reader");

/**
 * Ultracite's lint and format (src/ultracite-worker.ts), a module of its
 * own that core runs in an isolate of its own, with oxc.wasm: it isn't
 * loaded by an isolate that only builds, nor read by core but to start
 * one that lints.
 */
export const buildUltracite = async (): Promise<string> =>
  await oneModule(
    isolateBuild("src/ultracite-worker.ts", [ultraciteConfigModule]),
    "Ultracite's lint"
  );

/**
 * The type checker's module (src/checker.ts), which core runs in an
 * isolate of its own beside the compiler's, with tsrs's WebAssembly and
 * the kit's types as modules of their own. It runs without Node.js
 * compatibility.
 */
export const buildChecker = async (): Promise<string> => {
  const config: InlineConfig = {
    configFile: false,
    root,
    logLevel: "warn",
    mode: "production",
    resolve: { conditions: ["workerd", "worker", "browser"] },
    ssr: { noExternal: true, target: "webworker" },
    define: production,
    build: {
      ssr: "src/checker.ts",
      write: false,
      minify: true,
      target: "es2022",
      rolldownOptions: {
        external: [
          "cloudflare:workers",
          "#types",
          "./tsrs.wasm",
          `./${compilerAssets.types}`,
        ],
        output: {
          format: "es",
          codeSplitting: false,
          paths: { "#types": typesModule },
        },
      },
    },
  };
  return await oneModule(config, "The type checker");
};

/**
 * The call runtime's module (the runtime's src/app/isolate/call-runtime.ts),
 * which core adds to every isolate of an App's server functions, whatever SDK
 * the App's release sealed: `node:async_hooks` is the isolate's own
 * (`nodejs_als`).
 */
export const buildCallRuntime = async (): Promise<string> =>
  await oneModule(
    isolateBuild(path.join(runtime, "src/app/isolate/call-runtime.ts"), []),
    "The call runtime"
  );

/**
 * The hardening module (the runtime's src/app/isolate/hardening.ts), which
 * core adds to every isolate of an App's server functions before the call
 * runtime, with Hardened JavaScript (SES) bundled in.
 */
export const buildHardening = async (): Promise<string> =>
  await oneModule(
    isolateBuild(path.join(runtime, "src/app/isolate/hardening.ts"), []),
    "The hardening module"
  );

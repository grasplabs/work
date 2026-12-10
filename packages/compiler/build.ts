/**
 * Builds the App compiler into dist/, once per release at core's build
 * time: the kit's modules, what the compiler needs to know of the kit, and
 * the compiler that runs in its own isolate. Core imports the result
 * through `#isolate`.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import nativePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { connectorCatalogSource } from "@grasp-os/runtime/host";
import {
  EXIT_CRASHED,
  NotFoundError,
  makeRequest,
  memoryFileSystem,
  parseReply,
  runTsc,
} from "@tsrs/wasm/core";
import type {
  FileStat,
  HostFileSystem,
  Diagnostic as TscDiagnostic,
} from "@tsrs/wasm/core";
import { parse as parseImports } from "es-module-lexer/js";
import { rolldown } from "rolldown";
import type { Plugin as RolldownPlugin } from "rolldown";
import { dts } from "rolldown-plugin-dts";
import { ResolverFactory } from "rolldown/experimental";
import { __unstable__loadDesignSystem } from "tailwindcss";
import { build, parseSync } from "vite-plus";
import type { InlineConfig, Plugin, Rolldown } from "vite-plus";
import { z } from "zod";

import {
  buildConnectorBuilder,
  chunksOf,
  esbuildWasm,
  production,
} from "./build-connector-builder.ts";
import { withBuildLock } from "./build-lock.ts";
import { oxcWasm, oxcWasmModule } from "./oxc-wasm/wasm.ts";
import { NodeModule } from "./pinned-wasm.ts";
import { serverSdkImports } from "./src/app-code.ts";
import { withBrotliTwins } from "./src/brotli.ts";
import { extractCandidates } from "./src/candidates.ts";
import { compileReact } from "./src/compile.ts";
import { sdkEntries as connectorSdkEntries } from "./src/connector-imports.ts";
import { generatedWorkflowSdkImports, sdkImports } from "./src/imports.ts";
import {
  compilerAssets,
  iconFactory,
  kitFilePath,
  kitModule,
  typesModule,
  kitModuleName,
  kitPeers,
  kitStylesheet,
  previewRefresh,
  previewRuntime,
  serverRunner,
  routerSpecifier,
  pageRuntime,
  pageSdk,
  sdkRoot,
  compilerLock,
} from "./src/kit.ts";
import type { Kit, KitFiles, KitModules } from "./src/kit.ts";
import { startOxc } from "./src/oxc.ts";
import { compilerOptions, kitTypesOf, serverLibs } from "./src/type-check.ts";
import type { KitTypesIndex } from "./src/type-check.ts";
import { tsrsWasm, tsrsWasmNotice } from "./tsrs-wasm/wasm.ts";
import { ultraciteConfig } from "./ultracite-config.ts";

/**
 * This build names every file with `/` between its parts, on Windows too
 * (`C:/grasp/…`), as tsrs, Vite and the kit's types do: one file, one
 * name, so the files tsrs reads match those the build hands it. Paths
 * Node gives in Windows's form (`C:\grasp\…`) are named so here.
 */
const path = nativePath.posix;
const posixPath = (file: string): string =>
  file.split(nativePath.sep).join("/");
const realPath = (file: string): string => posixPath(realpathSync(file));

const root = posixPath(import.meta.dirname);
const dist = path.join(root, "dist");
const modules = path.join(root, "node_modules");
const appKit = realPath(path.join(modules, "@grasp-os/app-kit"));
const sdk = realPath(path.join(modules, "@grasp-os/sdk"));
/**
 * The runtime the SDK re-exports, as the SDK depends on it: what every
 * module of the kit is built from, App code's SDK entries included.
 */
const runtime = realPath(path.join(sdk, "node_modules/@grasp-os/runtime"));
/** The SDK's connector catalog: the release's connectors, as types. */
const catalogFile = path.join(runtime, "src/app/connector-catalog.gen.ts");
/**
 * The runtime's own dependency: its types name `@grasp-os/shared`'s (a
 * workflow's `Json`, a run's errors), so the kit's type chunks
 * carry what they name of it, or a check would read each as `any`.
 */
const shared = realPath(path.join(runtime, "node_modules/@grasp-os/shared"));
/** The platform's own packages the kit's types come from, by name. */
const ownPackages: Readonly<Record<string, string>> = {
  "@grasp-os/sdk": sdk,
  "@grasp-os/runtime": runtime,
  "@grasp-os/app-kit": appKit,
  "@grasp-os/shared": shared,
};
const require = createRequire(path.join(root, "package.json"));

/**
 * React DOM's server rendering, which the kit provides as a file of its
 * own (`kitChunks`): only a page whose packages render to a string loads
 * it, never every page as the rest of React.
 */
const reactServer = "react-dom/server";
/** The modules of React and React DOM the kit provides but its server rendering, by specifier. */
const reactSpecifiers = kitPeers.filter(
  (specifier) => specifier !== reactServer
);
/** What App code may import besides `@grasp-os/app-kit` and lucide-react icons. */
const reactImports = ["react", "react/jsx-runtime"];

// A package.json, as far as the build reads it.
const manifestSchema = z.object({
  exports: z
    .record(
      z.string(),
      z.union([
        z.string(),
        z.object({
          style: z.string().optional(),
          default: z.string().optional(),
        }),
      ])
    )
    .optional(),
  module: z.string().optional(),
});

const readText = (file: string): string => readFileSync(file, "utf-8");

const manifestOf = (dir: string) =>
  manifestSchema.parse(JSON.parse(readText(path.join(dir, "package.json"))));

const exportsOf = (dir: string) => manifestOf(dir).exports ?? {};

/**
 * A test or a declaration among the kit's sources: no part of a release.
 * It is never a module of the kit, so never sent to a page, and the
 * compiler doesn't read it either: adding or changing one builds the same
 * release.
 */
const notShipped = /\.(?:test|d)\.tsx?$/u;

/**
 * Every source file under a directory that a release is built from, by
 * path: a listing's order is the file system's, which differs between
 * machines and would order what the build makes of them.
 */
const sourcesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf-8" })
    .filter((file) => /\.tsx?$/u.test(file) && !notShipped.test(file))
    .map((file) => path.join(dir, posixPath(file)))
    .toSorted();

/** A kit module's entry: its specifier and the file or virtual module it is. */
interface Entry {
  specifier: string;
  id: string;
}

/**
 * `@grasp-os/app-kit`'s exports that are one module each, not a folder of them:
 * the form helpers (`Form`, `TextField`, …) pages render the SDK's
 * forms with.
 */
const appKitSingleExports: ReadonlySet<string> = new Set([
  "./form",
  // The code block's highlighter: JSX, where the rest of lib/ is TypeScript.
  "./lib/highlighter",
]);

/**
 * `@grasp-os/app-kit`: one module per file its exports (`./components/*`, …)
 * cover, and its single-module exports (`appKitSingleExports`).
 */
const appKitEntries = (): Entry[] =>
  Object.entries(exportsOf(appKit)).flatMap(([key, target]) => {
    if (appKitSingleExports.has(key) && typeof target === "string") {
      return [
        {
          specifier: `@grasp-os/app-kit/${key.slice(2)}`,
          id: path.join(appKit, target),
        },
      ];
    }
    if (!key.endsWith("/*") || typeof target !== "string") {
      return [];
    }
    const [prefix = "", suffix = ""] = target.split("*");
    const dir = path.join(appKit, prefix);
    // By name, not in the file system's order (`sourcesIn`).
    const files = existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith(suffix) && !notShipped.test(file))
          .toSorted()
      : [];
    return files.map((file) => ({
      specifier: `@grasp-os/app-kit/${key.slice(2, -1)}${file.slice(0, -suffix.length)}`,
      id: path.join(dir, file),
    }));
  });

/**
 * recharts, which the kit's chart draws with: App code imports its charts
 * and their parts from it as the chart's docs do (`import { Bar, BarChart }
 * from "recharts"`), and gets the kit's own copy, the one the chart's
 * tooltip and legend share their state with. A second copy of its own, as
 * an approved package, would draw nothing inside the kit's ChartContainer.
 */
const chartsSpecifier = "recharts";

/** recharts' ES module build, from the kit's dependencies. */
const chartsEntry = (): Entry => {
  const dir = realPath(path.join(appKit, "node_modules", chartsSpecifier));
  const { module } = manifestOf(dir);
  if (module === undefined) {
    throw new Error("recharts has no ES module build");
  }
  return { specifier: chartsSpecifier, id: path.join(dir, module) };
};

/** A specifier of one of the platform's own packages: its name and subpath. */
const ownSpecifier = /^(?<name>@grasp-os\/[^/]+)(?:\/(?<subpath>.+))?$/u;

/** The name and subpath (`""` for the root) of an own package's specifier. */
const ownModuleOf = (
  specifier: string
): { name: string; subpath: string } | undefined => {
  const groups = ownSpecifier.exec(specifier)?.groups;
  return groups?.name === undefined
    ? undefined
    : { name: groups.name, subpath: groups.subpath ?? "" };
};

/**
 * What `subpath` (`.`, `./components/button`) is among `exported`: by its
 * own key, or by a pattern's (`./components/*`).
 */
const exportTarget = (
  exported: ReturnType<typeof exportsOf>,
  subpath: string
): string | undefined => {
  const exact = Object.hasOwn(exported, subpath)
    ? exported[subpath]
    : undefined;
  if (typeof exact === "string") {
    return exact;
  }
  for (const [key, target] of Object.entries(exported)) {
    const [prefix = "", suffix] = key.split("*");
    if (
      suffix !== undefined &&
      typeof target === "string" &&
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix)
    ) {
      return target.replace(
        "*",
        subpath.slice(prefix.length, subpath.length - suffix.length)
      );
    }
  }
  return undefined;
};

/** The source file an own package's specifier names, by its exports. */
const ownSourceOf = (specifier: string): string | undefined => {
  const named = ownModuleOf(specifier);
  if (named === undefined) {
    return undefined;
  }
  const dir = Object.hasOwn(ownPackages, named.name)
    ? ownPackages[named.name]
    : undefined;
  const target =
    dir === undefined
      ? undefined
      : exportTarget(
          exportsOf(dir),
          named.subpath === "" ? "." : `./${named.subpath}`
        );
  if (dir === undefined || target === undefined) {
    throw new Error(`The kit's types have no module ${specifier}`);
  }
  return path.join(dir, target);
};

/**
 * The kit's modules built from one of the runtime's files rather than a
 * package export: the preview kit's own, which no package exports (React
 * Fast Refresh hooks into React as it loads, which no other page may
 * have), and the host as an App's server isolate gets it, its runner
 * alone (`serverRunner`, kit.ts).
 */
const runtimeFiles: Readonly<Record<string, string>> = {
  [previewRuntime]: "src/app/preview-runtime.ts",
  [previewRefresh]: "src/app/preview-refresh.ts",
  [serverRunner]: "src/app/runner.ts",
};

/** The runtime file a kit module no package exports is built from, if it is one. */
const runtimeFileOf = (specifier: string): string | undefined => {
  const file = Object.hasOwn(runtimeFiles, specifier)
    ? runtimeFiles[specifier]
    : undefined;
  return file === undefined ? undefined : path.join(runtime, file);
};

/** The source a kit module is built from: an own package's export, or a runtime file. */
const kitSourceOf = (specifier: string): string => {
  const file = runtimeFileOf(specifier) ?? ownSourceOf(specifier);
  if (file === undefined) {
    throw new Error(`The kit has no module ${specifier}`);
  }
  return file;
};

/**
 * The page modules of the SDK and the runtime: the SDK's root and React
 * hooks App code imports, and the runtime that renders a page in its
 * frame and mounts the session client (see kit.ts). The SDK re-exports
 * the runtime, so all share the client's module, and the provider the
 * runtime mounts is the one the hooks read.
 */
const sdkEntries = (extra: readonly string[] = []): Entry[] =>
  [sdkRoot, pageSdk, pageRuntime, ...extra].map((specifier) => ({
    specifier,
    id: kitSourceOf(specifier),
  }));

/**
 * lucide-react's icons: each export name App code imports one by, the
 * name of its icon, and each icon's data (`Kit.iconData`), as its own
 * module has it. Its index re-exports every icon module, one line each:
 * `export { default as A, default as B } from './icons/a.mjs';`. Icons
 * are no modules of the kit's: a page's are a module of its build
 * (`pageIcons`), made from their data.
 */
const lucideIcons = async (): Promise<Pick<Kit, "icons" | "iconData">> => {
  const dir = realPath(path.join(modules, "lucide-react"));
  const index = path.join(dir, manifestOf(dir).module ?? "");
  const lines = readText(index).matchAll(
    /^export \{ (?<names>[^}]+) \} from '\.\/icons\/(?<file>[\w-]+)\.mjs';$/gmu
  );
  const icons: Kit["icons"] = {};
  const files = new Set<string>();
  for (const [, names = "", file = ""] of lines) {
    files.add(file);
    for (const name of names.split(", ")) {
      icons[name.split(" as ").at(-1) ?? name] = file;
    }
  }
  if (files.size === 0) {
    throw new Error(`No icons found in ${index}`);
  }
  const iconData: Kit["iconData"] = {};
  const iconSchema = z.object({
    __iconData: z.looseObject({ name: z.string() }),
  });
  for (const file of files) {
    const url = pathToFileURL(
      path.join(path.dirname(index), "icons", `${file}.mjs`)
    );
    // oxlint-disable-next-line no-await-in-loop -- each loads in a moment, from disk
    const { __iconData: data } = iconSchema.parse(await import(url.href));
    iconData[file] = JSON.stringify(data);
  }
  return { icons, iconData };
};

/**
 * The kit's module of lucide-react (`iconFactory`): its `createLucideIcon`
 * alone, which draws every icon from its data, as the kit's components'
 * do, with the one `LucideProvider` context they share.
 */
const iconFactoryId = "\0kit-icon-factory";

const iconFactoryModule: Plugin = {
  name: "kit-icon-factory",
  resolveId: (id) => (id === iconFactoryId ? id : null),
  load: (id) =>
    id === iconFactoryId
      ? 'export { createLucideIcon } from "lucide-react";'
      : null,
};

/**
 * What the preview kit is built as (spec 19.2.1): React's development
 * builds, the only ones React Fast Refresh works with, whatever `NODE_ENV`
 * the building process has, as for `production`.
 */
const development = {
  "process.env.NODE_ENV": JSON.stringify("development"),
};

/** Which kit a build is of: the one every page loads, or a preview's. */
type KitProfile = "production" | "preview";

/**
 * The export conditions the kit's packages resolve by, the production ones
 * whatever `NODE_ENV` is (see `production`). Vite picks `development` or
 * `production` by `NODE_ENV`, and some packages (Radix, under cmdk) ship
 * a build for each.
 */
const kitResolve = {
  conditions: ["module", "browser", "production"],
};

/** The preview kit's export conditions: the development ones (see `kitResolve`). */
const previewKitResolve = {
  conditions: ["module", "browser", "development"],
};

/**
 * A CommonJS package as it loads in production, or in development for
 * the preview kit (see `production`).
 */
const requireAs = (
  specifier: string,
  mode: "production" | "development"
): unknown => {
  const { NODE_ENV: before } = process.env;
  process.env.NODE_ENV = mode;
  try {
    // Not a copy this process loaded earlier, under its own NODE_ENV.
    Reflect.deleteProperty(require.cache, require.resolve(specifier));
    return require(specifier);
  } finally {
    if (before === undefined) {
      Reflect.deleteProperty(process.env, "NODE_ENV");
    } else {
      process.env.NODE_ENV = before;
    }
  }
};

/** The one module every specifier of React's (`reactSpecifiers`) is built from (`reactFamily`). */
const reactFamilyId = "\0kit-react";
const identifier = /^[A-Za-z_$][\w$]*$/u;

/**
 * React's packages are CommonJS, whose exports a bundler can't list, so
 * they come in as one ES module that re-exports what each exports under
 * Node, in production, or in development for the preview kit. One module
 * for all of them: they ship as one file (`kitChunks`), which a page's
 * import map names for each of their specifiers, so those share its
 * exports and its default, every package's exports in one object. That
 * changes nothing an import reads, as every name two of them export is
 * the same value (checked here: `version`, `Fragment`), and a default
 * import reads names off its object.
 */
const reactFamily = (mode: "production" | "development"): Plugin => ({
  name: "kit-react",
  resolveId: (id) => (id === reactFamilyId ? id : null),
  load: (id) => {
    if (id !== reactFamilyId) {
      return null;
    }
    const exported: Record<string, unknown> = {};
    for (const specifier of reactSpecifiers) {
      const own = z
        .record(z.string(), z.unknown())
        .parse(requireAs(specifier, mode));
      for (const [name, value] of Object.entries(own)) {
        if (
          Object.hasOwn(exported, name) &&
          !Object.is(exported[name], value)
        ) {
          throw new Error(
            `${specifier} exports ${name} as another value than the rest of React does.`
          );
        }
        exported[name] = value;
      }
    }
    const names = Object.keys(exported).filter(
      (name) => identifier.test(name) && name !== "default"
    );
    return `${reactSpecifiers.map((specifier, index) => `import m${index} from "${specifier}";`).join("\n")}
const m = Object.assign({}, ${reactSpecifiers.map((_, index) => `m${index}`).join(", ")});
if (m.jsxDEV === undefined) m.jsxDEV = m.jsx;
export const { ${names.join(", ")} } = m;
export default m;`;
  },
});

/** The module `reactServer` is built from (`reactServerModule`). */
const reactServerId = "\0kit-react-server";

/**
 * React DOM's server rendering as an ES module: its browser build, which
 * renders to a string or a web stream and needs nothing of Node.js. Its
 * names are those its facade, a CommonJS module, assigns to `exports`,
 * read from its syntax: loaded, it opens a MessageChannel that would
 * keep this build's process running.
 */
const reactServerModule: Plugin = {
  name: "kit-react-server",
  resolveId: (id) => (id === reactServerId ? id : null),
  load: (id) => {
    if (id !== reactServerId) {
      return null;
    }
    const facade = require.resolve(`${reactServer}.browser`);
    const names = [
      ...new Set(
        parseSync(facade, readText(facade)).program.body.flatMap(
          (statement) => {
            const assigned: unknown =
              statement.type === "ExpressionStatement"
                ? statement.expression
                : undefined;
            if (
              typeof assigned !== "object" ||
              assigned === null ||
              Reflect.get(assigned, "type") !== "AssignmentExpression"
            ) {
              return [];
            }
            const target: unknown = Reflect.get(assigned, "left");
            if (
              typeof target !== "object" ||
              target === null ||
              Reflect.get(target, "type") !== "MemberExpression" ||
              Reflect.get(target, "computed") !== false
            ) {
              return [];
            }
            const object: unknown = Reflect.get(target, "object");
            const property: unknown = Reflect.get(target, "property");
            const name: unknown =
              typeof property === "object" && property !== null
                ? Reflect.get(property, "name")
                : undefined;
            return typeof object === "object" &&
              object !== null &&
              Reflect.get(object, "name") === "exports" &&
              typeof name === "string" &&
              name !== "default" &&
              identifier.test(name)
              ? [name]
              : [];
          }
        )
      ),
    ];
    if (!names.includes("renderToString")) {
      throw new Error(`${facade} no longer assigns its exports one by one`);
    }
    return `import m from "${reactServer}.browser";
export const { ${names.join(", ")} } = m;
export default m;`;
  },
};

/**
 * Packages whose `browser` build touches the DOM, by the build without it.
 * Markdown's entity decoder (`decode-named-character-reference`, under
 * the Markdown's Streamdown) makes an element as it loads, so its module
 * fails wherever no document exists (core's pages tests load every kit
 * module in workerd), and decodes each entity with `innerHTML`; its own
 * build decodes from a table instead.
 */
const loadsWithoutDom: Readonly<Record<string, string>> = {
  "decode-named-character-reference": "index.js",
};

/** Resolves each of `loadsWithoutDom` to its build that needs no DOM. */
const withoutDomAtLoad: Plugin = {
  name: "kit-without-dom-at-load",
  enforce: "pre",
  async resolveId(source, importer, options) {
    const file = Object.hasOwn(loadsWithoutDom, source)
      ? loadsWithoutDom[source]
      : undefined;
    if (file === undefined) {
      return null;
    }
    const resolved = await this.resolve(source, importer, {
      ...options,
      skipSelf: true,
    });
    return resolved === null
      ? null
      : { ...resolved, id: path.join(path.dirname(resolved.id), file) };
  },
};

/**
 * The kit's files that opt a component out of the React Compiler, each for
 * a library the compiler lists as incompatible (AGENTS.md). None does.
 */
const kitOptOuts: ReadonlySet<string> = new Set<string>();

/**
 * Compiles the kit's own sources with oxc and its React Compiler, the same
 * way as App files (src/compile.ts). They are the only TypeScript in the
 * build.
 */
const reactCompiler: Plugin = {
  name: "kit-react-compiler",
  enforce: "pre",
  transform: (code, id) => {
    if (!/\.tsx?$/u.test(id)) {
      return null;
    }
    const file = path.relative(appKit, id);
    const compiled = compileReact(file, code, {
      optOut: kitOptOuts.has(file),
    });
    if (compiled.code === null) {
      const [error] = compiled.errors;
      throw new Error(
        `${file}:${error?.line ?? 0}:${error?.column ?? 0}: ${error?.message ?? "it doesn't compile"}`
      );
    }
    return { code: compiled.code };
  },
};

/** Built modules by flat name: their code, imports and source files. */
interface FlatModules {
  code: Record<string, string>;
  /** What each imports, at once or on demand. */
  imports: Record<string, string[]>;
  /** What each imports at once. */
  staticImports: Record<string, string[]>;
  /** The files bundled into each module, by path. */
  sources: Record<string, string[]>;
}

/** The quotes a bundler writes a specifier in: an `import()`'s in backticks. */
const specifierQuotes = ['"', "'", "`"] as const;

/**
 * Built chunks as modules by flat name, importing each other by that name
 * instead of by relative path, what each imports and what it was built from.
 * An `import()` too: a relative one would resolve against the address the
 * module is served at, which names no other module.
 */
const flatModules = (chunks: Rolldown.OutputChunk[]): FlatModules => {
  const code: Record<string, string> = {};
  const imports: Record<string, string[]> = {};
  const staticImports: Record<string, string[]> = {};
  const sources: Record<string, string[]> = {};
  for (const chunk of chunks) {
    let flat = chunk.code;
    const imported = [...chunk.imports, ...chunk.dynamicImports];
    for (const name of imported) {
      for (const quote of specifierQuotes) {
        flat = flat.replaceAll(
          `${quote}./${name}${quote}`,
          `${quote}${name}${quote}`
        );
      }
    }
    const [left] = parseImports(flat);
    if (left.some(({ specifier }) => specifier?.startsWith("./") === true)) {
      throw new Error(`${chunk.fileName} still imports by relative path`);
    }
    code[chunk.fileName] = flat;
    imports[chunk.fileName] = imported;
    staticImports[chunk.fileName] = chunk.imports;
    sources[chunk.fileName] = chunk.moduleIds;
  }
  return { code, imports, staticImports, sources };
};

/**
 * What every page shares one instance of: React and what renders with it.
 * A page loads each kit module once, by its flat name, and the bundler puts
 * each file in one module, so there is one of each unless a dependency
 * brings a second copy from another directory. That fails the build, like
 * two versions of one package in the kit's types.
 */
const singlePackages = [
  "react",
  "react-dom",
  "scheduler",
  "@tanstack/react-router",
  "@tanstack/router-core",
];

const assertSinglePackages = (sources: FlatModules["sources"]): void => {
  for (const name of singlePackages) {
    const marker = `/node_modules/${name}/`;
    const copies = new Set(
      Object.values(sources)
        .flat()
        .filter((file) => file.includes(marker))
        .map((file) => file.slice(0, file.lastIndexOf(marker) + marker.length))
    );
    if (copies.size > 1) {
      throw new Error(
        `The kit must have one copy of ${name}, not ${copies.size}: ${[...copies].join(", ")}`
      );
    }
  }
};

/**
 * The built files of the kit's dependencies that draw with Tailwind's
 * classes themselves, as their docs have an app's stylesheet name them
 * (`@source "../node_modules/streamdown/dist/*.js"`): Streamdown, under
 * the kit's Markdown.
 */
const classSource = /\/node_modules\/streamdown\/dist\/[^/]+\.js$/u;

/**
 * Tailwind class candidates in the kit's own sources and in `classSource`,
 * by the entry that reaches each file (`Kit.moduleCandidates`, from
 * `KitBuild.reaches`): a page gets a dependency's classes only with an
 * entry that draws with it, whatever else the file that holds the entry
 * holds. Every own source must be reached: one that isn't would lose its
 * classes without a word.
 */
const candidatesByEntry = (
  reaches: KitBuild["reaches"]
): Record<string, string[]> => {
  const own = new Set(sourcesIn(path.join(appKit, "src")));
  const placed = new Set<string>();
  const candidates: Record<string, string[]> = {};
  const ofFile = new Map<string, string[]>();
  const candidatesOf = (file: string): string[] => {
    const found = ofFile.get(file) ?? extractCandidates(readText(file));
    ofFile.set(file, found);
    return found;
  };
  for (const [name, files] of Object.entries(reaches)) {
    const mine = files.filter((file) => own.has(file));
    const found = [
      ...mine,
      ...files.filter((file) => classSource.test(file)),
    ].flatMap((file) => candidatesOf(file));
    if (found.length > 0) {
      candidates[name] = [...new Set(found)].toSorted();
    }
    for (const file of mine) {
      placed.add(file);
    }
  }
  const missing = [...own].filter((file) => !placed.has(file));
  if (missing.length > 0) {
    throw new Error(`Not in any of the kit's modules: ${missing.join(", ")}`);
  }
  return candidates;
};

/**
 * Fails a preview kit whose own file imports another at once: that one,
 * React's merged module among them, would run before Refresh hooks into
 * React, and React DOM would never tell it what it renders (`kitChunks`).
 */
const previewFirst = (staticImports: Record<string, string[]>): void => {
  const imported = (staticImports["kit~preview.js"] ?? []).filter(
    // The bundler's own helpers, which load nothing.
    (file) => !file.startsWith("kit~rolldown-runtime-")
  );
  if (imported.length > 0) {
    throw new Error(
      `The preview kit's own file imports ${imported.join(", ")}, which would run before React Fast Refresh hooks into React.`
    );
  }
};

/** An `@grasp-os/app-kit` component's specifier. */
const component = (name: string): string =>
  `@grasp-os/app-kit/components/${name}`;

/**
 * The files the kit ships as, each holding the entries listed, in this
 * order, and what of their code no entry listed before reaches: a page
 * loads the files of the entries it imports, and of the files those
 * import. Every entry is listed (the build fails on one that isn't); code
 * only `import()` reaches (a code block's languages) is a file of its
 * own, loaded only when asked for. Icons are no entries: a page's are a
 * module of its own build (`pageIcons`).
 *
 * A file per entry and per piece of code two entries share made a page
 * of a dozen components load about a hundred files; one file for the kit
 * would load all of it, 3 MB, for one button. So the entries are grouped
 * by what pages use together (the kit's demos and examples, the Apps
 * the tests and the demo company build), and by the code they share,
 * measured as the kit builds: React's specifiers, and what renders every
 * page, come first, as every page loads them; then what most pages use
 * (a button, a card, a field); then each family that shares code of its
 * own (dialogs, what floats beside its trigger, lists to pick from,
 * menus), and the large ones alone (a chart, Markdown). Code that
 * entries of several files share goes to the first of them, so a file
 * only ever imports files listed before it, never in a circle. A page of
 * a few components loads about ten files, some of what it doesn't use
 * among them; the bytes, measured, are in the pull request that chose
 * these.
 *
 * Two entries of one file are one module, as the import map names the
 * file for each: they must not export one name as two things (the build
 * fails on that, `NAMESPACE_CONFLICT`), nor both a default (React's
 * share theirs, `reactFamily`). That is why recharts, whose `Label` and
 * `Tooltip` are its own, is never with the kit's.
 */
const kitChunks: Readonly<Record<string, readonly string[]>> = {
  // The preview kit's own (its `runPage` is the runtime's with React Fast
  // Refresh), first: Refresh must hook into React before React DOM loads,
  // so its file imports none of the others, which import from it what
  // they share (`previewFirst`). The page runtime it loads by `import()`.
  preview: [previewRuntime, previewRefresh],
  react: reactSpecifiers,
  "react-server": [reactServer],
  runtime: [pageRuntime, routerSpecifier, pageSdk],
  base: [
    "@grasp-os/app-kit/lib/utils",
    // What draws a page's icons (`pageIcons`), and the kit's own.
    iconFactory,
    "@grasp-os/app-kit/hooks/use-mobile",
    "@grasp-os/app-kit/hooks/use-settled",
    ...[
      "alert",
      "aspect-ratio",
      "avatar",
      "badge",
      "breadcrumb",
      "button",
      "button-group",
      "card",
      "checkbox",
      "direction",
      "empty",
      "field",
      "input",
      "input-group",
      "item",
      "kbd",
      "label",
      "marker",
      "native-select",
      "pagination",
      "progress",
      "separator",
      "skeleton",
      "spinner",
      "switch",
      "table",
      "textarea",
      "toggle",
    ].map(component),
  ],
  dialog: ["alert-dialog", "dialog", "sheet"].map(component),
  select: ["combobox", "select"].map(component),
  controls: [
    "accordion",
    "collapsible",
    "radio-group",
    "scroll-area",
    "slider",
    "tabs",
    "toggle-group",
  ].map(component),
  menu: ["context-menu", "dropdown-menu", "menubar"].map(component),
  popover: ["hover-card", "popover", "tooltip"].map(component),
  command: [component("command")],
  toast: [component("toast")],
  "data-table": [component("data-table")],
  navigation: ["navigation-menu", "sidebar"].map(component),
  calendar: [component("calendar")],
  chart: [chartsSpecifier, component("chart")],
  // Markdown draws its code with the code block.
  markdown: [
    "@grasp-os/app-kit/hooks/use-highlighted-code",
    "@grasp-os/app-kit/lib/highlighter",
    component("code-block"),
    component("markdown"),
  ],
  conversation: [
    "attachment",
    "bubble",
    "message",
    "message-scroller",
    "trace",
  ].map(component),
  form: [
    "@grasp-os/app-kit/form",
    sdkRoot,
    component("input-otp"),
    component("questionnaire"),
  ],
  carousel: [component("carousel")],
  resizable: [component("resizable")],
  drawer: [component("drawer")],
};

/** How the kit's build splits its files (Rolldown's `output.codeSplitting`). */
type CodeSplitting = Exclude<
  NonNullable<Rolldown.OutputOptions["codeSplitting"]>,
  boolean
>;

/** One file of the kit: its name, without `.js`, and the entries it holds. */
interface KitChunk {
  name: string;
  members: Entry[];
}

/**
 * The kit's files for `entries` (`kitChunks`), in their order, each with
 * the entries it holds. Fails for an entry `kitChunks` doesn't list: a
 * file of its own would be one more request for every page that uses it,
 * and the kit's files are few by design (`kitFileBudget`).
 */
const kitChunksOf = (entries: readonly Entry[]): KitChunk[] => {
  const listed = new Set(Object.values(kitChunks).flat());
  const known = new Set(entries.map(({ specifier }) => specifier));
  // Only the preview kit has these.
  const previewOnly = new Set([previewRuntime, previewRefresh]);
  const unknown = [...listed].filter(
    (specifier) => !(known.has(specifier) || previewOnly.has(specifier))
  );
  if (unknown.length > 0) {
    throw new Error(`The kit has no entry ${unknown.join(", ")}`);
  }
  const unlisted = entries.filter(({ specifier }) => !listed.has(specifier));
  if (unlisted.length > 0) {
    throw new Error(
      `List ${unlisted.map(({ specifier }) => specifier).join(", ")} in the file of the kit's it belongs with (kitChunks).`
    );
  }
  return Object.entries(kitChunks).flatMap(([name, specifiers]) => {
    const members = entries.filter(({ specifier }) =>
      specifiers.includes(specifier)
    );
    return members.length === 0 ? [] : [{ name: `kit~${name}`, members }];
  });
};

/** Where a file of several modules (`KitChunk`) is built from: a module that re-exports them. */
const chunkEntryPrefix = "\0kit-chunk:";

/** The module each file of the kit is built from: its entry's, or one re-exporting its entries'. */
const inputOf = ({ name, members }: KitChunk): string => {
  const ids = new Set(members.map(({ id }) => id));
  const [only] = ids;
  return ids.size === 1 && only !== undefined
    ? only
    : `${chunkEntryPrefix}${name}`;
};

/**
 * Builds each of `chunks` into one file (`kitChunks`): from a module that
 * re-exports its entries, the default of the one that has one. Fills
 * `reaches` with every module each entry's module reaches, at once or on
 * demand, it among them, once all are loaded.
 */
const kitChunking = (
  chunks: readonly KitChunk[],
  reaches: Map<string, Set<string>>
): Plugin => ({
  name: "kit-chunking",
  resolveId: (id) => (id.startsWith(chunkEntryPrefix) ? id : null),
  async load(id) {
    if (!id.startsWith(chunkEntryPrefix)) {
      return null;
    }
    const name = id.slice(chunkEntryPrefix.length);
    const chunk = chunks.find((each) => each.name === name);
    const ids = [...new Set(chunk?.members.map((member) => member.id))];
    // Each loaded as the `export *` below resolves it, with the package.json
    // the resolver finds: a module is made once, by whichever asks first,
    // and one loaded by id alone has no package.json, so no `"type":
    // "module"`, which decides how the bundler writes its imports of
    // CommonJS (`__toESM`'s Node flag). Another file importing it first
    // would make it the other way, and the kit's bytes with it.
    const loaded = await Promise.all(
      ids.map(async (member) => {
        const resolved = await this.resolve(member, id);
        if (resolved === null || resolved.external !== false) {
          throw new Error(
            `${name} holds ${member}, which doesn't resolve to a module of the kit`
          );
        }
        // A file without the package.json its import has would be made
        // either way again: fail, rather than race.
        if (
          !member.startsWith("\0") &&
          resolved.packageJsonPath === undefined
        ) {
          throw new Error(
            `${name} holds ${member}, which resolves without its package.json`
          );
        }
        return await this.load(resolved);
      })
    );
    const defaults = loaded.filter(({ exports }) =>
      exports.includes("default")
    );
    if (defaults.length > 1) {
      throw new Error(
        `${name} would hold more than one default: ${defaults.map((info) => info.id).join(", ")}`
      );
    }
    return [
      ...ids.map((member) => `export * from ${JSON.stringify(member)};`),
      ...defaults.map(
        (info) => `export { default } from ${JSON.stringify(info.id)};`
      ),
    ].join("\n");
  },
  buildEnd() {
    for (const { id } of chunks.flatMap(({ members }) => members)) {
      if (!reaches.has(id)) {
        const reached = new Set<string>();
        const queue = [id];
        for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
          if (!reached.has(next)) {
            reached.add(next);
            const info = this.getModuleInfo(next);
            queue.push(
              ...(info?.importedIds ?? []),
              ...(info?.dynamicallyImportedIds ?? [])
            );
          }
        }
        reaches.set(id, reached);
      }
    }
  },
});

/**
 * The file of `chunks` each module goes in: the first in order that
 * imports it at once, as `split`, a build of them split as a bundler does
 * by default (a file per set of them that shares code), says. That build
 * holds only what each uses, where a module's imports overstate it: an
 * index that re-exports every part of its package reaches them all. Fails
 * for a file of one entry that a file before it imports: that one would
 * hold it, and it would be no file of its own.
 */
const claimsOf = (
  chunks: readonly KitChunk[],
  split: readonly Rolldown.OutputChunk[]
): Map<string, string> => {
  const byFile = new Map(split.map((chunk) => [chunk.fileName, chunk]));
  const claimed = new Map<string, string>();
  const seen = new Set<string>();
  for (const { name } of chunks) {
    const queue = [`${name}.js`];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      const chunk = byFile.get(file);
      if (!seen.has(file) && chunk !== undefined) {
        seen.add(file);
        for (const id of chunk.moduleIds) {
          if (!claimed.has(id)) {
            claimed.set(id, name);
          }
        }
        queue.push(...chunk.imports);
      }
    }
  }
  for (const chunk of chunks) {
    const input = inputOf(chunk);
    const holder = claimed.get(input);
    if (holder !== undefined && holder !== chunk.name) {
      throw new Error(
        `${chunk.name} is imported by ${holder}, before it: list it there, or before ${holder} (kitChunks).`
      );
    }
    // Its own file, the module it is built from among the rest: one
    // that only re-exports holds no code a build would place.
    claimed.set(input, chunk.name);
  }
  return claimed;
};

/** The kit, built: its files, what each name of it imports, and what its pages draw with. */
interface KitBuild {
  /** Each file's code, by its flat name. */
  code: Record<string, string>;
  /**
   * What each name imports: an entry's, the file that holds it; a
   * file's, the files it imports, at once or on demand.
   */
  imports: Record<string, string[]>;
  /** The files no entry reaches but through an `import()`. */
  lazy: string[];
  /** The files bundled into each file, by path. */
  sources: Record<string, string[]>;
  /** Each entry's module and every module it reaches, at once or on demand, by the entry's flat name. */
  reaches: Record<string, string[]>;
}

/**
 * The kit's modules: React, `@grasp-os/app-kit` and what draws lucide-react's
 * icons, built together so they share one React and one copy of every
 * dependency, into the files `kitChunks` says. Files are named flat
 * (`kit~base.js`, `kit~….js` for what only `import()` reaches), and import
 * each other by that name instead of by relative path; an entry is the
 * name of the file that holds it.
 */
const buildKitModules = async (
  entries: Entry[],
  profile: KitProfile = "production"
): Promise<KitBuild> => {
  const preview = profile === "preview";
  const chunks = kitChunksOf(entries);
  const reaches = new Map<string, Set<string>>();
  const config = (codeSplitting?: CodeSplitting): InlineConfig => ({
    configFile: false,
    root,
    logLevel: "warn",
    mode: preview ? "development" : "production",
    define: preview ? development : production,
    resolve: preview ? previewKitResolve : kitResolve,
    // oxc.wasm compiles TypeScript here, with the React Compiler
    // (`reactCompiler`): Vite's own transform has nothing left to do.
    oxc: false,
    plugins: [
      reactFamily(preview ? "development" : "production"),
      reactServerModule,
      reactCompiler,
      withoutDomAtLoad,
      iconFactoryModule,
      kitChunking(chunks, reaches),
    ],
    build: {
      write: false,
      // Only the files shipped are worth the time.
      minify: codeSplitting !== undefined,
      target: "es2022",
      modulePreload: false,
      copyPublicDir: false,
      rolldownOptions: {
        input: Object.fromEntries(
          chunks.map((chunk) => [chunk.name, inputOf(chunk)])
        ),
        // A file's entries keep their exports; it may export more, for
        // the files that import it.
        preserveEntrySignatures: "allow-extension",
        onLog: (level, log, handle) => {
          // Two entries of one file export one name as two things: that
          // name would be neither's (`kitChunks`).
          if (log.code === "NAMESPACE_CONFLICT") {
            throw new Error(log.message);
          }
          // Base UI marks its modules "use client", for React Server
          // Components; pages only render on the client.
          if (log.code !== "MODULE_LEVEL_DIRECTIVE") {
            handle(level, log);
          }
        },
        output: {
          format: "es",
          entryFileNames: "[name].js",
          chunkFileNames: "kit~[name]-[hash].js",
          ...(codeSplitting === undefined ? {} : { codeSplitting }),
        },
      },
    },
  });
  const claimed = claimsOf(chunks, chunksOf(await build(config())));
  // Each module where `claimsOf` put it, and nothing pulled after it:
  // what only `import()` reaches is left to the bundler, a file of its own.
  const shipped = config({
    includeDependenciesRecursively: false,
    groups: [{ name: (id) => claimed.get(id) ?? null }],
  });
  const built = flatModules(chunksOf(await build(shipped)));
  const imports: Record<string, string[]> = { ...built.imports };
  const reached: Record<string, string[]> = {};
  for (const { name, members } of chunks) {
    const file = `${name}.js`;
    if (built.code[file] === undefined) {
      throw new Error(`The kit has no file ${file}`);
    }
    for (const { specifier, id } of members) {
      const entry = kitModuleName(specifier);
      if (entry !== file) {
        imports[entry] = [file];
      }
      reached[entry] = [...(reaches.get(id) ?? [])];
    }
  }
  const loaded = new Set<string>();
  const queue = chunks.map(({ name }) => `${name}.js`);
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (!loaded.has(file)) {
      loaded.add(file);
      queue.push(...(built.staticImports[file] ?? []));
    }
  }
  assertSinglePackages(built.sources);
  previewFirst(built.staticImports);
  return {
    code: built.code,
    imports,
    lazy: Object.keys(built.code).filter((file) => !loaded.has(file)),
    sources: built.sources,
    reaches: reached,
  };
};

/**
 * The SDK's and the runtime's modules for `specifiers`, which code runs
 * with outside pages: what a workflow's or an App test's isolate loads
 * (`sdkImports` and the JSON workflows' own), or what an App's server
 * isolate loads (`serverSdkImports`), each a set
 * of its own, so each isolate carries only what it uses. One module per
 * specifier, named by it (`@grasp-os~sdk~workflow.js`), and chunks for
 * what they share (Zod), importing each other by flat name like the kit's
 * modules.
 */
const buildSdkModules = async (
  specifiers: readonly string[]
): Promise<Record<string, string>> => {
  const config: InlineConfig = {
    configFile: false,
    root,
    logLevel: "warn",
    mode: "production",
    define: production,
    resolve: { conditions: ["workerd", "worker"] },
    build: {
      write: false,
      minify: true,
      target: "es2022",
      modulePreload: false,
      copyPublicDir: false,
      rolldownOptions: {
        input: Object.fromEntries(
          specifiers.map((specifier) => [
            kitModuleName(specifier).slice(0, -".js".length),
            kitSourceOf(specifier),
          ])
        ),
        preserveEntrySignatures: "strict",
        output: {
          format: "es",
          entryFileNames: "[name].js",
          chunkFileNames: "sdk~[name]-[hash].js",
        },
      },
    },
  };
  return flatModules(chunksOf(await build(config))).code;
};

/** An `@font-face` rule, with the comment before it, as fontsource writes them. */
const fontFace = /(?:\/\*[^*]*\*\/\s*)?@font-face\s*\{[^}]*\}/gu;

/** The file an `@font-face`'s `src` names, relative to its stylesheet. */
const fontFile = /url\((?<file>\.\/[^)]+\.woff2)\)/u;

/**
 * The theme's font (the stylesheet's `@import` of a fontsource package),
 * as an App page's frame can load it: its policy takes fonts only as
 * `data:` URLs (`font-src data:`, core's security-headers.ts), so each
 * file goes into the CSS. Only the Latin face, the one variable file that
 * covers the five languages Grasp speaks: every face would be in every
 * page's CSS, whatever its text, where a site's browser fetches a face's
 * file only for text in its range. Other scripts fall back to the system's
 * sans, as `--font-sans` names it after the font.
 */
const withFontsInline = (css: string, dir: string): string =>
  css.replaceAll(fontFace, (rule) => {
    const file = fontFile.exec(rule)?.groups?.file;
    if (file === undefined || !file.endsWith("-latin-wght-normal.woff2")) {
      return "";
    }
    const bytes = readFileSync(path.join(dir, file)).toString("base64");
    return rule.replace(fontFile, `url(data:font/woff2;base64,${bytes})`);
  });

/** The kit's stylesheet and the ones it imports, by their package's export. */
const collectStylesheets = (): Record<string, string> => {
  const sheet = readText(path.join(appKit, "src/styles.css"));
  const stylesheets: Record<string, string> = { [kitStylesheet]: sheet };
  for (const [, id = ""] of sheet.matchAll(/@import "(?<id>[^"]+)"/gu)) {
    const segments = id.split("/");
    const nameLength = id.startsWith("@") ? 2 : 1;
    const dir = path.join(
      appKit,
      "node_modules",
      ...segments.slice(0, nameLength)
    );
    const subpath = segments.slice(nameLength).join("/");
    const entry = exportsOf(dir)[subpath === "" ? "." : `./${subpath}`];
    // A stylesheet's own condition (`style`), or a CSS package's only
    // export (fontsource's `default`).
    const file =
      typeof entry === "string" ? entry : (entry?.style ?? entry?.default);
    if (file === undefined) {
      throw new Error(`No stylesheet found for "${id}"`);
    }
    const imported = path.join(dir, file);
    stylesheets[id] = withFontsInline(
      readText(imported),
      path.dirname(imported)
    );
  }
  return stylesheets;
};

/**
 * Drops JSDoc comments: most of lucide-react's declarations, and nothing
 * a type check reads. oxc's parser (Vite+'s) finds them.
 */
const withoutDocComments = (source: string): string => {
  let result = "";
  let kept = 0;
  for (const { type, start, end } of parseSync("types.d.ts", source).comments) {
    if (type === "Block" && source.startsWith("/**", start)) {
      result += source.slice(kept, start);
      kept = end;
    }
  }
  return result + source.slice(kept);
};

const declaration = /\.d\.[cm]?ts$/u;

/** A module that imports each of `specifiers`, which a program starts from. */
const importing = (specifiers: readonly string[]): string =>
  specifiers.map((specifier) => `import "${specifier}";`).join("\n");

/**
 * `importing`, for a program of the sources on disk: a kit module no
 * package exports (`runtimeFiles`) by its file.
 */
const importingSources = (specifiers: readonly string[]): string =>
  importing(
    specifiers.map((specifier) => runtimeFileOf(specifier) ?? specifier)
  );

/**
 * How the kit is loaded at build time: the options App code is checked
 * with, and the worker lib too, what an App's server code is checked
 * against (type-check.ts `serverTarget`), which no page is. Third-party
 * declarations can have errors that don't matter here.
 */
const { paths: _appPaths, ...checkOptions } = compilerOptions;
const kitOptions = {
  ...checkOptions,
  skipLibCheck: true,
  lib: [...compilerOptions.lib, ...serverLibs],
};

/**
 * tsrs, the checker App code is checked with (type-check.ts): its
 * WebAssembly as pinned (tsrs-wasm/: tsrs's own build with a smaller
 * stack and small patches), which a release ships.
 */
const tsrsBytes = await tsrsWasm();
/**
 * The same tsrs as its package ships it, compiled once, which every
 * build-time check and emit of the kit runs on: they read the kit's
 * sources whole, here in Node, and need more memory than the pinned
 * module lets one check of an App take (tsrs-wasm/patches/max-memory.patch).
 * Both check alike (tsrs-wasm/wasm.test.ts).
 */
const tsrsModule = new NodeModule(
  readFileSync(fileURLToPath(import.meta.resolve("@tsrs/wasm/tsrs.wasm")))
);
/** What a release ships beside it: what it changes, tsrs's NOTICE and LICENSE. */
const tsrsNotice = tsrsWasmNotice();

/** The errors of tsrs's `tsc -p <config>` over `host`. */
const tsrs = (host: HostFileSystem, config: string): TscDiagnostic[] => {
  const stderr: string[] = [];
  const decoder = new TextDecoder();
  const { exitCode, reply } = runTsc(
    tsrsModule,
    makeRequest(["-p", config], { cwd: path.dirname(config), json: true }),
    host,
    {
      env: {},
      stderr: (chunk) => {
        stderr.push(decoder.decode(chunk, { stream: true }));
      },
    }
  );
  if (exitCode === EXIT_CRASHED) {
    throw new Error(`tsrs stopped: ${stderr.join("")}`);
  }
  return parseReply(reply).filter(({ category }) => category === 1);
};

const messageOf = ({ fileName, text }: TscDiagnostic): string =>
  `${fileName ?? ""} ${text}`.trim();

/** A failed read of `file`, as tsrs's host says a path is missing. */
const missing = (file: string, error: unknown): never => {
  if (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  ) {
    throw new NotFoundError(file);
  }
  throw error;
};

/** A directory entry's kind, as tsrs's host names it. */
const kindOf = (entry: {
  isDirectory: () => boolean;
  isFile: () => boolean;
  isSymbolicLink?: () => boolean;
}): "f" | "d" | "l" | "o" => {
  if (entry.isDirectory()) {
    return "d";
  }
  if (entry.isFile()) {
    return "f";
  }
  return entry.isSymbolicLink?.() === true ? "l" : "o";
};

/**
 * The real file system as tsrs reads it (as its own Node host does), with
 * `overlay`'s files on top: every file it reads goes in `read`, every file
 * it writes in `written`, and nothing is written to disk.
 */
const diskHost = (
  overlay: Readonly<Record<string, string>>,
  read: Map<string, string>,
  written = new Map<string, string>()
): HostFileSystem => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    readFile: (file) => {
      if (Object.hasOwn(overlay, file)) {
        return encoder.encode(overlay[file]);
      }
      try {
        const bytes = readFileSync(file);
        read.set(file, decoder.decode(bytes));
        return bytes;
      } catch (error) {
        return missing(file, error);
      }
    },
    stat: (file): FileStat => {
      if (Object.hasOwn(overlay, file)) {
        return { kind: "f", size: overlay[file]?.length ?? 0, mtimeNs: 0n };
      }
      try {
        const found = statSync(file, { bigint: true });
        // A stat follows links: what it finds is never one.
        const kind = kindOf({
          isDirectory: () => found.isDirectory(),
          isFile: () => found.isFile(),
        });
        return {
          kind: kind === "l" ? "o" : kind,
          size: found.size,
          mtimeNs: found.mtimeNs,
        };
      } catch (error) {
        return missing(file, error);
      }
    },
    // By name, not in the file system's order (`sourcesIn`): what tsrs
    // finds in a directory orders what the kit's types hold.
    readDir: (directory) => {
      try {
        return (
          readdirSync(directory, { withFileTypes: true })
            // A directory's names are each its own: never equal.
            .toSorted((a, b) => (a.name < b.name ? -1 : 1))
            .map((entry): ["f" | "d" | "l" | "o", string] => [
              kindOf(entry),
              entry.name,
            ])
        );
      } catch (error) {
        return missing(directory, error);
      }
    },
    realpath: (file) => {
      if (Object.hasOwn(overlay, file)) {
        return file;
      }
      try {
        return realPath(file);
      } catch (error) {
        return missing(file, error);
      }
    },
    writeFile: (file, data) => {
      written.set(file, decoder.decode(data));
    },
    remove: () => {
      throw new Error("The kit's build removes nothing.");
    },
    chtimes: () => {
      // Nothing is written to disk.
    },
  };
};

/**
 * Where a file of a package (by its real path) is in the kit's types:
 * `/node_modules/<name>/…`, the platform's own packages by their sources;
 * undefined for a file of no package (the compiler's own package.json).
 */
const kitPathOf = (real: string): string | undefined => {
  const own = Object.entries(ownPackages).find(([, dir]) =>
    real.startsWith(`${dir}/`)
  );
  if (own !== undefined) {
    const [packageName, dir] = own;
    return `/node_modules/${packageName}${real.slice(dir.length)}`;
  }
  const inPackage = real.split("/node_modules/").at(-1) ?? real;
  return inPackage === real ? undefined : `/node_modules/${inPackage}`;
};

/**
 * The files a type check of the kit's sources reads, by the path the
 * isolate knows them by (see src/type-check.ts): tsrs loads everything
 * App code may import, with the options the isolate checks with, and
 * every file it reads is kept. Packages are flattened into
 * `/node_modules/<name>`, the platform's own as their sources: what the
 * type chunks are made of (`typeChunks`). Two versions of one package would clash, and fail the
 * build. TypeScript's own libs are tsrs's, never read from disk.
 */
const collectTypes = (specifiers: string[]): Record<string, string> => {
  const entry = path.join(root, "kit-types.ts");
  const config = path.join(root, "kit-types.tsconfig.json");
  const read = new Map<string, string>();
  const [error] = tsrs(
    diskHost(
      {
        [entry]: importingSources(specifiers),
        [config]: JSON.stringify({
          compilerOptions: kitOptions,
          files: [entry],
        }),
      },
      read
    ),
    config
  );
  if (error !== undefined) {
    throw new Error(`The kit doesn't type-check: ${messageOf(error)}`);
  }
  const types: Record<string, string> = {};
  for (const [file, content] of read) {
    const name = kitPathOf(realPath(file));
    if (name === undefined) {
      continue;
    }
    const kept = declaration.test(name) ? withoutDocComments(content) : content;
    if (types[name] !== undefined && types[name] !== kept) {
      throw new Error(`Two versions of ${name} in the kit's types`);
    }
    types[name] = kept;
  }
  return types;
};

/**
 * The type chunks: the platform's own packages as App code type-checks
 * against them, rolled up into one declaration file per module it may
 * import (`@grasp-os/sdk/react`, `@grasp-os/app-kit/components/button`, the
 * server and workflow modules, …) and chunks for what those
 * share, with the packages they reach inlined. A check parses only the
 * chunks the modules it imports reach, never the sources of everything
 * those name: any import of the SDK used to bring all of
 * `@grasp-os/shared` with it.
 */

/** Whether `file` is one of the platform's own packages' sources. */
const isOwnSource = (file: string): boolean =>
  Object.values(ownPackages).some((dir) => file.startsWith(`${dir}/src/`));

const typescriptSource = /\.tsx?$/u;

/** Where a source's declaration goes: `app.ts` → `app.d.ts`. */
const declarationOf = (source: string): string =>
  source.replace(typescriptSource, ".d.ts");

/**
 * The declarations of the platform's own sources that `specifiers` reach,
 * by `declarationOf` their source, as tsrs emits them with the options the
 * kit is loaded with, without checking them again: `collectTypes` did.
 * Declaration files among the sources are as they are. Every own source
 * is a root of the program: one only reached through the workspace's
 * links in node_modules would be a library's, which emits nothing.
 */
const emitOwnDeclarations = (
  specifiers: readonly string[],
  replaced: Readonly<Record<string, string>>
): Map<string, string> => {
  const entry = path.join(root, "kit-declarations.ts");
  const config = path.join(root, "kit-declarations.tsconfig.json");
  const read = new Map<string, string>();
  const written = new Map<string, string>();
  // Unchecked, so its only errors are the declarations' own: a type it
  // can't name, which would leave its file out.
  const [error] = tsrs(
    diskHost(
      {
        ...replaced,
        [entry]: importingSources(specifiers),
        [config]: JSON.stringify({
          compilerOptions: {
            ...kitOptions,
            noEmit: false,
            declaration: true,
            emitDeclarationOnly: true,
            noCheck: true,
          },
          files: [
            entry,
            ...Object.values(ownPackages).flatMap((dir) =>
              sourcesIn(path.join(dir, "src"))
            ),
          ],
        }),
      },
      read,
      written
    ),
    config
  );
  if (error !== undefined) {
    throw new Error(`The kit's declarations don't emit: ${messageOf(error)}`);
  }
  const declarations = new Map<string, string>();
  for (const [file, text] of [...read, ...written]) {
    const real = realPath(path.dirname(file));
    const source = path.join(real, path.basename(file));
    if (isOwnSource(source) && declaration.test(source)) {
      declarations.set(source, text);
    }
  }
  return declarations;
};

/**
 * Where a type chunk goes in the kit's types, under `/node_modules/`: at
 * the source of its main module (`@grasp-os/runtime/src/app/react` for the chunk
 * of `@grasp-os/runtime/react`), so a diagnostic that names a module
 * (`typeof import("/node_modules/@grasp-os/runtime/src/app/react")`) names it as
 * a check of the sources did, with no hash that changes from release to
 * release. A chunk the entries share takes `.shared.d.ts` there.
 */
const chunkPathOf = (declarationFile: string): string => {
  const own = Object.entries(ownPackages).find(([, dir]) =>
    declarationFile.startsWith(`${dir}/`)
  );
  if (own === undefined) {
    throw new Error(`${declarationFile} is none of the platform's own`);
  }
  const [name, dir] = own;
  return `${name}${declarationFile.slice(dir.length, -".d.ts".length)}`;
};

/**
 * Resolves the own declarations' imports among them: by package and its
 * exports, or by relative path, as the sources name each other (`./x.ts`,
 * `./x.js`, `./x`, `./dir`).
 */
const ownDeclarations = (declarations: Map<string, string>): RolldownPlugin => {
  const found = (file: string, importer: string, source: string): string => {
    if (!declarations.has(file)) {
      throw new Error(`No declaration of ${source} for ${importer}`);
    }
    return file;
  };
  return {
    name: "kit-own-declarations",
    resolveId: {
      order: "pre",
      handler: (source, importer) => {
        const named = ownSourceOf(source);
        if (named !== undefined) {
          return found(declarationOf(named), importer ?? "the kit", source);
        }
        if (importer === undefined || !source.startsWith(".")) {
          return declarations.has(source) ? source : null;
        }
        const target = path.join(path.dirname(importer), source);
        const candidates = [
          declarationOf(target),
          target.replace(/\.js$/u, ".d.ts"),
          target,
          `${target}.d.ts`,
          path.join(target, "index.d.ts"),
        ];
        return found(
          candidates.find((file) => declarations.has(file)) ?? target,
          importer,
          source
        );
      },
    },
    load: (id) => declarations.get(id) ?? null,
  };
};

/**
 * The type chunks of the own modules among `specifiers`, by their path in
 * the kit's types (`/node_modules/@grasp-os/runtime/src/app/react.d.ts`), with a
 * package.json for each own package that exports its modules' chunks
 * and nothing else. Other packages stay imports, resolved among the
 * kit's types.
 */
const rollUpTypes = async (
  specifiers: readonly string[],
  replaced: Readonly<Record<string, string>>
): Promise<Record<string, string>> => {
  const own = specifiers.filter((specifier) => ownModuleOf(specifier));
  const entries = new Map(
    own.map((specifier) => [specifier, declarationOf(kitSourceOf(specifier))])
  );
  const declarations = emitOwnDeclarations(own, replaced);
  const bundle = await rolldown({
    input: Object.fromEntries(
      [...entries.values()].map((file) => [chunkPathOf(file), file])
    ),
    cwd: root,
    // The declarations plugin is this build's work by design: its timings
    // aren't worth a warning at every release.
    checks: { bundlerTimings: false },
    external: (id) =>
      !id.startsWith(".") &&
      !nativePath.isAbsolute(id) &&
      ownModuleOf(id) === undefined,
    plugins: [
      ownDeclarations(declarations),
      // Its input is declarations already (`emitOwnDeclarations`): no
      // generator runs, and oxc's is the one that needs no tsconfig.
      dts({ dtsInput: true, tsconfig: false, generator: "oxc" }),
    ],
  });
  const chunks: Record<string, string> = {};
  try {
    const { output } = await bundle.generate({
      format: "es",
      entryFileNames: "[name].d.ts",
      // A shared chunk goes beside its main module (rolldown names it by
      // that module's file), as `.shared.d.ts`: never an entry's name,
      // which the module may have (`index`, `workflow`). A chunk with no
      // module has nothing but its name to go by.
      chunkFileNames: ({ name, moduleIds }) => {
        const main =
          moduleIds.find((id) => path.basename(id) === `${name}.ts`) ??
          moduleIds[0];
        return main === undefined
          ? "@grasp-os/runtime/src/[name].shared.d.ts"
          : `${chunkPathOf(main)}.shared.d.ts`;
      },
    });
    for (const file of output) {
      if (file.type === "chunk") {
        chunks[`/node_modules/${file.fileName}`] = withoutDocComments(
          file.code
        );
      }
    }
  } finally {
    await bundle.close();
  }
  const manifests: Record<string, Record<string, string>> = {};
  for (const [specifier, file] of entries) {
    const { name, subpath } = ownModuleOf(specifier) ?? {
      name: "",
      subpath: "",
    };
    manifests[name] = {
      ...manifests[name],
      [subpath === "" ? "." : `./${subpath}`]:
        `.${chunkPathOf(file).slice(name.length)}.d.ts`,
    };
  }
  for (const [name, exported] of Object.entries(manifests)) {
    chunks[`/node_modules/${name}/package.json`] = JSON.stringify({
      name,
      type: "module",
      exports: exported,
    });
  }
  return chunks;
};

/**
 * What of `files` a program that imports each of `specifiers` reads, as
 * the isolate's check reads them (src/type-check.ts, on the same tsrs),
 * and its first error, if any: in the program, its entry or a type chunk.
 */
const readByKit = (
  files: Readonly<Record<string, string>>,
  specifiers: readonly string[]
): { read: Set<string>; error: TscDiagnostic | undefined } => {
  const entry = "/kit-types.ts";
  const memory = memoryFileSystem({
    ...files,
    [entry]: importing(specifiers),
    // Type chunks are checked too; the third-party declarations aren't.
    "/tsconfig.json": JSON.stringify({
      compilerOptions: { ...kitOptions, skipLibCheck: false },
      files: [entry],
    }),
  });
  const read = new Set<string>();
  const host: HostFileSystem = {
    readFile: (file) => {
      const bytes = memory.readFile(file);
      read.add(file);
      return bytes;
    },
    stat: (file) => memory.stat(file),
    readDir: (directory) => memory.readDir(directory),
    realpath: (file) => memory.realpath(file),
    writeFile: (file, data, append) => {
      memory.writeFile(file, data, append);
    },
    remove: (file) => {
      memory.remove(file);
    },
    chtimes: (file, atime, mtime) => {
      memory.chtimes(file, atime, mtime);
    },
  };
  const error = tsrs(host, "/tsconfig.json").find(
    ({ fileName }) =>
      fileName === undefined ||
      fileName === entry ||
      Object.keys(ownPackages).some((name) =>
        fileName.startsWith(`/node_modules/${name}/`)
      )
  );
  return { read, error };
};

/**
 * What a declaration's `specifier` resolves to among the packages on
 * disk, by its file's place in the kit's types: as TypeScript resolves it
 * with `moduleResolution: "bundler"` (the `types` condition, then the
 * `types` or `typings` field), and for a package with no types of its own,
 * by its DefinitelyTyped package (`react` is `@types/react`).
 */
const resolver = new ResolverFactory({
  conditionNames: ["types", "import"],
  mainFields: ["types", "typings"],
  extensions: [".d.ts", ".d.mts", ".d.cts"],
});

/** The package a bare specifier names: `@base-ui/react/button` is `@base-ui/react`. */
const packageNameOf = (specifier: string): string =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

const typedDeclaration = (name: string): string | undefined => {
  const found = resolver.sync(root, name).path;
  return found !== undefined && declaration.test(found)
    ? kitPathOf(realPath(found))
    : undefined;
};

const resolveType = (specifier: string): string | undefined => {
  const scoped = specifier.startsWith("@") ? 2 : 1;
  const [scope = "", ...rest] = specifier.split("/");
  const packageName = packageNameOf(specifier);
  const definitelyTyped = `@types/${scoped === 2 ? `${scope.slice(1)}__${rest[0] ?? ""}` : packageName}${specifier.slice(packageName.length)}`;
  return typedDeclaration(specifier) ?? typedDeclaration(definitelyTyped);
};

/**
 * Where `specifier` resolves among the kit's types `kept`: an own module
 * is its chunk, by the manifest `rollUpTypes` wrote; anything else is a
 * library's on disk (`resolveType`).
 */
const resolveKitType = (
  kept: Readonly<Record<string, string>>,
  specifier: string
): string | undefined => {
  const own = ownModuleOf(specifier);
  if (own === undefined) {
    return resolveType(specifier);
  }
  const manifest = kept[`/node_modules/${own.name}/package.json`];
  const target =
    manifest === undefined
      ? undefined
      : exportTarget(
          manifestSchema.parse(JSON.parse(manifest)).exports ?? {},
          own.subpath === "" ? "." : `./${own.subpath}`
        );
  return target === undefined
    ? undefined
    : path.posix.join(`/node_modules/${own.name}`, target);
};

/**
 * What TypeScript reads of a package.json, beside its `exports`
 * (`resolutionManifest`): to resolve a module with `moduleResolution:
 * "bundler"`, and to name the package it is in, by its name, version and
 * its peers' versions.
 */
const resolutionFields = [
  "name",
  "version",
  "type",
  "types",
  "typings",
  "main",
  "tsconfig",
  "typesVersions",
  "imports",
  "peerDependencies",
];

/**
 * Whether an `exports` target leads to one of `kept`, from the package at
 * `dir`, in any of its conditions: the file itself, or the declaration
 * TypeScript reads for it (`./a.js` is typed by `./a.d.ts`).
 */
const leadsToKept = (
  target: unknown,
  dir: string,
  kept: Readonly<Record<string, string>>
): boolean =>
  typeof target === "string"
    ? [target, target.replace(/\.(?<format>[cm]?)js$/u, ".d.$<format>ts")].some(
        (file) => Object.hasOwn(kept, path.posix.join(dir, file))
      )
    : typeof target === "object" &&
      target !== null &&
      Object.values(target).some((each) => leadsToKept(each, dir, kept));

/**
 * The kit's package.json `file` with only what resolution reads of it:
 * the fields TypeScript reads (`resolutionFields`), and of its `exports`
 * every pattern and each subpath that leads to a file the check of the
 * kit read (`kept`). A subpath a check resolves leads to a file it then
 * reads, and no check reads a file the kit's didn't, so every check
 * resolves what it did. The rest was most of the kit's package.json
 * text, a date library's map of its functions alone 199 K characters,
 * parsed by every check that reached it (November 2026).
 */
const resolutionManifest = (
  file: string,
  text: string,
  kept: Readonly<Record<string, string>>
): string => {
  const manifest: unknown = JSON.parse(text);
  if (typeof manifest !== "object" || manifest === null) {
    return text;
  }
  const trimmed: Record<string, unknown> = {};
  for (const field of resolutionFields) {
    if (Object.hasOwn(manifest, field)) {
      trimmed[field] = Reflect.get(manifest, field);
    }
  }
  const exported: unknown = Reflect.get(manifest, "exports");
  if (exported !== undefined) {
    const dir = path.posix.dirname(file);
    trimmed.exports =
      typeof exported === "object" &&
      exported !== null &&
      Object.keys(exported).some((key) => key.startsWith("."))
        ? Object.fromEntries(
            Object.entries(exported).filter(
              ([subpath, target]) =>
                subpath.includes("*") ||
                subpath.endsWith("/") ||
                leadsToKept(target, dir, kept)
            )
          )
        : exported;
  }
  return JSON.stringify(trimmed);
};

/** The kit's types as `typeChunks` makes them: each file's text, by path. */
interface TypeChunks {
  readonly files: Readonly<Record<string, string>>;
  readonly resolved: Readonly<Record<string, string>>;
}

/**
 * The kit's types with the type chunks in place of the platform's own
 * sources (`sources`, as `collectTypes` collected them for `specifiers`),
 * and of everything else only what a check of the chunks reads: the
 * libraries that only the sources' insides imported go with them. Fails
 * the build should the chunks not type-check, or leave any of
 * `specifiers` unresolved.
 */
const typeChunks = async (
  sources: Readonly<Record<string, string>>,
  specifiers: readonly string[],
  replaced: Readonly<Record<string, string>>
): Promise<TypeChunks> => {
  const libraries = Object.fromEntries(
    Object.entries(sources).filter(
      ([file]) =>
        !Object.keys(ownPackages).some((name) =>
          file.startsWith(`/node_modules/${name}/`)
        )
    )
  );
  const files = { ...libraries, ...(await rollUpTypes(specifiers, replaced)) };
  const { read, error } = readByKit(files, specifiers);
  if (error !== undefined) {
    throw new Error(
      `The kit's type chunks don't type-check: ${messageOf(error)}`
    );
  }
  const kept: Record<string, string> = Object.fromEntries(
    Object.entries(files).filter(([file]) => read.has(file))
  );
  // Where each module App code may import resolves from an App file: the
  // check maps exactly these names to these files (type-check.ts `paths`),
  // and nothing else of the kit.
  const resolved: Record<string, string> = {};
  for (const specifier of specifiers) {
    const found = resolveKitType(kept, specifier);
    if (found === undefined || !Object.hasOwn(kept, found)) {
      throw new Error(`The kit's types don't resolve ${specifier}`);
    }
    resolved[specifier] = found;
  }
  // Each package.json as far as resolution reads it, and a check of the
  // kit still reads every file it read: one it no longer reads is one
  // whose subpath the trim dropped, and its types would be `any`.
  for (const [file, text] of Object.entries(kept)) {
    if (path.posix.basename(file) === "package.json") {
      kept[file] = resolutionManifest(file, text, kept);
    }
  }
  const trimmed = readByKit(kept, specifiers);
  const lost = [...read].filter((file) => !trimmed.read.has(file));
  const gained = [...trimmed.read].filter((file) => !read.has(file));
  if (trimmed.error !== undefined || lost.length > 0 || gained.length > 0) {
    throw new Error(
      `The kit's trimmed package.json files change what a check reads: ${trimmed.error === undefined ? "" : `${messageOf(trimmed.error)}; `}no longer ${lost.join(", ") || "nothing"}, now ${gained.join(", ") || "nothing"}`
    );
  }
  return { files: kept, resolved };
};

/**
 * The theme's own colours: the `--color-*` the kit's stylesheet declares,
 * less Tailwind's palette, which the theme imports with Tailwind's
 * default theme (`Kit.colors`), each from Tailwind's own design system.
 */
const themeColors = async (
  stylesheets: Record<string, string>
): Promise<string[]> => {
  const colorsOf = async (css: string): Promise<Set<string>> => {
    const design = await __unstable__loadDesignSystem(css, {
      // oxlint-disable-next-line require-await -- Tailwind expects a promise
      loadStylesheet: async (id: string) => {
        const content = stylesheets[id];
        if (content === undefined) {
          throw new Error(`The stylesheet "${id}" is not in the kit`);
        }
        return { path: id, base: "/", content };
      },
    });
    return new Set(
      [...design.theme.namespace("--color").keys()].filter(
        (name): name is string => name !== null
      )
    );
  };
  const palette = await colorsOf('@import "tailwindcss";');
  const theme = await colorsOf(stylesheets[kitStylesheet] ?? "");
  return [...theme].filter((name) => !palette.has(name)).toSorted();
};

/** A property's key as written, if it is a name or a string. */
const keyName = (node: unknown): string | undefined => {
  const key: unknown =
    typeof node === "object" && node !== null
      ? Reflect.get(node, "key")
      : undefined;
  if (typeof key !== "object" || key === null) {
    return undefined;
  }
  const name: unknown = Reflect.get(key, "name") ?? Reflect.get(key, "value");
  return typeof name === "string" ? name : undefined;
};

/** `node`'s nodes under `key`. */
const nodesOf = (node: unknown, key: string): unknown[] => {
  const value: unknown =
    typeof node === "object" && node !== null
      ? Reflect.get(node, key)
      : undefined;
  return Array.isArray(value) ? value : [];
};

/** The value of `node`, an object's property. */
const valueOf = (node: unknown): unknown =>
  typeof node === "object" && node !== null
    ? Reflect.get(node, "value")
    : undefined;

/**
 * Each kit component module's variant props and their values, from the
 * `cva` calls in its source (`Kit.components`): `variant` and `size` of
 * the button, say. A module with none has none to offer.
 */
const componentVariants = (
  components: readonly Entry[]
): Record<string, Record<string, string[]>> =>
  Object.fromEntries(
    components.map(({ specifier, id }) => {
      const variants: Record<string, string[]> = {};
      const pending: unknown[] = [parseSync(id, readText(id)).program];
      for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        if (typeof node !== "object" || node === null) {
          continue;
        }
        const callee: unknown = Reflect.get(node, "callee");
        if (
          Reflect.get(node, "type") === "CallExpression" &&
          typeof callee === "object" &&
          callee !== null &&
          Reflect.get(callee, "name") === "cva"
        ) {
          const [, options] = nodesOf(node, "arguments");
          const groups = nodesOf(options, "properties").find(
            (property) => keyName(property) === "variants"
          );
          for (const group of nodesOf(valueOf(groups), "properties")) {
            const prop = keyName(group);
            if (prop !== undefined) {
              variants[prop] = [
                ...new Set([
                  ...(variants[prop] ?? []),
                  ...nodesOf(valueOf(group), "properties").flatMap(
                    (each) => keyName(each) ?? []
                  ),
                ]),
              ];
            }
          }
        }
        const inner: unknown[] = Object.values(node);
        pending.push(...inner);
      }
      return [specifier, variants];
    })
  );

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
    const stub = `() => { throw new Error(${JSON.stringify(`The route generator called ${name}, which the compiler leaves out (build.ts)`)}); }`;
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
const buildCompiler = async (): Promise<string> =>
  await oneModule(
    isolateBuild("src/worker.ts", [routeGeneratorStandIn]),
    "The compiler"
  );

/**
 * The spec reader's module (src/spec-reader.ts), which core runs in a
 * fresh isolate of its own for each read of a vendor's OpenAPI spec. It
 * runs without Node.js compatibility.
 */
const buildSpecReader = async (): Promise<string> =>
  await oneModule(isolateBuild("src/spec-reader.ts", []), "The spec reader");

/**
 * Ultracite's lint and format (src/ultracite-worker.ts), a module of its
 * own that core runs in an isolate of its own, with oxc.wasm: it isn't
 * loaded by an isolate that only builds, nor read by core but to start
 * one that lints.
 */
const buildUltracite = async (): Promise<string> =>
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
const buildChecker = async (): Promise<string> => {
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
 * The call runtime's module (the runtime's src/app/call-runtime.ts), which
 * core adds to every isolate of an App's server functions, whatever SDK
 * the App's release sealed: `node:async_hooks` is the isolate's own
 * (`nodejs_als`).
 */
const buildCallRuntime = async (): Promise<string> =>
  await oneModule(
    isolateBuild(path.join(runtime, "src/app/call-runtime.ts"), []),
    "The call runtime"
  );

/**
 * The hardening module (the runtime's src/app/hardening.ts), which core
 * adds to every isolate of an App's server functions before the call
 * runtime, with Hardened JavaScript (SES) bundled in.
 */
const buildHardening = async (): Promise<string> =>
  await oneModule(
    isolateBuild(path.join(runtime, "src/app/hardening.ts"), []),
    "The hardening module"
  );

/** Modules with a version that changes with any change to them. */
const modulesOf = (code: Record<string, string>): KitModules => ({
  version: createHash("sha256")
    .update(JSON.stringify(code))
    .digest("hex")
    .slice(0, 16),
  modules: code,
});

/** The name of a kit file's code (`KitFiles`): the SHA-256 of its bytes, in hex. */
const fileNameOf = (code: string): string =>
  createHash("sha256").update(code).digest("hex");

/** The kit as pages load it (`KitFiles`): the file each name is, and which load only on demand. */
const filesOf = ({ code, imports, lazy }: KitBuild): KitFiles => {
  const named = Object.fromEntries(
    Object.entries(code).map(([name, text]) => [name, fileNameOf(text)])
  );
  const files: Record<string, string> = { ...named };
  for (const [name, [held]] of Object.entries(imports)) {
    // An entry's import is the file that holds it.
    if (!Object.hasOwn(code, name) && held !== undefined) {
      files[name] = named[held] ?? "";
    }
  }
  const lazyFiles = lazy.flatMap((name) => named[name] ?? []).toSorted();
  return {
    version: createHash("sha256")
      .update(JSON.stringify({ files, lazy: lazyFiles }))
      .digest("hex")
      .slice(0, 16),
    files,
    lazy: lazyFiles,
  };
};

/**
 * The most files the two kits may ship, together, a file both have once.
 * Each is a static asset of the release, listed in its manifest twice,
 * uploaded and checked as it is published, and a request for a page that
 * loads it: a file per icon made them 3,758, and the manifest 1.6 MB, past
 * the 1 MB the admin took (26.11.953). They are some 60 (`kitChunks`).
 */
const kitFileBudget = 100;

/**
 * Each file of the kits' code, under the path a release keeps it at
 * (`kitFilePath`). Fails past `kitFileBudget`.
 */
const kitChunkFiles = (
  ...builds: readonly KitBuild[]
): Record<string, string> => {
  const files = Object.fromEntries(
    builds.flatMap(({ code }) =>
      Object.values(code).map((text) => [kitFilePath(fileNameOf(text)), text])
    )
  );
  const count = Object.keys(files).length;
  if (count > kitFileBudget) {
    throw new Error(
      `The kits would ship ${count} files, more than the ${kitFileBudget} a release takes (kitFileBudget): put what made them in the kit's files (kitChunks), not a file each.`
    );
  }
  return files;
};

/** The module core imports the compiler's version from, as `#version`. */
const releaseVersionModule = path.join(dist, "version.js");

/** The version a version module names, if it is there. */
const versionIn = (file: string): string | undefined =>
  existsSync(file)
    ? /version = "(?<version>[0-9a-f]+)"/u.exec(readText(file))?.groups?.version
    : undefined;

/**
 * Puts a release's `files` in `assets`, whole or not at all: written next
 * to where they go and moved there in one step, so a server reading its
 * assets never finds some of a release's files without the others. A
 * release that is there already is left as it is, but for its directory's
 * time, which says it is the newest again (`pruneReleases`): the same
 * version is the same files, and a server may be reading them.
 */
const writeRelease = (
  assets: string,
  version: string,
  files: Record<string, string | Uint8Array>
): void => {
  const release = path.join(assets, compilerAssets.directory(version));
  if (
    Object.keys(files).every((file) => existsSync(path.join(release, file)))
  ) {
    const now = new Date();
    utimesSync(release, now, now);
    return;
  }
  mkdirSync(path.dirname(release), { recursive: true });
  const written = mkdtempSync(path.join(assets, ".compiler-"));
  try {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(written, file)), { recursive: true });
      writeFileSync(path.join(written, file), content);
    }
    // Only what a build that was killed left of this release, if anything.
    rmSync(release, { recursive: true, force: true });
    renameSync(written, release);
  } finally {
    rmSync(written, { recursive: true, force: true });
  }
};

/**
 * How many releases a build leaves in the assets, the newest first. A dev
 * server reads the release it started on until it has reloaded, about a
 * second after a build writes a new version, and removing that release
 * fails its page builds. Three covers a server that hasn't reloaded while
 * two more builds finished: the watcher's (watch.ts), or core's own build
 * as the server starts next to it. Every build keeps as many, so no build
 * has to know whether a server is running. What a release ships is the one
 * it built: the release build empties the assets before core's build
 * (scripts/release/build-release.ts).
 */
const keptReleases = 3;

/**
 * Removes all but the `keptReleases` newest releases in `assets`, by the
 * time each was put there or last built again. This build's is the newest:
 * builds run one at a time (build-lock.ts). A release that goes while this
 * looks (a frontend build emptying the assets) is skipped.
 */
const pruneReleases = (assets: string): void => {
  const releases = path.join(assets, compilerAssets.directory(""));
  const found = readdirSync(releases).flatMap((name) => {
    try {
      return [{ name, at: statSync(path.join(releases, name)).mtimeMs }];
    } catch {
      return [];
    }
  });
  const newestFirst = found.toSorted((a, b) => b.at - a.at);
  for (const { name } of newestFirst.slice(keptReleases)) {
    rmSync(path.join(releases, name), { recursive: true, force: true });
  }
};

/** Where the kit's surface report goes, beside the kit's changelog. */
const surfaceReportFile = path.join(appKit, "kit.api.md");

/** What the report reads of a library's package.json. */
const libraryManifest = z.object({ version: z.string() });

/** A file of the kit's types by its package: `/node_modules/x/y` is `x/y`. */
const packagePathOf = (file: string): string =>
  file.slice("/node_modules/".length);

/** The part of a version whose change may break its users: the major, the minor below 1.0.0. */
const breakingPartOf = (version: string): string => {
  const [major = "", minor = ""] = version.split(".");
  return major === "0" ? `0.${minor}` : major;
};

/** `node`'s field `key`, if `node` is an object. */
const fieldOf = (node: unknown, key: string): unknown =>
  typeof node === "object" && node !== null
    ? Reflect.get(node, key)
    : undefined;

/** The modules a type chunk imports: by an import, an export or `import("…")`. */
const importsOf = (file: string, text: string): string[] => {
  const imports: string[] = [];
  const pending: unknown[] = [parseSync(file, text).program];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (typeof node !== "object" || node === null) {
      continue;
    }
    const specifier = fieldOf(fieldOf(node, "source"), "value");
    if (typeof specifier === "string") {
      imports.push(specifier);
    }
    const inner: unknown[] = Object.values(node);
    pending.push(...inner);
  }
  return imports;
};

/**
 * The kit's surface report (`surfaceReportFile`): what an App page can
 * import from the kit and the page-side SDK. The libraries a page can
 * name (`specifiers` and what `chunks` import) at the part of their
 * version whose change may break it, from the package.json the kit's
 * types read (`types`); then each own module among `specifiers` as one
 * declaration, and the chunks they share, from `chunks`, the type chunks
 * of those alone. A change to it needs a new entry in the kit's changelog
 * beside it (scripts/check-kit-changelog.ts).
 */
const surfaceReport = (
  chunks: Readonly<Record<string, string>>,
  specifiers: readonly string[],
  types: Readonly<Record<string, string>>
): string => {
  const own = new Map(
    specifiers.flatMap((specifier) => {
      const file = ownModuleOf(specifier)
        ? resolveKitType(chunks, specifier)
        : undefined;
      return file === undefined ? [] : [[file, specifier] as const];
    })
  );
  const named = new Set(specifiers);
  const sections: [string, string][] = [];
  for (const [file, text] of Object.entries(chunks)) {
    if (path.posix.basename(file) === "package.json") {
      continue;
    }
    const at = packagePathOf(file);
    for (const specifier of importsOf(file, text)) {
      named.add(specifier);
    }
    const block = `\`\`\`ts\n${text.replaceAll(/[ \t]+$/gmu, "").trim()}\n\`\`\``;
    const specifier = own.get(file);
    sections.push(
      specifier === undefined
        ? [at, `## Shared: \`${at}\`\n\n${block}`]
        : [specifier, `## \`${specifier}\` (\`${at}\`)\n\n${block}`]
    );
  }
  const libraries = [
    ...new Set(
      [...named]
        .filter(
          (specifier) =>
            !specifier.startsWith(".") && ownModuleOf(specifier) === undefined
        )
        .map(packageNameOf)
    ),
  ]
    .toSorted()
    .map((name) => {
      const manifest = types[`/node_modules/${name}/package.json`];
      if (manifest === undefined) {
        throw new Error(`The kit's types don't read ${name}'s package.json`);
      }
      const { version } = libraryManifest.parse(JSON.parse(manifest));
      return `- \`${name}\` ${breakingPartOf(version)}`;
    });
  return `# The App kit's surface

<!-- Generated by packages/compiler/build.ts: don't edit it. -->

What an App page can import from the kit and the page-side SDK, as its
type check gets them: the libraries a page can name, at the part of
their version whose change may break it (the major; the minor below
1.0.0), then each module of \`@grasp-os/app-kit\`, \`@grasp-os/sdk\` and
\`@grasp-os/sdk/react\` rolled up into one declaration without doc
comments, and the chunks they share. The connector catalog is the
release's, not the kit's, so its \`ConnectorCatalog\` is empty here.
When this changes, add an entry to CHANGELOG.md beside it.

## Libraries

${libraries.join("\n")}

${sections
  .toSorted(([a], [b]) => (a < b ? -1 : 1))
  .map(([, section]) => section)
  .join("\n\n")}
`;
};

/**
 * Builds the kit, then the compiler: its files into `assets`, and the
 * version that names them into `versionModule`.
 *
 * Core has the version in its code and reads the files by it, so the two
 * are one identity and must change together. Each assets directory
 * therefore has a version module of its own: core's build writes the one
 * core ships, and core's tests write theirs (test/global-setup.ts). One
 * module for both would let a test run point a running dev server, which
 * reloads on it, at a release its own assets don't have.
 *
 * Everything it reads, it reads here, after the caller took the build's
 * lock (build-lock.ts).
 */
const buildAppCompiler = async (
  assets: string,
  versionModule: string,
  /** Own sources whose declarations are emitted from this text instead. */
  replaced: Readonly<Record<string, string>>
): Promise<void> => {
  // The kit's sources compile on oxc.wasm, as App code does.
  startOxc(await oxcWasmModule());
  const components = appKitEntries();
  const react = [
    ...reactSpecifiers.map((specifier) => ({
      specifier,
      id: reactFamilyId,
    })),
    { specifier: reactServer, id: reactServerId },
  ];
  const router = {
    specifier: routerSpecifier,
    // Its ES module build, as the kit bundles every entry: its exports named.
    id: realPath(fileURLToPath(import.meta.resolve(routerSpecifier))),
  };
  const charts = chartsEntry();
  const iconEntry = { specifier: iconFactory, id: iconFactoryId };
  const kitBuild = await buildKitModules([
    ...react,
    router,
    charts,
    ...components,
    iconEntry,
    ...sdkEntries(),
  ]);
  // The preview kit (spec 19.2.1): the same entries, React's development
  // builds, and React Fast Refresh, which the production kit never has.
  const previewKitBuild = await buildKitModules(
    [
      ...react,
      router,
      charts,
      ...components,
      iconEntry,
      ...sdkEntries([previewRefresh, previewRuntime]),
    ],
    "preview"
  );
  const imports = [
    ...reactImports,
    routerSpecifier,
    chartsSpecifier,
    ...components.map(({ specifier }) => specifier),
    pageSdk,
    sdkRoot,
  ];
  const stylesheets = collectStylesheets();
  // A page is type-checked against its imports and lucide-react's icons;
  // generated workflow code against its SDK entries too, and an App's
  // server code against the SDK's server side.
  const pageTyped = [...imports, "lucide-react"];
  const typed = [
    ...pageTyped,
    ...generatedWorkflowSdkImports,
    // An App's server code is type-checked against what it and its
    // generated modules import (app-code.ts).
    ...serverSdkImports,
    // And its tests, against the SDK's testing module and vitest's
    // `expect`, which they import as `vitest` (app-code.ts).
    "@grasp-os/sdk/testing",
    "@grasp-os/runtime/vitest",
    // A connector's source, against the SDK's connector entries alone
    // (type-check.ts `connectorTarget`).
    ...connectorSdkEntries,
  ];
  const typeSources = collectTypes(typed);
  const kit: Kit = {
    imports,
    ...(await lucideIcons()),
    stylesheets,
    moduleCandidates: candidatesByEntry(kitBuild.reaches),
    moduleImports: kitBuild.imports,
    previewModuleImports: previewKitBuild.imports,
    components: componentVariants(components),
    colors: await themeColors(stylesheets),
  };
  const kitJson = JSON.stringify(kit);
  const chunks = await typeChunks(typeSources, typed, replaced);
  // The kit's surface report: a page's imports rolled up on their own, so
  // a change to the server's types alone leaves it as it is, and with no
  // connector in the catalog, which is the release's (and core's tests'
  // own), never the kit's.
  writeFileSync(
    surfaceReportFile,
    surfaceReport(
      await rollUpTypes(
        pageTyped.filter((specifier) => ownModuleOf(specifier) !== undefined),
        { [catalogFile]: connectorCatalogSource(new Map()) }
      ),
      pageTyped,
      typeSources
    )
  );
  const encoder = new TextEncoder();
  const { blob: typesBlob, ...types } = kitTypesOf(
    Object.fromEntries(
      Object.entries(chunks.files).map(([file, text]) => [
        file,
        encoder.encode(text),
      ])
    ),
    chunks.resolved
  );
  const typesIndex = JSON.stringify(types satisfies KitTypesIndex);
  const compiler = await buildCompiler();
  const ultracite = await buildUltracite();
  const connectorBuilder = await buildConnectorBuilder();
  const specReader = await buildSpecReader();
  const checker = await buildChecker();
  // The WebAssembly the builder's esbuild runs, as the package ships it.
  const esbuild = esbuildWasm();
  // oxc's transform and parser, which the compiler's isolate runs, and
  // oxlint's and oxfmt's, which Ultracite's does, as pinned.
  const oxc = await oxcWasm();
  const kitFiles = filesOf(kitBuild);
  const kitPreviewFiles = filesOf(previewKitBuild);
  // The run hosts', App tests' and JSON workflows' isolates share one set:
  // each imports only its own entry of it (imports.ts).
  const workflowSdkModules = modulesOf(
    // Generated code imports one of the App workflows' entries: each once.
    await buildSdkModules([
      ...new Set([...sdkImports, ...generatedWorkflowSdkImports]),
    ])
  );
  const serverSdkModules = modulesOf(await buildSdkModules(serverSdkImports));
  const callRuntime = await buildCallRuntime();
  const hardening = await buildHardening();
  // Everything a build depends on: the compiler, what it knows of the kit,
  // and the kit's and the SDK's modules the App's modules import.
  const version = createHash("sha256")
    .update(compiler)
    .update(kitJson)
    .update(kitFiles.version)
    .update(kitPreviewFiles.version)
    .update(workflowSdkModules.version)
    .update(serverSdkModules.version)
    .update(callRuntime)
    .update(hardening)
    .update(ultracite)
    .update(oxc)
    .update(connectorBuilder)
    .update(specReader)
    .update(esbuild)
    .update(checker)
    .update(typesBlob)
    .update(typesIndex)
    .update(tsrsBytes)
    .update(tsrsNotice)
    .digest("hex")
    .slice(0, 16);
  writeRelease(assets, version, {
    [compilerAssets.source]: compiler,
    [compilerAssets.ultracite]: ultracite,
    [compilerAssets.oxcWasm]: oxc,
    [compilerAssets.kit]: kitJson,
    [compilerAssets.kitFiles]: JSON.stringify(kitFiles),
    [compilerAssets.kitPreviewFiles]: JSON.stringify(kitPreviewFiles),
    ...(await withBrotliTwins(kitChunkFiles(kitBuild, previewKitBuild))),
    [compilerAssets.workflowSdkModules]: JSON.stringify(workflowSdkModules),
    [compilerAssets.serverSdkModules]: JSON.stringify(serverSdkModules),
    [compilerAssets.callRuntime]: callRuntime,
    [compilerAssets.hardening]: hardening,
    [compilerAssets.connectorBuilder]: connectorBuilder,
    [compilerAssets.specReader]: specReader,
    [compilerAssets.esbuildWasm]: esbuild,
    [compilerAssets.checker]: checker,
    [compilerAssets.types]: typesBlob,
    [compilerAssets.typesIndex]: typesIndex,
    [compilerAssets.tsrsWasm]: tsrsBytes,
    [compilerAssets.tsrsNotice]: tsrsNotice,
  });
  // Core imports only the version; the rest it reads from its static
  // assets when it starts a build, so it never loads them otherwise. The
  // version goes last, once its release is in place, and in one step: a
  // dev server that reloads on it finds the whole release. A module that
  // names this version already is left alone, so a build that changes
  // nothing (a test among the kit's sources was edited) reloads nothing.
  if (versionIn(versionModule) !== version) {
    mkdirSync(path.dirname(versionModule), { recursive: true });
    const written = `${versionModule}.${process.pid}.tmp`;
    writeFileSync(written, `export const version = "${version}";\n`);
    renameSync(written, versionModule);
  }
  pruneReleases(assets);
  const kitSize = Object.values(kitBuild.code).join("").length;
  console.info(
    `App compiler ${version}: ${(compiler.length / 1e6).toFixed(1)} MB, Ultracite's lint ${(ultracite.length / 1e6).toFixed(1)} MB, and ${(kitJson.length / 1e6).toFixed(1)} MB of what it knows of the kit; kit ${kitFiles.version}: ${Object.keys(kitBuild.code).length} files, ${(kitSize / 1e6).toFixed(1)} MB`
  );
};

// `node build.ts [assets] [version module] [connector catalog]`: core's
// build runs this with its own static assets directory, core's tests with
// theirs, a version module of their own and a connector catalog of their
// own (test/global-setup.ts), and the dev watcher (watch.ts) as core's
// build does. The catalog is a file of `connector-catalog.gen.ts`'s
// source, whose declarations App code is then checked against in place of
// the runtime's: a release's are always the runtime's own.
// One at a time per assets directory: the lock is taken before any source
// is read and held until the version is written and old releases are gone.
const assets = posixPath(process.argv[2] ?? path.join(dist, "assets"));
const versionModule = posixPath(process.argv[3] ?? releaseVersionModule);
const testCatalog = process.argv.at(4);
await withBuildLock(compilerLock(assets), "the App compiler", async () => {
  const replaced =
    testCatalog === undefined
      ? {}
      : {
          [catalogFile]: readText(testCatalog),
        };
  await buildAppCompiler(assets, versionModule, replaced);
});

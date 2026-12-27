// Where the build finds what the kit is made of: the platform's own packages,
// their exports, and the entry each of the kit's modules is built from.

import { realpathSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import nativePath from "node:path";

import { z } from "zod";

import {
  kitPeers,
  previewRuntime,
  previewRefresh,
  serverRunner,
  appSdk,
  pageSdk,
  pageRuntime,
} from "./src/kit.ts";

/**
 * This build names every file with `/` between its parts, on Windows too
 * (`C:/grasp/…`), as tsrs, Vite and the kit's types do: one file, one
 * name, so the files tsrs reads match those the build hands it. Paths
 * Node gives in Windows's form (`C:\grasp\…`) are named so here.
 */
export const path = nativePath.posix;
export const posixPath = (file: string): string =>
  file.split(nativePath.sep).join("/");
export const realPath = (file: string): string => posixPath(realpathSync(file));

export const root = posixPath(import.meta.dirname);
export const dist = path.join(root, "dist");
export const modules = path.join(root, "node_modules");
export const appKit = realPath(path.join(modules, "@grasp-os/app-kit"));
const sdk = realPath(path.join(modules, "@grasp-os/sdk"));
/**
 * The runtime the SDK re-exports, as the SDK depends on it: what every
 * module of the kit is built from, App code's SDK entries included.
 */
export const runtime = realPath(
  path.join(sdk, "node_modules/@grasp-os/runtime")
);
/** The SDK's connector catalog: the release's connectors, as types. */
export const catalogFile = path.join(
  runtime,
  "src/app/connector-catalog.gen.ts"
);
/**
 * The runtime's own dependency: its types name `@grasp-os/shared`'s (a
 * workflow's `Json`, a run's errors), so the kit's type chunks
 * carry what they name of it, or a check would read each as `any`.
 */
const shared = realPath(path.join(runtime, "node_modules/@grasp-os/shared"));
/** The platform's own packages the kit's types come from, by name. */
export const ownPackages: Readonly<Record<string, string>> = {
  "@grasp-os/sdk": sdk,
  "@grasp-os/runtime": runtime,
  "@grasp-os/app-kit": appKit,
  "@grasp-os/shared": shared,
};
export const require = createRequire(path.join(root, "package.json"));

/**
 * React DOM's server rendering, which the kit provides as a file of its
 * own (`kitChunks`): only a page whose packages render to a string loads
 * it, never every page as the rest of React.
 */
export const reactServer = "react-dom/server";
/** The modules of React and React DOM the kit provides but its server rendering, by specifier. */
export const reactSpecifiers = kitPeers.filter(
  (specifier) => specifier !== reactServer
);
/** What App code may import besides `@grasp-os/app-kit` and lucide-react icons. */
export const reactImports = ["react", "react/jsx-runtime"];

// A package.json, as far as the build reads it.
export const manifestSchema = z.object({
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

export const readText = (file: string): string => readFileSync(file, "utf-8");

export const manifestOf = (dir: string) =>
  manifestSchema.parse(JSON.parse(readText(path.join(dir, "package.json"))));

export const exportsOf = (dir: string) => manifestOf(dir).exports ?? {};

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
export const sourcesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf-8" })
    .filter((file) => /\.tsx?$/u.test(file) && !notShipped.test(file))
    .map((file) => path.join(dir, posixPath(file)))
    .toSorted();

/** A kit module's entry: its specifier and the file or virtual module it is. */
export interface Entry {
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
export const appKitEntries = (): Entry[] =>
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
export const chartsSpecifier = "recharts";

/** recharts' ES module build, from the kit's dependencies. */
export const chartsEntry = (): Entry => {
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
export const ownModuleOf = (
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
export const exportTarget = (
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
export const ownSourceOf = (specifier: string): string | undefined => {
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
  [previewRuntime]: "src/app/page/preview-runtime.ts",
  [previewRefresh]: "src/app/page/preview-refresh.ts",
  [serverRunner]: "src/app/isolate/runner.ts",
};

/** The runtime file a kit module no package exports is built from, if it is one. */
export const runtimeFileOf = (specifier: string): string | undefined => {
  const file = Object.hasOwn(runtimeFiles, specifier)
    ? runtimeFiles[specifier]
    : undefined;
  return file === undefined ? undefined : path.join(runtime, file);
};

/** The source a kit module is built from: an own package's export, or a runtime file. */
export const kitSourceOf = (specifier: string): string => {
  const file = runtimeFileOf(specifier) ?? ownSourceOf(specifier);
  if (file === undefined) {
    throw new Error(`The kit has no module ${specifier}`);
  }
  return file;
};

/**
 * The page modules of the SDK and the runtime: the App SDK and React
 * hooks App code imports, and the runtime that renders a page in its
 * frame and mounts the session client (see kit.ts). The SDK re-exports
 * the runtime, so all share the client's module, and the provider the
 * runtime mounts is the one the hooks read.
 */
export const sdkEntries = (extra: readonly string[] = []): Entry[] =>
  [appSdk, pageSdk, pageRuntime, ...extra].map((specifier) => ({
    specifier,
    id: kitSourceOf(specifier),
  }));

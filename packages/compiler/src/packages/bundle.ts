/**
 * A published App's pages as one module: what a frame of a published
 * version loads of the App's own code, in one request (core bundles them
 * at the seal, app-releases.ts). esbuild bundles the modules the compiler
 * built for the frame, as they are, with no code splitting: what was a
 * module is a scope of the one file, evaluated in the order ES modules
 * evaluate, and an `import()` of one of them a promise of its namespace
 * in the same file (esbuild's lazily evaluated module), so nothing it
 * loads later can be missing.
 *
 * What stays a module of its own, imported as before: every module it
 * isn't handed. The kit's files, by the flat names the frame's import map
 * resolves, shared by every App of a release and cached by the browser,
 * some loaded only once an `import()` asks for them (`KitFiles.lazy`); and
 * the App's approved packages, at their address, each an approval's own
 * module, by whose graph core refuses a build of a package revoked since
 * (`graphsOfModules`).
 *
 * The modules are core's own build of the App's code, which compiled and
 * type-checked: nothing here runs them, and nothing is read but them.
 */
import type { Plugin } from "esbuild-wasm";
import { build } from "esbuild-wasm/esm/browser.js";

import { addressModules } from "../module-addresses.ts";
import type { AddressedModules } from "../module-addresses.ts";
import { anything, startEsbuild } from "./build.ts";

/** The App's own modules of a frame, as the compiler built them (its `PageBuild`). */
export interface FramePages extends AddressedModules {
  /** The route tree's module, which the frame's runtime imports. */
  entry: string;
}

/** Where esbuild keeps the App's modules, by flat name. */
const namespace = "app";

/**
 * Resolves each import of one of `pages`' modules (`./<address>.js`) to
 * it, and leaves every other import as it is.
 */
const pagesPlugin = ({ entry, modules, addresses }: FramePages): Plugin => {
  const byAddress = new Map(
    Object.entries(addresses).map(([name, address]) => [
      `./${address}.js`,
      name,
    ])
  );
  return {
    name: "pages",
    setup: (built) => {
      built.onResolve({ filter: anything }, ({ path, kind }) => {
        const name = kind === "entry-point" ? entry : byAddress.get(path);
        return name === undefined
          ? { path, external: true }
          : { path: name, namespace };
      });
      built.onLoad({ filter: anything, namespace }, ({ path }) => ({
        contents: Object.hasOwn(modules, path) ? modules[path] : "",
        loader: "js",
      }));
    },
  };
};

/**
 * `pages` as one ES module under their entry's name, at its address
 * (module-addresses.ts): the entry's exports its own, minified as the
 * compiler minifies each module, and every module it isn't handed
 * imported as before (see the top).
 */
export const bundlePages = async (
  pages: FramePages,
  wasmModule: WebAssembly.Module
): Promise<AddressedModules> => {
  await startEsbuild(wasmModule);
  const { outputFiles } = await build({
    entryPoints: [pages.entry],
    bundle: true,
    format: "esm",
    platform: "neutral",
    minify: true,
    write: false,
    logLevel: "silent",
    plugins: [pagesPlugin(pages)],
  });
  return await addressModules({ [pages.entry]: outputFiles[0]?.text ?? "" });
};

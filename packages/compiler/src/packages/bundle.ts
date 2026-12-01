/**
 * A published App's pages as one module: what a frame of a published
 * version loads of the App's own code, in one request (core bundles them
 * at the seal, app-releases.ts). esbuild bundles the modules the compiler
 * built for the frame, as they are, with no code splitting, so the page
 * runs as the preview of the same modules ran:
 *
 * - The App's modules evaluate in the order ES modules evaluate, each a
 *   scope of the one file; an `import()` of one is a promise of its
 *   namespace in the same file (esbuild's lazily evaluated module), which
 *   runs it only then.
 * - Each approved package stays a module of its own, at its address, as
 *   in the preview: an approval's own module, by whose graph core refuses
 *   a build of a package revoked since (`graphsOfModules`). The App's
 *   imports of it take a stand-in instead (`standIn`), which imports it in
 *   place, with `await import()`, where its module stood: it runs between
 *   the App's modules as it did (after a module that sets up what it
 *   reads, say), and only once an `import()` reaches it when only one
 *   does. A static import would be hoisted above all of the App's code,
 *   as every import of one ES module is.
 * - The kit's files stay what the frame's import map resolves, by their
 *   flat names: shared by every App of a release and cached, the
 *   platform's own code, which reads nothing an App sets as it loads.
 * - Function and class names stay (`keepNames`), as the preview's
 *   modules keep them: code may read a `name`, and a stack names them.
 *
 * The modules are core's own build of the App's code, which compiled:
 * nothing here runs them, and nothing is read but them.
 */
import type { Message, Plugin } from "esbuild-wasm";
import { build } from "esbuild-wasm/esm/browser.js";

import { addressModules } from "../module-addresses.ts";
import type { AddressedModules } from "../module-addresses.ts";
import { anything, messagesOf, startEsbuild } from "./build.ts";

/** A frame's App modules, as the compiler built them (its `PageBuild`). */
export interface FramePages extends AddressedModules {
  /** The route tree's module, which the frame's runtime imports. */
  entry: string;
  /**
   * Its approved packages' modules, which stay its own (`modules` holds
   * none of them; `addresses` each), by name, with the names each
   * exports (`packageExportNames`).
   */
  packages: Record<string, string[]>;
}

/** The pages bundled, or what esbuild said stopped it. */
export type BundledPages =
  | ({ ok: true } & AddressedModules)
  | { ok: false; errors: string[] };

/**
 * The stand-in of the approved package at `address`, which exports
 * `names`: the package's module imported where the stand-in is evaluated,
 * each name re-exported as it was once the package ran. A name may be any
 * string (`"*"`, a CommonJS package's namespace): each goes as a string.
 */
const standIn = (address: string, names: readonly string[]): string => {
  const exported = names.map((name, at) => ({ name, local: `e${at}` }));
  return [
    `const m = await import(${JSON.stringify(address)});`,
    ...exported.map(
      ({ name, local }) => `const ${local} = m[${JSON.stringify(name)}];`
    ),
    `export { ${exported.map(({ name, local }) => `${local} as ${JSON.stringify(name)}`).join(", ")} };`,
  ].join("\n");
};

/**
 * Resolves the App's modules among `pages`, each approved package's to
 * its stand-in, and leaves every other import (the kit's, a stand-in's
 * import of its package) as it is.
 */
const pagesPlugin = ({
  entry,
  modules,
  addresses,
  packages,
}: FramePages): Plugin => {
  const byAddress = new Map(
    Object.entries(addresses).map(([name, address]) => [
      `./${address}.js`,
      name,
    ])
  );
  const moduleOf = (name: string): string => {
    const code = Object.hasOwn(modules, name) ? modules[name] : undefined;
    if (code === undefined) {
      throw new Error(`The page's build names ${name}, which is missing.`);
    }
    return code;
  };
  return {
    name: "pages",
    setup: (built) => {
      built.onResolve({ filter: anything }, ({ path, kind, namespace }) => {
        if (kind === "entry-point") {
          return { path: entry, namespace: "app" };
        }
        const name = namespace === "app" ? byAddress.get(path) : undefined;
        if (name === undefined) {
          return { path, external: true };
        }
        return Object.hasOwn(packages, name)
          ? { path, namespace: "package", pluginData: packages[name] }
          : { path: name, namespace: "app" };
      });
      built.onLoad({ filter: anything, namespace: "app" }, ({ path }) => ({
        contents: moduleOf(path),
        loader: "js",
      }));
      built.onLoad(
        { filter: anything, namespace: "package" },
        ({ path, pluginData }: { path: string; pluginData?: string[] }) => ({
          contents: standIn(path, pluginData ?? []),
          loader: "js",
        })
      );
    },
  };
};

/** Most of esbuild's errors one answer carries, each cut short. */
const maxErrors = 20;
const errorLength = 500;

const errorsOf = (messages: readonly Message[]): string[] =>
  messages.slice(0, maxErrors).map(({ text }) => text.slice(0, errorLength));

/**
 * `pages` as one ES module under their entry's name, at its address
 * (module-addresses.ts), the entry's exports its own (see the top); or
 * what esbuild said stopped it.
 */
export const bundlePages = async (
  pages: FramePages,
  wasmModule: WebAssembly.Module
): Promise<BundledPages> => {
  await startEsbuild(wasmModule);
  let code: string | undefined;
  try {
    const { outputFiles } = await build({
      entryPoints: [pages.entry],
      bundle: true,
      format: "esm",
      platform: "neutral",
      // No syntax lowered, as the compiler lowers none of the App's.
      target: "esnext",
      minify: true,
      keepNames: true,
      // Text as it is, not escaped to ASCII: smaller for a page in Dutch.
      // oxlint-disable-next-line unicorn/text-encoding-identifier-case -- esbuild's charset is "ascii" or "utf8", no other spelling
      charset: "utf8",
      write: false,
      logLevel: "silent",
      plugins: [pagesPlugin(pages)],
    });
    code = outputFiles[0]?.text;
  } catch (error) {
    const messages = messagesOf(error);
    if (messages === undefined) {
      throw error;
    }
    return { ok: false, errors: errorsOf(messages) };
  }
  if (code === undefined) {
    throw new Error("esbuild wrote no bundle of the pages.");
  }
  return { ok: true, ...(await addressModules({ [pages.entry]: code })) };
};

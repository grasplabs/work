/**
 * An App's published pages, bundled: what a release seals in place of one
 * module per file, as Vite builds for production what its dev server
 * serves file by file. A preview keeps its modules unbundled, so a write
 * loads only what it changed (module-addresses.ts); a release never
 * changes, so its pages load as a few chunks instead: the entry, a chunk
 * per lazy route, and what they share. Tree-shaken and minified.
 *
 * In: the compiler's build of the pages (worker.ts), each module importing
 * the App's others by address (`./<address>.js`), the kit's by flat name,
 * and an approved package's entry by the address of its file. Out: the
 * chunks, by flat name, addressed again (`addressModules`), so a frame
 * loads them as it loads any build's modules. The kit's modules and the
 * packages' files stay imports, as they were: the import map, their
 * integrity, the policy's directories and the one React every page shares
 * are the same for a bundled build.
 *
 * It runs in the bundler's isolate (bundler.ts), never in core: App code
 * is hostile input, read here and never run. Nothing but the modules it
 * is handed is read: an import of anything else is left to the frame,
 * whose import map resolves only the kit's names.
 */
import { addressModules } from "@grasp-os/shared/module-addresses";
import type { build, BuildResult, Plugin } from "esbuild-wasm";

import { messagesOf, refusalsOf } from "./esbuild-messages.ts";

/** The pages' modules as a build makes them (worker.ts `PageBuild`). */
export interface PageModules {
  /** Each module's code, by flat name, importing the others by address. */
  modules: Record<string, string>;
  /** Each module's address, by flat name. */
  addresses: Record<string, string>;
  /** The flat name of the module the frame renders: the route tree's. */
  entry: string;
}

/**
 * The pages bundled (`bundlePages`), or what esbuild failed them with:
 * each message naming the pages' modules by their flat names, never the
 * addresses it read them at.
 */
export type PageBundle =
  | ({ ok: true } & PageModules)
  | { ok: false; refusals: string[] };

/** An import of one of the build's modules, or a package's file: by address. */
const addressImport = /^\.\/(?<address>[0-9a-f]{64})\.js$/u;

/** Every path, as esbuild's filters take it: Go's syntax has no `u` flag. */
// oxlint-disable-next-line require-unicode-regexp
const anything = /.*/;

/** The namespace the App's own modules are loaded from. */
const appNamespace = "app";

/** How the chunks import the entry's chunk, were it imported. */
const entryImport = "./entry.js";

/**
 * Resolves the App's modules from `byAddress` and leaves every other
 * import as it is written: the kit's flat names, and the packages' files.
 */
const appModules = (
  byAddress: ReadonlyMap<string, string>,
  entry: string
): Plugin => ({
  name: "app-modules",
  setup: (builder) => {
    builder.onResolve({ filter: anything }, ({ path, kind }) => {
      if (kind === "entry-point") {
        return { path: entry, namespace: appNamespace };
      }
      const address = addressImport.exec(path)?.groups?.address;
      return address !== undefined && byAddress.has(address)
        ? { path: address, namespace: appNamespace }
        : { path, external: true };
    });
    builder.onLoad(
      { filter: anything, namespace: appNamespace },
      ({ path }) => ({
        contents: byAddress.get(path) ?? "",
        loader: "js",
      })
    );
  },
});

/** `text`, an esbuild message, naming each of the pages' modules it names by address (`app:<address>`) by its flat name. */
const namedIn = (text: string, names: ReadonlyMap<string, string>): string =>
  text.replaceAll(
    /app:(?<address>[0-9a-f]{64})/gu,
    (found, address: string) => names.get(address) ?? found
  );

/**
 * `pages` bundled by `esbuild`, which its caller started: the entry as its
 * own flat name, every other chunk as `app~chunk-<hash>.js`, each at its
 * address. Deterministic, so the same pages always seal the same chunks.
 * Pages esbuild fails (an import of an export no module has, say) are
 * answered with its messages; anything else it throws is thrown on.
 */
export const bundlePages = async (
  pages: PageModules,
  esbuild: typeof build
): Promise<PageBundle> => {
  const byAddress = new Map(
    Object.entries(pages.addresses).map(([name, address]) => [
      address,
      pages.modules[name] ?? "",
    ])
  );
  const entry = pages.addresses[pages.entry];
  if (entry === undefined) {
    throw new Error(`The pages' entry ${pages.entry} has no address.`);
  }
  let result: BuildResult<{ write: false }>;
  try {
    result = await esbuild({
      entryPoints: [entry],
      bundle: true,
      splitting: true,
      format: "esm",
      platform: "browser",
      minify: true,
      treeShaking: true,
      legalComments: "none",
      outdir: "/",
      entryNames: "entry",
      chunkNames: "chunk-[hash]",
      write: false,
      logLevel: "silent",
      plugins: [appModules(byAddress, entry)],
    });
  } catch (error) {
    const messages = messagesOf(error);
    if (messages === undefined) {
      throw error;
    }
    const names = new Map(
      Object.entries(pages.addresses).map(([name, address]) => [address, name])
    );
    return {
      ok: false,
      refusals: refusalsOf(
        messages.map(({ text, location }) => ({
          text: namedIn(
            typeof location?.file === "string" && location.file.length > 0
              ? `${location.file}: ${text}`
              : text,
            names
          ),
        }))
      ),
    };
  }
  // Each chunk by the name its importers import it by (`./chunk-<hash>.js`),
  // so addressing points those imports at its address.
  const written = Object.fromEntries(
    result.outputFiles.map(({ path, text }) => [`.${path}`, text])
  );
  const { modules, addresses } = await addressModules(written);
  const named = (path: string): string =>
    path === entryImport ? pages.entry : `app~${path.slice("./".length)}`;
  return {
    ok: true,
    modules: Object.fromEntries(
      Object.entries(modules).map(([path, code]) => [named(path), code])
    ),
    addresses: Object.fromEntries(
      Object.entries(addresses).map(([path, address]) => [named(path), address])
    ),
    entry: pages.entry,
  };
};

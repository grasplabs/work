import path from "node:path";

import {
  createCompiledCatalog,
  getCatalogForFile,
  getCatalogs,
} from "@lingui/cli/api";
import type { LinguiConfigNormalized } from "@lingui/conf";
import { normalizePath } from "vite-plus";
import type { Plugin } from "vite-plus";

// A page or site that says little of what the whole app does loads its own
// part of its language's catalog: only the messages whose ids the part's
// modules hold. It is filled in as its chunk is written, before the chunk's
// name is hashed, so the name changes with what it holds.
//
// The app's parts are its lean pages' (lean-parts.ts), each imported as
// `messages.po?lean=<page>`; the research site is one part by itself, for
// every catalog it imports (apps/research/vite.config.ts).
//
// Out of a build (the dev server, tests) a part is the whole catalog:
// everything is there to look up.

const catalogImport = /\.po(?:\?lean=(?<asked>\w+))?$/u;
// Not ending in `.po`, which the Lingui plugin would compile whole.
const leanCatalogId = "\0lean-catalog:";
const leanCatalogEnd = ".lean";

/**
 * What a module's code may name a class or a message by: its runs between
 * quotes and blanks. Splitting a Tailwind class such as `w-[calc(100%-1px)]`
 * apart would lose it, so brackets stay in.
 */
const tokenBreak = /[\s"'`]+/u;

export const withoutQuery = (id: string): string => id.split("?")[0] ?? id;

/** Whether the module `id` is a catalog, whole or a part. */
export const isCatalog = (id: string): boolean =>
  id.startsWith(leanCatalogId) || withoutQuery(id).endsWith(".po");

/** The build's module graph, as far as a part's modules need. */
export interface Graph {
  getModuleIds: () => Iterable<string>;
  getModuleInfo: (id: string) =>
    | {
        isEntry: boolean;
        importedIds: readonly string[];
        dynamicallyImportedIds: readonly string[];
      }
    | null
    | undefined;
}

/** The raw messages of the catalog file `file`, in its language. */
const translations = async (
  config: LinguiConfigNormalized,
  file: string
): Promise<{ locale: string; messages: Record<string, string> }> => {
  const found = getCatalogForFile(
    path.relative(config.rootDir, file),
    await getCatalogs(config)
  );
  if (!found) {
    throw new Error(`catalog-parts: ${file} is no catalog of lingui.config.ts`);
  }
  const { locale, catalog } = found;
  const { messages } = await catalog.getTranslations(locale, {
    fallbackLocales: config.fallbackLocales,
    sourceLocale: config.sourceLocale,
  });
  return { locale, messages };
};

/**
 * The plugin that fills in each part, and every token a part's modules
 * hold, once the build's graph is whole.
 */
export const catalogParts = <Part extends string>({
  linguiConfig,
  partOf,
  modules,
}: {
  linguiConfig: LinguiConfigNormalized;
  /**
   * The part a catalog's import gets, by the `lean` it asks for, if any;
   * undefined for the whole catalog.
   */
  partOf: (asked: string | undefined) => Part | undefined;
  /** The modules of a part. */
  modules: (graph: Graph, part: Part) => Iterable<string>;
}): {
  plugin: Plugin;
  usedBy: (graph: Graph, part: Part) => ReadonlySet<string>;
} => {
  let building = false;
  /** Each module's tokens: what its code may name a class or message by. */
  const tokens = new Map<string, Set<string>>();
  /** Each lean catalog's placeholder, and the catalog it stands for. */
  const catalogs = new Map<
    string,
    { part: Part; locale: string; messages: Record<string, string> }
  >();
  /** Each part's tokens, once worked out. */
  const used = new Map<Part, Set<string>>();

  const usedBy = (graph: Graph, part: Part): Set<string> => {
    let found = used.get(part);
    if (found === undefined) {
      found = new Set();
      for (const id of modules(graph, part)) {
        for (const token of tokens.get(id) ?? []) {
          found.add(token);
        }
      }
      used.set(part, found);
    }
    return found;
  };

  const plugin: Plugin = {
    name: "grasp:catalog-parts",
    configResolved: (config) => {
      building = config.command === "build";
    },
    buildStart: () => {
      tokens.clear();
      catalogs.clear();
      used.clear();
    },
    resolveId: {
      order: "pre",
      handler(source, importer) {
        const found = catalogImport.exec(source);
        if (found === null || importer === undefined) {
          return null;
        }
        const part = partOf(found.groups?.asked);
        if (part === undefined) {
          return null;
        }
        // In the form of every other module id, a path with forward slashes
        // on every system, which the catalog's id carries to
        // locale-preload.ts.
        const file = normalizePath(
          path.resolve(path.dirname(importer), withoutQuery(source))
        );
        return building
          ? `${leanCatalogId}${part}:${file}${leanCatalogEnd}`
          : file;
      },
    },
    async load(id) {
      if (!id.startsWith(leanCatalogId)) {
        return null;
      }
      const [name, file = ""] = id
        .slice(leanCatalogId.length, -leanCatalogEnd.length)
        .split(/:(?<file>.*)/u);
      const part = partOf(name);
      if (part === undefined) {
        throw new Error(`catalog-parts: ${id} is of no part`);
      }
      this.addWatchFile(file);
      const { locale, messages } = await translations(linguiConfig, file);
      // A name the chunk keeps as it is, for the lean messages to replace.
      const placeholder = `__grasp_lean_catalog_${part}_${locale.replaceAll(/\W/gu, "_")}__`;
      catalogs.set(placeholder, { part, locale, messages });
      return {
        code: `export const messages = JSON.parse(${placeholder});`,
        moduleType: "js",
      };
    },
    transform(code, id) {
      if (building && !id.startsWith(leanCatalogId)) {
        tokens.set(id, new Set(code.split(tokenBreak)));
      }
      return null;
    },
    renderChunk(code) {
      let filled = code;
      for (const [placeholder, { part, locale, messages }] of catalogs) {
        if (filled.includes(placeholder)) {
          const partUses = usedBy(this, part);
          const lean = Object.fromEntries(
            Object.entries(messages).filter(([id]) => partUses.has(id))
          );
          // As JSON: `{"messages": {…}}`.
          const { source, errors } = createCompiledCatalog(locale, lean, {
            namespace: "json",
          });
          const parsed: unknown = JSON.parse(source);
          if (
            typeof parsed !== "object" ||
            parsed === null ||
            !("messages" in parsed)
          ) {
            throw new Error(
              `catalog-parts: Lingui compiled ${locale} as no catalog`
            );
          }
          if (errors.length > 0) {
            this.warn(
              `catalog-parts: ${errors.length} messages of ${locale} don't compile`
            );
          }
          filled = filled.replace(
            placeholder,
            JSON.stringify(JSON.stringify(parsed.messages))
          );
        }
      }
      return filled === code ? null : { code: filled, map: null };
    },
  };

  return { plugin, usedBy };
};

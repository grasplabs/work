import path from "node:path";

import {
  createCompiledCatalog,
  getCatalogForFile,
  getCatalogs,
} from "@lingui/cli/api";
import type { LinguiConfigNormalized } from "@lingui/conf";
import { Features, transform } from "lightningcss";
import type { Rule, StyleSheet } from "lightningcss";
import { normalizePath } from "vite-plus";
import type { Plugin } from "vite-plus";

import { isLeanPage, leanPages, stylesMeta } from "./src/lean-pages.ts";
import type { LeanPage } from "./src/lean-pages.ts";

// Each lean page (src/lean-pages.ts) loads its own part of the app's
// stylesheet and of its language's catalog: what the modules it can run
// use, worked out here from the build's own module graph. Every other page
// loads the whole, as before (src/page-parts.ts).
//
// A module a page "can run" is the app's entry (main.tsx), the route tree
// it loads for the page, the page's route, or any module those import,
// statically or not, but never another route's page, another route tree
// main.tsx loads, or a catalog. Whatever else that takes in (the app's
// route tree imports much of the app) only makes a part bigger, never
// short.
//
// - A catalog imported as `messages.po?lean=<page>` keeps only the
//   messages whose ids those modules hold. It is filled in as its chunk is
//   written, before the chunk's name is hashed, so the name changes with
//   what it holds.
// - The stylesheet comes in two parts. What every page paints first: the
//   rules written by hand (Damsko's base, tokens, themes and fonts, the
//   app's own: src/styles.css), which index.html links, so
//   the browser paints with them before any script has come. Then the
//   rules generated for class names (StyleX's atomic rules, Tailwind's
//   utilities): a lean page's copy keeps those for the class names such a
//   module holds, the whole every one. Each part keeps the whole's order,
//   and every generated rule follows every rule written by hand in it, so
//   the parts loaded in that order (the whole after a lean copy too) win
//   as the whole stylesheet alone. index.html names each page's part in a
//   meta tag, for the app to load the one the page needs
//   (src/page-parts.ts) and the preload script to fetch it early
//   (locale-preload.ts).
//
// Out of a build (the dev server, tests) a lean catalog is the whole
// catalog and the stylesheet stays whole: everything is there to look up.

const leanQuery = /\.po\?lean=(?<page>\w+)$/u;
// Not ending in `.po`, which the Lingui plugin would compile whole.
const leanCatalogId = "\0lean-catalog:";
const leanCatalogEnd = ".lean";

/**
 * What a module's code may name a class or a message by: its runs between
 * quotes and blanks. Splitting a Tailwind class such as `w-[calc(100%-1px)]`
 * apart would lose it, so brackets stay in.
 */
const tokenBreak = /[\s"'`]+/u;

/**
 * StyleX's class names: its atomic ones, `x` and a hash, as `x1rhsv17`,
 * and its default marker's, which a rule for a part that follows its
 * marked ancestor names beside its own.
 */
const stylexClass = /^x[a-z\d]{4,10}$|^x-default-marker$/u;

/** Every class name a selector (or anything) holds, at any depth. */
const classNames = (value: unknown, found: string[] = []): string[] => {
  if (Array.isArray(value)) {
    for (const each of value) {
      classNames(each, found);
    }
  } else if (typeof value === "object" && value !== null) {
    const fields = new Map<string, unknown>(Object.entries(value));
    const name = fields.get("name");
    if (fields.get("type") === "class" && typeof name === "string") {
      found.push(name);
    }
    for (const each of fields.values()) {
      classNames(each, found);
    }
  }
  return found;
};

/** The class names Tailwind's `utilities` layer makes rules for. */
const utilityClasses = (css: Buffer): Set<string> => {
  const found = new Set<string>();
  const visit = (rules: readonly Rule[], inUtilities: boolean): void => {
    for (const rule of rules) {
      if (rule.type === "style") {
        if (inUtilities) {
          for (const name of classNames(rule.value.selectors)) {
            found.add(name);
          }
        }
      } else if (
        rule.type === "media" ||
        rule.type === "supports" ||
        rule.type === "container" ||
        rule.type === "layer-block"
      ) {
        visit(
          rule.value.rules,
          inUtilities ||
            (rule.type === "layer-block" &&
              rule.value.name?.join(".") === "utilities")
        );
      }
    }
  };
  transform({
    filename: "whole.css",
    code: css,
    visitor: {
      StyleSheet: (sheet: StyleSheet) => {
        visit(sheet.rules, false);
      },
    },
  });
  return found;
};

/** The rules that hold other rules, kept whole while any rule in them is. */
const holders: ReadonlySet<string> = new Set([
  "media",
  "supports",
  "container",
  "layer-block",
  "scope",
  "starting-style",
]);

/** What a part of the stylesheet holds (`stylesheetPart`). */
export interface Part {
  /** Every rule written by hand: what every page paints first. */
  hand?: boolean;
  /**
   * The generated rules for these class names: a rule is kept when one of
   * its selectors names classes among them alone (a rule for a state or a
   * place none of them is in goes). Every generated rule without it; none
   * with an empty set.
   */
  used?: ReadonlySet<string>;
  /**
   * Keyframes and registered properties (StyleX's), which only generated
   * rules use. By default with the generated rules and not with the hand
   * part alone; false where nothing that is drawn moves.
   */
  animations?: boolean;
}

/**
 * A part of the stylesheet `css` (above). A rule is generated
 * when it names classes, all of them made by Tailwind's `utilities` layer
 * or by StyleX; anything else that isn't a rule for a selector (a font, a
 * layer's order) goes with the hand-written rules. A rule only goes: one
 * changed would be written back from Lightning CSS's own tree, which
 * doesn't read back every rule it writes. A rule written by hand after a
 * generated one fails: the parts would no longer keep the whole's order.
 */
export const stylesheetPart = (
  css: string,
  { hand = false, used, animations = !hand }: Part
): string => {
  const code = Buffer.from(css);
  const utilities = utilityClasses(code);
  const isGenerated = (names: readonly string[]): boolean =>
    names.length > 0 &&
    names.every((name) => stylexClass.test(name) || utilities.has(name));
  let generatedSeen = false;
  const keeps = (rule: Rule): boolean => {
    if (holders.has(rule.type)) {
      return true;
    }
    if (rule.type === "keyframes" || rule.type === "property") {
      return animations;
    }
    if (rule.type !== "style") {
      return hand;
    }
    const generated = isGenerated(classNames(rule.value.selectors));
    if (!generated && generatedSeen) {
      throw new Error(
        `lean-parts: a rule written by hand follows a generated one, at line ${rule.value.loc.line}`
      );
    }
    generatedSeen ||= generated;
    if (!generated) {
      return hand;
    }
    if (used === undefined) {
      return true;
    }
    return rule.value.selectors.some((selector) => {
      const names = classNames(selector);
      return names.length > 0 && names.every((name) => used.has(name));
    });
  };
  // Written for the same browsers already: nothing to lower again, and
  // Damsko's `light-dark()` stays as it is (vite.config.ts).
  const options = {
    filename: "part.css",
    minify: true,
    exclude: Features.LightDark,
  };
  // A definition can precede its use. Lightning CSS visits declarations
  // only in the rules we keep, so collect names here and prune in the
  // existing second pass. The whole app still gets every keyframe.
  const referenced = new Set<string>();
  const kept = transform({
    ...options,
    code,
    visitor: {
      Rule: (rule) => (keeps(rule) ? undefined : []),
      Declaration: (declaration) => {
        if (
          declaration.property === "animation-name" ||
          declaration.property === "animation"
        ) {
          for (const value of declaration.value) {
            const name = "name" in value ? value.name : value;
            if (name.type !== "none") {
              referenced.add(name.value);
            }
          }
        }
      },
      // Custom properties and declarations containing var() have raw tokens.
      Token: (token) => {
        if (token.type === "ident" || token.type === "string") {
          referenced.add(token.value);
        }
      },
    },
  }).code;
  // Once more, which drops what holds nothing any more (`@media …{}`).
  return transform({
    ...options,
    code: kept,
    visitor: {
      Rule: {
        keyframes: (rule) =>
          used !== undefined && !referenced.has(rule.value.name.value)
            ? []
            : undefined,
      },
    },
  }).code.toString();
};

/** The build's module graph, as far as a page's modules need. */
interface Graph {
  ids: () => Iterable<string>;
  info: (id: string) =>
    | {
        isEntry: boolean;
        importedIds: readonly string[];
        dynamicallyImportedIds: readonly string[];
      }
    | null
    | undefined;
}

const withoutQuery = (id: string): string => id.split("?")[0] ?? id;
const isRouteSplit = (id: string): boolean => id.includes("?tsr-split");
const isCatalog = (id: string): boolean =>
  id.startsWith(leanCatalogId) || withoutQuery(id).endsWith(".po");

/** The modules the lean `page` can run (above), from the build's graph. */
export const leanModules = (
  graph: Graph,
  srcDir: string,
  page: LeanPage
): Set<string> => {
  const { route, routes } = leanPages[page];
  // The graph's ids are paths with forward slashes on every system, as Vite
  // writes them, so these are too.
  const ownRoute = path.posix.join(srcDir, route);
  const ownRoutes = path.posix.join(srcDir, routes);
  // Every route tree main.tsx may load (lean-pages.ts `routesAt`): the app's, which is
  // an entry of the build too (vite.config.ts) that only the pages it
  // serves run, and each lean page's.
  const routeTrees = new Set([
    path.posix.join(srcDir, "app-routes.tsx"),
    ...Object.values(leanPages).map((each) =>
      path.posix.join(srcDir, each.routes)
    ),
  ]);
  const roots = [...graph.ids()].filter(
    (id) =>
      (graph.info(id)?.isEntry === true && !routeTrees.has(id)) ||
      id === ownRoutes ||
      (isRouteSplit(id) && withoutQuery(id) === ownRoute)
  );
  const seen = new Set<string>();
  const next = [...roots];
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    const info = seen.has(id) ? undefined : graph.info(id);
    seen.add(id);
    if (info) {
      next.push(
        ...info.importedIds,
        // main.tsx loads one route tree (a root already) of those it
        // may load, by the page.
        ...info.dynamicallyImportedIds.filter(
          (each) =>
            !isCatalog(each) &&
            !routeTrees.has(each) &&
            !(isRouteSplit(each) && withoutQuery(each) !== ownRoute)
        )
      );
    }
  }
  return seen;
};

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
    throw new Error(`lean-parts: ${file} is no catalog of lingui.config.ts`);
  }
  const { locale, catalog } = found;
  const { messages } = await catalog.getTranslations(locale, {
    fallbackLocales: config.fallbackLocales,
    sourceLocale: config.sourceLocale,
  });
  return { locale, messages };
};

/** Every token the modules the lean `page` can run hold. */
const usedTokens = (
  context: {
    getModuleIds: () => IterableIterator<string>;
    getModuleInfo: Graph["info"];
  },
  tokens: ReadonlyMap<string, ReadonlySet<string>>,
  srcDir: string,
  page: LeanPage
): Set<string> => {
  const used = new Set<string>();
  const modules = leanModules(
    {
      ids: () => context.getModuleIds(),
      info: (id) => context.getModuleInfo(id),
    },
    srcDir,
    page
  );
  for (const id of modules) {
    for (const token of tokens.get(id) ?? []) {
      used.add(token);
    }
  }
  return used;
};

export const leanParts = ({
  linguiConfig,
  firstPaintClasses,
}: {
  linguiConfig: LinguiConfigNormalized;
  /**
   * The class names of what index.html draws before the app runs (the
   * outline, outline-prerender.ts), whose generated rules the first part
   * holds too.
   */
  firstPaintClasses: () => ReadonlySet<string>;
}): Plugin[] => {
  let building = false;
  let base = "/";
  let srcDir = "";
  /** Each module's tokens: what its code may name a class or message by. */
  const tokens = new Map<string, Set<string>>();
  /** Each lean catalog's placeholder, and the catalog it stands for. */
  const catalogs = new Map<
    string,
    { page: LeanPage; locale: string; messages: Record<string, string> }
  >();
  /** Each lean page's tokens, once worked out. */
  const used = new Map<LeanPage, Set<string>>();
  const usedBy = (
    context: Parameters<typeof usedTokens>[0],
    page: LeanPage
  ): Set<string> => {
    const found = used.get(page) ?? usedTokens(context, tokens, srcDir, page);
    used.set(page, found);
    return found;
  };

  /**
   * Before Vite writes, into index.html and each chunk's preload list, the
   * stylesheet the chunks import (main.tsx): a lean page would load the
   * whole with them. The app links the one it needs itself.
   */
  const unlinkStyles: Plugin = {
    name: "grasp:lean-parts-unlink-styles",
    apply: "build",
    generateBundle: {
      order: "pre",
      handler(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type === "chunk") {
            output.viteMetadata?.importedCss.clear();
          }
        }
      },
    },
  };

  const parts: Plugin = {
    name: "grasp:lean-parts",
    configResolved: (config) => {
      building = config.command === "build";
      ({ base } = config);
      srcDir = path.posix.join(config.root, "src");
    },
    buildStart: () => {
      tokens.clear();
      catalogs.clear();
      used.clear();
    },
    resolveId: {
      order: "pre",
      handler(source, importer) {
        const page = leanQuery.exec(source)?.groups?.page;
        if (page === undefined || importer === undefined) {
          return null;
        }
        if (!isLeanPage(page)) {
          throw new Error(`lean-parts: ${page} is no lean page`);
        }
        // In the form of every other module id (above), which the
        // catalog's id carries to locale-preload.ts.
        const file = normalizePath(
          path.resolve(path.dirname(importer), withoutQuery(source))
        );
        return building
          ? `${leanCatalogId}${page}:${file}${leanCatalogEnd}`
          : file;
      },
    },
    async load(id) {
      if (!id.startsWith(leanCatalogId)) {
        return null;
      }
      const [page = "", file = ""] = id
        .slice(leanCatalogId.length, -leanCatalogEnd.length)
        .split(/:(?<file>.*)/u);
      if (!isLeanPage(page)) {
        throw new Error(`lean-parts: ${page} is no lean page`);
      }
      this.addWatchFile(file);
      const { locale, messages } = await translations(linguiConfig, file);
      // A name the chunk keeps as it is, for the lean messages to replace.
      const placeholder = `__grasp_lean_catalog_${page}_${locale.replaceAll(/\W/gu, "_")}__`;
      catalogs.set(placeholder, { page, locale, messages });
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
      for (const [placeholder, { page, locale, messages }] of catalogs) {
        if (filled.includes(placeholder)) {
          const pageUses = usedBy(this, page);
          const lean = Object.fromEntries(
            Object.entries(messages).filter(([id]) => pageUses.has(id))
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
              `lean-parts: Lingui compiled ${locale} as no catalog`
            );
          }
          if (errors.length > 0) {
            this.warn(
              `lean-parts: ${errors.length} messages of ${locale} don't compile`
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
    generateBundle: {
      // After StyleX added its rules to the stylesheet.
      order: "post",
      handler(_options, bundle) {
        if (!building) {
          return;
        }
        const html = bundle["index.html"];
        if (
          html?.type !== "asset" ||
          typeof html.source !== "string" ||
          !html.source.includes("</head>")
        ) {
          throw new Error("lean-parts: the build has no index.html");
        }
        const stylesheets = Object.values(bundle).filter(
          (output) =>
            output.type === "asset" && output.fileName.endsWith(".css")
        );
        const [whole] = stylesheets;
        if (
          stylesheets.length !== 1 ||
          whole?.type !== "asset" ||
          typeof whole.source !== "string"
        ) {
          throw new Error("lean-parts: the build has no one stylesheet");
        }
        const emit = (name: string, source: string): string =>
          `${base}${this.getFileName(this.emitFile({ type: "asset", name, source }))}`;
        // In place of the stylesheet Vite wrote, its two parts (above).
        Reflect.deleteProperty(bundle, whole.fileName);
        // What the page paints first, right after the head's own script
        // (src/theme.js), which so never waits for it: as early as the
        // browser can ask for it, before the app's modules.
        // With the generated rules what index.html draws before the app
        // (the outline) names, which come again in the app's part, in the
        // same order: the hand-written ones first.
        const firstPaintCss = stylesheetPart(whole.source, {
          hand: true,
          used: firstPaintClasses(),
          animations: false,
        });
        const firstPaint = `<link rel="stylesheet" href="${emit("first-paint.css", firstPaintCss)}">`;
        const metas = [
          `<meta name="${stylesMeta("whole")}" content="${emit("app.css", stylesheetPart(whole.source, {}))}">`,
        ];
        for (const page of Object.keys(leanPages).filter(isLeanPage)) {
          const pageUses = usedBy(this, page);
          metas.push(
            `<meta name="${stylesMeta(page)}" content="${emit(`${page}.css`, stylesheetPart(whole.source, { used: pageUses }))}">`
          );
        }
        const headScript = /<script src="[^"]+"><\/script>/u.exec(
          html.source
        )?.[0];
        if (headScript === undefined) {
          throw new Error("lean-parts: index.html has no head script");
        }
        html.source = html.source
          .replace(headScript, `${headScript}\n    ${firstPaint}`)
          .replace("</head>", `  ${metas.join("\n    ")}\n  </head>`);
      },
    },
  };

  return [unlinkStyles, parts];
};

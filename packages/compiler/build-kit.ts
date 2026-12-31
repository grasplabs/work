// The kit's modules, as a page and an App's isolates load them, and what
// the compiler knows of them: their files, icons, stylesheets, class
// candidates and component variants.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { parse as parseImports } from "es-module-lexer/js";
import { parseSync, build } from "vite-plus";
import type { Plugin, Rolldown, InlineConfig } from "vite-plus";
import { z } from "zod";

import { production } from "./build-bundler.ts";
import { chunksOf } from "./build-chunks.ts";
import {
  realPath,
  path,
  modules,
  manifestOf,
  readText,
  require,
  reactSpecifiers,
  reactServer,
  appKit,
  sourcesIn,
  chartsSpecifier,
  root,
  kitSourceOf,
  exportsOf,
} from "./build-sources.ts";
import type { Entry } from "./build-sources.ts";
import { extractCandidates } from "./src/candidates.ts";
import { compileReact } from "./src/compile.ts";
import {
  previewRuntime,
  previewRefresh,
  pageRuntime,
  routerSpecifier,
  pageSdk,
  iconFactory,
  appSdk,
  kitModuleName,
  kitStylesheet,
} from "./src/kit.ts";
import type { Kit } from "./src/kit.ts";

/**
 * lucide-react's icons: each export name App code imports one by, the
 * name of its icon, and each icon's data (`Kit.iconData`), as its own
 * module has it. Its index re-exports every icon module, one line each:
 * `export { default as A, default as B } from './icons/a.mjs';`. Icons
 * are no modules of the kit's: a page's are a module of its build
 * (`pageIcons`), made from their data.
 */
export const lucideIcons = async (): Promise<
  Pick<Kit, "icons" | "iconData">
> => {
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
export const iconFactoryId = "\0kit-icon-factory";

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
export const reactFamilyId = "\0kit-react";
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
export const reactServerId = "\0kit-react-server";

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
export const candidatesByEntry = (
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
    appSdk,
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
export const claimsOf = (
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
export interface KitBuild {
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
export const buildKitModules = async (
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
export const buildSdkModules = async (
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
 * `data:` URLs (`font-src data:`, core's http/security-headers.ts), so each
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
export const collectStylesheets = (): Record<string, string> => {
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
export const componentVariants = (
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

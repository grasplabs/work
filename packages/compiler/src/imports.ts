import { moduleExportNameOf, wholeEntry } from "@grasp-os/shared/packages";
import { parse } from "es-module-lexer/js";
import type { Import } from "es-module-lexer/js";

import {
  appCodeImport,
  isRelative,
  pageImportError,
  typeImportError,
} from "./app-code.ts";
import { isTypeOnlyFile, routeTreePath } from "./inputs.ts";
import {
  appModuleName,
  iconFactory,
  kitModuleName,
  kitPeers,
  ownEntry,
  packageFilesOf,
  packageModuleIn,
  packageModulePrefix,
  packageRefusal,
  pageDataModel,
  pageIcons,
  pageReferences,
  pageRootNames,
  routerSpecifier,
  sdkRoot,
} from "./kit.ts";
import type { BundledPackages, Kit } from "./kit.ts";
import type { Transformed } from "./oxc.ts";
import { child, children, parsed } from "./syntax.ts";
import type { Node } from "./syntax.ts";

/** An import in a source file, as written. */
export interface ImportSite {
  /** The module it names; undefined for an `import()` of a computed value. */
  specifier: string | undefined;
  line: number | undefined;
  /** The names it imports, or undefined for a default or namespace import. */
  names: string[] | undefined;
  /**
   * Whether it brings in types alone (`import type`, `export type … from`,
   * `typeof import()`), which compiling erases: held only to what the file
   * must never reach (`typeImportError`).
   */
  typeOnly?: true;
  /**
   * Whether it is an ambient module (`declare module "…" { }`), which
   * declares a module by name rather than importing one: what it holds
   * names modules too, and it shadows any module of that name.
   */
  ambient?: true;
}

/**
 * The modules a transformed file's source names (oxc.ts `Transformed`),
 * as written: type-only ones too, which the transform erases but which
 * still name modules, some no file may name.
 */
export const importSitesOf = ({ sites }: Transformed): ImportSite[] =>
  sites.map(({ specifier, line, names, typeOnly, ambient }) => ({
    specifier: specifier ?? undefined,
    line,
    names: names ?? undefined,
    ...(typeOnly === true ? { typeOnly } : {}),
    ...(ambient === true ? { ambient } : {}),
  }));

/** A change to a module's code: `text` in place of `start` to `end`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/** What an import is pointed at: a module, or a statement in its place. */
type Pointed = string | { statement: string };

/** An import of a module in compiled code: what es-module-lexer finds but `import.meta`. */
type ModuleImport = Exclude<Import, { type: "import-meta" }>;

/**
 * `code`, a module oxc's transform made, with its imports pointed
 * elsewhere, as es-module-lexer finds them: each import's specifier
 * replaced by the module `point` answers for it, which throws for one
 * that isn't allowed, or the whole statement by the statement it answers.
 * Every specifier goes in quoted (`JSON.stringify`), quotes and all, so
 * nothing a name holds reads as code.
 */
const pointImports = (
  code: string,
  point: (site: ModuleImport) => Pointed
): string => {
  const [imports] = parse(code);
  const edits = imports.flatMap((site): Edit[] => {
    if (site.type === "import-meta") {
      return [];
    }
    const pointed = point(site);
    if (typeof pointed !== "string") {
      return [
        {
          start: site.importStart,
          end: site.importEnd,
          text: pointed.statement,
        },
      ];
    }
    // An `import()`'s span is its argument, quotes and all; a static
    // import's, the specifier's text alone, between its quotes.
    const quoted = JSON.stringify(pointed);
    return site.type === "dynamic"
      ? [{ start: site.start, end: site.end, text: quoted }]
      : [{ start: site.start - 1, end: site.end + 1, text: quoted }];
  });
  let text = "";
  let at = 0;
  for (const { start, end, text: edit } of edits) {
    text += code.slice(at, start) + edit;
    at = end;
  }
  return text + code.slice(at);
};

/**
 * Why a compiled import of a package is refused: it takes what the
 * package's module doesn't export (an approved package's built module, or
 * the build's icons module for lucide-react). Said where the source
 * imports `specifier`.
 */
export class PackageImportError extends Error {
  override name = "PackageImportError";
  readonly specifier: string;

  constructor(message: string, specifier: string) {
    super(message);
    this.specifier = specifier;
  }
}

/** The names each entry's built module exports, read once a build. */
const builtExports = new WeakMap<BundledPackages, Map<string, Set<string>>>();

/** The names the module `bundled` built for `entry` exports. */
const exportsOfEntry = (
  bundled: BundledPackages,
  entry: string
): ReadonlySet<string> => {
  const read = builtExports.get(bundled) ?? new Map<string, Set<string>>();
  builtExports.set(bundled, read);
  const known = read.get(entry);
  if (known !== undefined) {
    return known;
  }
  const code = Object.hasOwn(bundled.modules, entry)
    ? bundled.modules[entry]
    : undefined;
  const names = new Set(
    parse(code ?? "")[1].flatMap((each) =>
      each.type === "reexport-all" ? [] : [each.name]
    )
  );
  read.set(entry, names);
  return names;
};

/**
 * An import of an approved package's entry (`site` of `code`), held to
 * the names its built module (`module`, built down to what the App takes
 * of it) exports, and pointed at it: a name it doesn't export is refused
 * here, never left to fail in a page or an isolate. An entry's whole is
 * its module's `*` export, the package builder's: its namespace, or a
 * CommonJS entry's stand-in for one, as Vite's interop gives one; an
 * `import * as`, an `export * as` and an `import()` of it take that; an
 * `export *` of it is refused, as its module re-exports only what is
 * taken by name. Undefined when only the specifier changes.
 */
const packageStatement = (
  code: string,
  site: Import,
  module: string,
  bundled: BundledPackages
): string | undefined => {
  const specifier = site.specifier ?? "";
  const exported = exportsOfEntry(bundled, specifier);
  const lacks = (name: string): PackageImportError =>
    new PackageImportError(
      `"${specifier}" doesn't export "${name}": import only what it exports, and check the name's spelling and case.`,
      specifier
    );
  if (site.type === "dynamic") {
    if (!exported.has(wholeEntry)) {
      throw lacks(wholeEntry);
    }
    return `import(${JSON.stringify(module)}).then((m)=>m[${JSON.stringify(wholeEntry)}])`;
  }
  const [read] = children(
    parsed("statement.js", code.slice(site.importStart, site.importEnd))
      ?.program,
    "body"
  );
  if (read?.type === "ExportAllDeclaration") {
    const as = moduleExportNameOf(child(read, "exported"));
    if (as === undefined) {
      throw new PackageImportError(
        `export * can't re-export "${specifier}": an npm package's module gives only the names the App takes of it. Re-export each name instead, as export { name } from "${specifier}".`,
        specifier
      );
    }
    return `export{${JSON.stringify(wholeEntry)} as ${JSON.stringify(as)}}from${JSON.stringify(module)}`;
  }
  const specifiers = children(read, "specifiers");
  // [the name taken, what it is called here]
  const taken = specifiers.map((each): [string, string] => {
    const local = moduleExportNameOf(child(each, "local")) ?? "";
    if (each.type === "ImportDefaultSpecifier") {
      return ["default", local];
    }
    if (each.type === "ImportNamespaceSpecifier") {
      return [wholeEntry, local];
    }
    return each.type === "ExportSpecifier"
      ? [local, moduleExportNameOf(child(each, "exported")) ?? local]
      : [moduleExportNameOf(child(each, "imported")) ?? "", local];
  });
  // Every name taken, `"*"` included (`import { "*" as all }`), which a
  // namespace import takes too, below.
  for (const [name] of taken) {
    if (name === "default" && !exported.has(name)) {
      throw new PackageImportError(
        `"${specifier}" has no default export: import its names instead, as import { name } from "${specifier}".`,
        specifier
      );
    }
    if (!exported.has(name)) {
      throw lacks(name);
    }
  }
  // Only an `import * as` changes more than its specifier: the namespace
  // is the module's `"*"` export.
  if (
    read?.type !== "ImportDeclaration" ||
    !specifiers.some((each) => each.type === "ImportNamespaceSpecifier")
  ) {
    return undefined;
  }
  return `import{${taken.map(([name, local]) => `${JSON.stringify(name)} as ${local}`).join(",")}}from${JSON.stringify(module)}`;
};

/**
 * `site` of `code`, an import pointed at `module`: held to what the
 * module exports when it is an approved package's (`packageStatement`).
 */
const pointedAt = (
  code: string,
  site: ModuleImport,
  module: string,
  bundled: BundledPackages | undefined
): Pointed => {
  const statement =
    bundled === undefined || !module.startsWith(packageModulePrefix)
      ? undefined
      : packageStatement(code, site, module, bundled);
  return statement === undefined ? module : { statement };
};

/** Why an import of icons can't be read: it names none of them. */
const iconsByName =
  "import or export icons from lucide-react by name, e.g. { InboxIcon }.";

/**
 * A name a statement takes or gives, which the icons' statements are
 * written with: only ever an identifier, whose name holds nothing but an
 * identifier's characters. A string name (`export { A as "b" }`) is
 * refused: written back, its text could read as code.
 */
const identifierOf = (node: Node | undefined): string => {
  const name = node?.type === "Identifier" ? node.name : undefined;
  if (typeof name !== "string") {
    throw new TypeError(
      "Icons from lucide-react are imported and exported under plain names, never strings: { InboxIcon }, or { InboxIcon as Inbox }."
    );
  }
  return name;
};

/** The module of a build that holds the icons its pages import (`pageIcons`). */
export const pageIconsModule = appModuleName(pageIcons.path);

/**
 * An import or re-export of lucide-react icons by name (`statement`, as
 * oxc's transform printed it), as the same from the build's icons module
 * (`pageIconsModule`), each icon and the module added to `imported`:
 * `import { InboxIcon as Inbox } from "lucide-react"` imports `InboxIcon
 * as Inbox` from it. Read with oxc's parser. Its names are those the
 * compiled code uses as values: a type lucide-react declares
 * (`LucideIcon`), imported without `type`, is gone, as TypeScript's own
 * emit drops it. Every one left must be an icon (`Kit.icons`, the names
 * its icon data goes by).
 */
const iconStatement = (
  statement: string,
  kit: Kit,
  imported: ModuleImports
): string => {
  const [read] = children(parsed("icons.js", statement)?.program, "body");
  if (read === undefined) {
    throw new TypeError(iconsByName);
  }
  const icons: string[] = [];
  const named = children(read, "specifiers").map((each) => {
    if (each.type === "ExportSpecifier") {
      const local = identifierOf(child(each, "local"));
      icons.push(local);
      return `${local} as ${identifierOf(child(each, "exported"))}`;
    }
    if (each.type !== "ImportSpecifier") {
      throw new TypeError(iconsByName);
    }
    const taken = identifierOf(child(each, "imported"));
    icons.push(taken);
    return `${taken} as ${identifierOf(child(each, "local"))}`;
  });
  const unknown = icons.filter(
    (icon) => ownEntry(kit.icons, icon) === undefined
  );
  if (unknown.length > 0) {
    throw new PackageImportError(
      `${unknown.map((icon) => `"${icon}"`).join(", ")} is not a lucide-react icon.`,
      "lucide-react"
    );
  }
  if (named.length === 0) {
    return "";
  }
  for (const icon of icons) {
    imported.icons.add(icon);
  }
  imported.app.add(pageIconsModule);
  const keyword = read.type === "ExportNamedDeclaration" ? "export" : "import";
  return `${keyword}{${named.join(",")}}from${JSON.stringify(pageIconsModule)}`;
};

/**
 * The code of a build's icons module (`pageIcons`): each of `names` (an
 * icon's export names, as App code imports them) made from its icon's
 * data with the kit's `createLucideIcon`, once per icon, whatever names
 * it goes by. In order, so the same icons are the same bytes.
 */
export const iconsModuleCode = (names: Iterable<string>, kit: Kit): string => {
  const byIcon = new Map<string, string[]>();
  for (const name of [...new Set(names)].toSorted()) {
    const icon = ownEntry(kit.icons, name);
    if (icon === undefined || ownEntry(kit.iconData, icon) === undefined) {
      throw new Error(`"${name}" is not a lucide-react icon.`);
    }
    byIcon.set(icon, [...(byIcon.get(icon) ?? []), name]);
  }
  const icons = [...byIcon].toSorted(([a], [b]) => (a < b ? -1 : 1));
  return [
    `import{createLucideIcon as c}from${JSON.stringify(kitModuleName(iconFactory))};`,
    ...icons.map(
      ([icon, exported], index) =>
        `const i${index}=c(${kit.iconData[icon] ?? ""});export{${exported.map((name) => `i${index} as ${name}`).join(",")}};`
    ),
  ].join("\n");
};

/** How an import may name an App file: as written, or without its extension. */
const importSuffixes = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** The App file a relative import names, if there is one. */
export const resolveRelative = (
  importer: string,
  specifier: string,
  files: ReadonlySet<string>
): string | undefined => {
  const parts = importer.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) {
        return undefined;
      }
    } else if (part !== ".") {
      parts.push(part);
    }
  }
  const path = parts.join("/");
  return importSuffixes
    .map((suffix) => `${path}${suffix}`)
    .find((candidate) => files.has(candidate));
};

/** The packages App code may import from, for error messages. */
const packagesOf = (kit: Kit): string =>
  [
    ...new Set(
      [...kit.imports, "lucide-react"].map((specifier) =>
        specifier
          .split("/")
          .slice(0, specifier.startsWith("@") ? 2 : 1)
          .join("/")
      )
    ),
  ].join(", ");

/**
 * How a type import may name an App file, as TypeScript resolves one:
 * as written, by its extension (declarations included), or as a folder's
 * index.
 */
const typeSuffixes = [
  "",
  ".ts",
  ".tsx",
  ".d.ts",
  "/index.ts",
  "/index.tsx",
  "/index.d.ts",
];

const scriptExtension = /\.(?:js|jsx)$/u;

/**
 * The App file a page's type import names, if there is one: resolved
 * as TypeScript would (`./types` for `types.d.ts` or `types/index.d.ts`,
 * `./x.js` for `x.ts`), but only ever among `files`, the build's own, so
 * no path, folder or extension reaches anything else.
 */
export const resolveTypeFile = (
  file: string,
  specifier: string,
  files: ReadonlySet<string>
): string | undefined => {
  const parts = file.split("/").slice(0, -1);
  for (const part of specifier.replace(scriptExtension, "").split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) {
        return undefined;
      }
    } else if (part !== ".") {
      parts.push(part);
    }
  }
  const path = parts.join("/");
  return typeSuffixes
    .map((suffix) => `${path}${suffix}`)
    .find((candidate) => files.has(candidate));
};

/** A specifier TypeScript resolves as a path rather than by name: relative, or absolute. */
const pathSpecifier = /^(?:\.\.?(?:\/|$)|\/)/u;

/**
 * Why a type import of App code that isn't a page's names a path that
 * isn't one of the App's files (`files`, everything the build was given),
 * or undefined when it names a module or one of them. By name, a type
 * reaches only the modules its check gives its kind (type-check.ts);
 * by path, it would reach the kit's files the check holds out of reach.
 */
export const typeFileError = (
  file: string,
  specifier: string | undefined,
  files: ReadonlySet<string>
): string | undefined =>
  specifier !== undefined &&
  pathSpecifier.test(specifier) &&
  (specifier.startsWith("/") ||
    resolveTypeFile(file, specifier, files) === undefined)
    ? `"${specifier}" is not one of the App's files: a type names the App's own files by a relative path, and modules by name.`
    : undefined;

/**
 * Why a type-only import in a page, component or declaration file isn't
 * allowed, or undefined when it is: held to what its values may import,
 * but for the names they may take (a type of the SDK root's beyond
 * `{ v }`, any lucide-react name). An allowlist, so no path reaches what
 * the kit doesn't list: nothing under node_modules, nothing absolute,
 * only the build's own files and the kit's modules by name.
 */
export const pageTypeImportError = (
  { specifier, ambient }: Pick<ImportSite, "specifier" | "ambient">,
  file: string,
  files: ReadonlySet<string>,
  kit: Kit
): string | undefined => {
  // The route tree the host generates registers the App's routes with
  // TanStack Router as TanStack's own generator writes it: augmenting the
  // router's registry, never declaring a module of its own.
  if (ambient && file === routeTreePath && specifier === routerSpecifier) {
    return undefined;
  }
  if (ambient) {
    return specifier === undefined
      ? "declare global is never in a page's files: it would declare globals the page doesn't give the App."
      : `declare module "${specifier}" is never in a page's files: it would declare, or shadow, a module the kit doesn't give the App. Import what the kit has instead.`;
  }
  if (specifier === undefined) {
    return "import() must name a module in quotes.";
  }
  const server = typeImportError(file, specifier, true);
  if (server !== undefined) {
    return server;
  }
  if (isRelative(specifier)) {
    const resolved = resolveTypeFile(file, specifier, files);
    // The server code a build reads for the references' types alone is
    // never a page's, however a path reaches it (a folder's index).
    return resolved === undefined ||
      (isTypeOnlyFile(resolved) && file !== pageReferences.path)
      ? `"${specifier}" is not a file of this App's pages.`
      : undefined;
  }
  if (specifier === pageReferences.specifier) {
    return files.has(pageReferences.path)
      ? undefined
      : `"${specifier}" holds the references the host generates from the App's server code (grasp.config.ts, server/), which this App doesn't have yet.`;
  }
  if (specifier === pageDataModel.specifier) {
    return files.has(pageDataModel.path)
      ? undefined
      : `"${specifier}" holds the types of the App's tables, generated from server/schema.ts, which this App doesn't have yet.`;
  }
  return specifier === "lucide-react" ||
    kit.imports.includes(specifier) ||
    packageModuleIn(files, specifier) !== undefined
    ? undefined
    : `"${specifier}" is outside the kit. Pages can import the App's own files and ${packagesOf(kit)}.`;
};

/**
 * Why a page's value import of `specifier` names a declaration file
 * among `declarations` (`declarationFile`), or undefined when it names
 * none: a declaration holds types alone and is never a module, so a value
 * import of one would be undefined at run time. Resolved among `files`
 * and `declarations` together, in TypeScript's order (`x.tsx` before
 * `x.d.ts`, `x.d.ts` before `x/index.ts`), so the file the type check
 * reads is the file the page runs, or the import is refused.
 */
export const declarationValueImportError = (
  { specifier, typeOnly }: Pick<ImportSite, "specifier" | "typeOnly">,
  file: string,
  {
    files,
    declarations,
  }: {
    readonly files: ReadonlySet<string>;
    readonly declarations: ReadonlySet<string>;
  }
): string | undefined => {
  if (typeOnly || specifier === undefined || !isRelative(specifier)) {
    return undefined;
  }
  const resolved = resolveTypeFile(
    file,
    specifier,
    new Set([...files, ...declarations])
  );
  return resolved !== undefined && declarations.has(resolved)
    ? `"${specifier}" is ${resolved}, a declaration file: it holds only types, so import it with import type.`
    : undefined;
};

/** Why a page's import isn't allowed, or undefined when it is. */
export const importError = (
  { specifier, names, typeOnly, ambient }: ImportSite,
  file: string,
  files: ReadonlySet<string>,
  kit: Kit,
  /** The App's approved packages, for why one of them didn't build for a page. */
  bundled?: BundledPackages
): string | undefined => {
  if (typeOnly) {
    return pageTypeImportError({ specifier, ambient }, file, files, kit);
  }
  if (specifier === undefined) {
    return "import() must name a module in quotes.";
  }
  const server = pageImportError(file, specifier);
  if (server !== undefined) {
    return server;
  }
  if (isRelative(specifier)) {
    return resolveRelative(file, specifier, files) === undefined
      ? `"${specifier}" is not a file in this App.`
      : undefined;
  }
  if (specifier === pageReferences.specifier) {
    return files.has(pageReferences.path)
      ? undefined
      : `"${specifier}" holds the references the host generates from the App's server code (grasp.config.ts, server/), which this App doesn't have yet.`;
  }
  // Which names are icons is the compiled code's to say (`iconStatement`):
  // a type imported without `type` is gone from it.
  if (specifier === "lucide-react") {
    return names === undefined ? iconsByName : undefined;
  }
  if (
    specifier === sdkRoot &&
    (names === undefined || names.some((name) => !pageRootNames.has(name)))
  ) {
    return `Pages import only { v } from ${sdkRoot}, and its types: the rest is the App's server code.`;
  }
  if (
    kit.imports.includes(specifier) ||
    packageModuleIn(files, specifier) !== undefined
  ) {
    return undefined;
  }
  return (
    packageRefusal(bundled, specifier, "in a page") ??
    `"${specifier}" is outside the kit and the App's approved packages. Pages can import the App's own files, ${packagesOf(kit)}, and the npm packages its builder approved: ask for one (again, if it was removed) with env.build.resolveDependencies, and import it once it is approved.`
  );
};

/** What one compiled file imports, by flat module name. */
export interface ModuleImports {
  /** The App's own modules. */
  app: Set<string>;
  /** The kit's modules. */
  kit: Set<string>;
  /** lucide-react's icons, by export name, from the build's icons module (`pageIconsModule`). */
  icons: Set<string>;
}

/** What the React Compiler's output imports, besides what App code may. */
const compilerRuntime = "react/compiler-runtime";

/**
 * Points a compiled module's imports (`code`, `file`'s) at flat module
 * names: App files by path, kit modules by specifier, and lucide-react's
 * icons at the build's icons module (`pageIconsModule`), so a page loads
 * only the icons it uses, in one file. It adds the modules it points at,
 * and the icons, to `imported`.
 *
 * It reads compiled code, so it also sees the imports the React Compiler
 * and the JSX transform added, which the check of the source can't: a
 * `@jsxImportSource` comment, for one, makes JSX import from any package.
 * Anything that isn't the kit or the App's own files throws, and so does
 * a name an approved package's module (`bundled`) doesn't export
 * (`packageStatement`), or an icon lucide-react doesn't have
 * (`iconStatement`).
 */
export const rewriteImports = (
  code: string,
  file: string,
  files: ReadonlySet<string>,
  kit: Kit,
  imported: ModuleImports,
  bundled?: BundledPackages
): string => {
  const allowed = new Set([...kit.imports, compilerRuntime]);
  const kitModule = (module: string): string => {
    imported.kit.add(module);
    return module;
  };
  const moduleFor = (specifier: string | undefined): string => {
    if (specifier === undefined) {
      throw new Error("import() must name a module in quotes.");
    }
    if (
      specifier === pageReferences.specifier &&
      files.has(pageReferences.path)
    ) {
      const module = appModuleName(pageReferences.path);
      imported.app.add(module);
      return module;
    }
    // The kit's own module before an approved package of the same name:
    // the kit's chart and a page's charts share one recharts, never a copy
    // the App approved besides.
    if (!isRelative(specifier) && allowed.has(specifier)) {
      return kitModule(kitModuleName(specifier));
    }
    const approved = packageModuleIn(files, specifier);
    if (approved !== undefined) {
      imported.app.add(approved);
      return approved;
    }
    if (!isRelative(specifier)) {
      if (!allowed.has(specifier)) {
        throw new Error(
          `"${specifier}" is outside the kit, and the compiled file imports it: remove what adds it, such as a @jsxImportSource comment.`
        );
      }
      return kitModule(kitModuleName(specifier));
    }
    const target = resolveRelative(file, specifier, files);
    if (target === undefined) {
      throw new Error(`"${specifier}" is not a file in this App.`);
    }
    const module = appModuleName(target);
    imported.app.add(module);
    return module;
  };
  return pointImports(code, (site) =>
    site.type === "static" && site.specifier === "lucide-react"
      ? {
          statement: iconStatement(
            code.slice(site.importStart, site.importEnd),
            kit,
            imported
          ),
        }
      : pointedAt(code, site, moduleFor(site.specifier), bundled)
  );
};

/**
 * Approved package file `code`, as core's package builder made it, its
 * imports of the other files of its build, each by the specifier the
 * builder wrote (`./<file>`), pointed at their flat names (`siblings`,
 * `packageFilesOf`; each told to `found`), and any other at what
 * `outside` gives for it: the one way a page's and a server's builds
 * point them.
 */
const pointedPackageFile = (
  code: string,
  siblings: ReadonlyMap<string, string>,
  outside: (specifier: string | undefined) => string,
  found?: (sibling: string) => void
): string =>
  pointImports(code, ({ specifier }) => {
    const sibling =
      specifier === undefined ? undefined : siblings.get(specifier);
    if (sibling === undefined) {
      return outside(specifier);
    }
    found?.(sibling);
    return sibling;
  });

/**
 * Points an approved package's page file (`code`, bundled in core's
 * package builder with the kit's React left out) at the kit and at the
 * other files of its build (`pointedPackageFile`): React and React DOM
 * are the kit's own modules, never a copy of the package's. Adds the kit
 * modules it points at to `imported`, and the files of its build to its
 * App modules, which a page loads with it.
 */
export const rewritePackageImports = (
  code: string,
  kit: Kit,
  imported: ModuleImports,
  siblings: ReadonlyMap<string, string>
): string =>
  pointedPackageFile(
    code,
    siblings,
    (specifier) => {
      // React's alone, as the package builder leaves only those out: any
      // other of the kit's modules (its `createLucideIcon` as
      // `lucide-react`) is no package's whole.
      const module =
        specifier !== undefined && kitPeers.includes(specifier)
          ? kitModuleName(specifier)
          : undefined;
      if (module === undefined || !Object.hasOwn(kit.moduleImports, module)) {
        throw new Error(
          `An approved package imports ${String(specifier)}, which neither it nor the kit has.`
        );
      }
      imported.kit.add(module);
      return module;
    },
    (sibling) => {
      imported.app.add(sibling);
    }
  );

/**
 * Each file of the build `bundled` (`packageFilesOf`) by its flat name,
 * pointed at the others by theirs (`pointedPackageFile`), as every module
 * of an App's build imports another: what an App's server code and tests
 * load, where a package's build imports nothing but its own files.
 */
export const packageModulesByName = (
  bundled: BundledPackages | undefined
): Map<string, string> => {
  const { files, siblings } = packageFilesOf(bundled);
  return new Map(
    [...files].map(([name, code]) => [
      name,
      pointedPackageFile(code, siblings, (specifier) => {
        throw new Error(
          `An approved package imports ${String(specifier)}, which its build doesn't have.`
        );
      }),
    ])
  );
};

/**
 * Code built here that runs outside the pages: a JSON workflow's
 * generated module. It imports its own files and a few of the platform's
 * modules, by the flat name each is loaded under.
 */
export interface CodeKind {
  /** What the code is, for messages, such as "Workflow". */
  name: string;
  folder: string;
  /** The modules it may import besides its own files, and their flat names. */
  imports: ReadonlyMap<string, string>;
}

/**
 * The runtime's modules core's own entry modules import in the isolates
 * it runs: the workflow runtime a sealed run's host drives
 * (`@grasp-os/runtime/workflow`, sealed-isolate.ts) and the test runner
 * an App's tests run on (`@grasp-os/runtime/testing`, app-tests.ts), and
 * what those tests import beside it, built with the runner: the SDK's
 * testing entry, so the suites they declare are the ones it runs; its
 * root, whose `defineSchema` made the schema a suite runs over, so the
 * runner reads it; and vitest's `expect`, which they import as `vitest`
 * (app-code.ts).
 */
export const sdkImports = [
  "@grasp-os/runtime/workflow",
  "@grasp-os/runtime/testing",
  "@grasp-os/sdk/testing",
  "@grasp-os/sdk",
  "@grasp-os/runtime/vitest",
] as const;

/**
 * The modules the code the host generates from a JSON workflow
 * (grasp-workflow/2, @grasp-os/workflow-schema) imports: the workflow SDK,
 * the helpers only generated code calls included, and nothing else, not
 * even the testing module beside it.
 */
export const generatedWorkflowSdkImports = ["@grasp-os/sdk/workflow"] as const;

/** Generated workflow code imports only `generatedWorkflowSdkImports`. */
export const generatedWorkflowCode: CodeKind = {
  name: "Generated workflow",
  folder: ".grasp/",
  imports: new Map(
    generatedWorkflowSdkImports.map((specifier) => [
      specifier,
      kitModuleName(specifier),
    ])
  ),
};

const javascriptExtension = /\.js$/u;

/**
 * The file a relative import names: as `resolveRelative` finds it, or
 * written with `.js` for the `.ts` file, as TypeScript's own ES module
 * output wants it.
 */
const resolveCodeFile = (
  importer: string,
  specifier: string,
  files: ReadonlySet<string>
): string | undefined =>
  resolveRelative(importer, specifier, files) ??
  (specifier.endsWith(".js")
    ? resolveRelative(
        importer,
        specifier.replace(javascriptExtension, ".ts"),
        files
      )
    : undefined);

/** Why an import in `kind` code isn't allowed, or undefined when it is. */
export const codeImportError = (
  kind: CodeKind,
  {
    specifier,
    typeOnly,
    ambient,
  }: Pick<ImportSite, "specifier" | "typeOnly" | "ambient">,
  file: string,
  files: ReadonlySet<string>,
  /** What its types may name by path: every file the build was given. */
  typeFiles: ReadonlySet<string> = files
): string | undefined => {
  // Generated workflow code is the host's own: an ambient module there
  // reaches nothing.
  if (ambient) {
    return undefined;
  }
  if (typeOnly) {
    if (specifier !== undefined && kind.imports.has(specifier)) {
      return undefined;
    }
    return (
      typeImportError(file, specifier, false) ??
      typeFileError(file, specifier, typeFiles)
    );
  }
  if (specifier === undefined) {
    return "import() must name a module in quotes.";
  }
  if (isRelative(specifier)) {
    return resolveCodeFile(file, specifier, files) === undefined
      ? `"${specifier}" is not a file of the App's ${kind.name.toLowerCase()} (${kind.folder}).`
      : undefined;
  }
  return kind.imports.has(specifier)
    ? undefined
    : `"${specifier}" can't be imported here. ${kind.name} code can import its own files in ${kind.folder} and ${[...kind.imports.keys()].join(", ")}.`;
};

/**
 * Points a compiled module's imports (`code`, `file`'s) at the flat names
 * of the App's files and the platform's modules. Like `rewriteImports`,
 * it reads compiled code, so it also sees imports the source check can't,
 * and throws on anything `kind` can't import.
 */
export const rewriteCodeImports = (
  code: string,
  kind: CodeKind,
  file: string,
  files: ReadonlySet<string>
): string =>
  pointImports(code, ({ specifier }) => {
    const error = codeImportError(kind, { specifier }, file, files);
    if (error !== undefined || specifier === undefined) {
      throw new Error(error);
    }
    const target = isRelative(specifier)
      ? resolveCodeFile(file, specifier, files)
      : undefined;
    return target === undefined
      ? (kind.imports.get(specifier) ?? specifier)
      : appModuleName(target);
  });

/**
 * Points the imports of a compiled file of an App's server code of spec
 * 8's layout (app-code.ts) at flat module names, throwing on any its kind
 * can't import, and on a name an approved package's module (`bundled`)
 * doesn't export (`packageStatement`).
 */
export const rewriteAppCodeImports = (
  code: string,
  file: string,
  files: ReadonlySet<string>,
  bundled?: BundledPackages
): string =>
  pointImports(code, (site) => {
    const resolved = appCodeImport(file, site.specifier, files);
    if ("error" in resolved) {
      throw new Error(resolved.error);
    }
    return pointedAt(code, site, resolved.module, bundled);
  });

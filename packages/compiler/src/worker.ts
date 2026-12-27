/**
 * The App compiler, as it runs in its own isolate (a Dynamic Worker, one
 * per release, which every App's builds share). It has no bindings and no
 * network: it reads the files it is given and what it knows of the kit,
 * nothing else.
 *
 * Each App file becomes one ES module: oxc runs the React Compiler,
 * strips types and turns JSX into calls (oxc.wasm, compile.ts), then its
 * imports are pointed at flat module names (imports.ts, kit.ts). There is
 * no bundler: the kit's modules are built once per release and shared by
 * every App, and a build says which of them, and which of the App's own,
 * each page loads. The App is type-checked, and its classes checked
 * against the kit's design system (classes.ts), whatever the compile
 * found, so a build names everything there is to fix at once (its lint is
 * a check of its own: ultracite.ts); once it all passes, Tailwind compiles
 * the CSS for the classes in the App's sources and in the kit modules it
 * loads.
 */
import { pageFunctionsDeclaration } from "@grasp-os/runtime/host";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { addressModules } from "@grasp-os/shared/module-addresses";
import { packageFileOf } from "@grasp-os/shared/packages";
import type { LoadedPackageFile } from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";
import { parse as parseImports } from "es-module-lexer/js";
import { compile } from "tailwindcss";

import kit from "#kit";

import {
  appCodeFiles,
  appCodeImport,
  appCodeKind,
  appTestFiles,
  isAppLayout,
  isAppTestSuite,
  isServerModule,
  maxAppTestSuites,
  serverCodeFolders,
  serverSdkImports,
  serverEntryPath,
  serverEntrySource,
  strayTestFileMessage,
  strayTestFiles,
  typeImportError,
} from "./app-code.ts";
import { assertNoBindings } from "./authority.ts";
import { extractCandidates } from "./candidates.ts";
import { checkParts, partCharacters } from "./check-parts.ts";
import type { TypeCheckPlan, Unchecked } from "./checked-build.ts";
import { classProblems, designSitesOf } from "./classes.ts";
import type { DesignSites } from "./classes.ts";
import { compileReact, refreshNames, stripTypes } from "./compile.ts";
import { CssCache } from "./css-cache.ts";
import { errorDiagnostic, isError } from "./diagnostic.ts";
import type { Diagnostic, Location } from "./diagnostic.ts";
import { directivesIn, referencedPath, referenceError } from "./directives.ts";
import type { DirectiveSite } from "./directives.ts";
import {
  declarationValueImportError,
  importError,
  typeFileError,
  PackageImportError,
  rewriteAppCodeImports,
  generatedWorkflowSdkImports,
  rewriteGeneratedWorkflowImports,
  iconsModuleCode,
  pageIconsModule,
  rewriteImports,
  pageTypeImportError,
  importSitesOf,
} from "./imports.ts";
import type { ImportSite, ModuleImports } from "./imports.ts";
import {
  entryDigests,
  lookupsOf,
  moduleKeys,
  moduleRecordOf,
  noIncrements,
  pageSources,
  recordText,
  resolutionsOf,
  resolvedAlike,
} from "./increments.ts";
import type {
  BuildMetrics,
  FreshRecords,
  Handed,
  IncrementalBuild,
  Lookup,
  Lookups,
  ModuleRecord,
} from "./increments.ts";
import {
  appCodeLimitErrors,
  buildFiles,
  declarationFile,
  limitErrors,
  generatedWorkflowEntry,
  generatedWorkflowErrors,
  isDesignLinted,
  isTypeOnlyFile,
  pagesFolder,
  routeTreePath,
} from "./inputs.ts";
import {
  appModuleName,
  bundledPackagesOf,
  entryAddresses,
  iconFactory,
  packageEntriesOf,
  packageClassesOf,
  packageFilesFor,
  packageKitModules,
  packageModuleNames,
  packageModulePrefix,
  pointPackageModules,
  kitModuleName,
  packageModulesFile,
  kitStylesheet,
  ownEntry,
  previewRefresh,
  previewRuntime,
  pageFunctions,
  pageReferences,
  pageRuntime,
} from "./kit.ts";
import type { BundledPackages } from "./kit.ts";
import { startOxc } from "./oxc.ts";
import type { Transformed } from "./oxc.ts";
import oxcWasm from "./oxc.wasm";
import { pagePathErrors, strayFileErrors } from "./path-checks.ts";
import { routeTree } from "./route-tree.ts";
import type { RouteTree } from "./route-tree.ts";
import {
  apiCallsOf,
  exportedFunctionsOf,
  indexReadsOf,
} from "./server-reads.ts";
import type { IndexRead } from "./server-reads.ts";
import { callbackParameters, usesSymbolicModules } from "./symbolic-modules.ts";
import { parsed } from "./syntax.ts";
import {
  appCodeTarget,
  pageTarget,
  serverTarget,
  typeCheckRequest,
} from "./type-check.ts";

// oxc's parser and transform, started once per isolate: oxc.wasm is
// compiled as the isolate loads, and an instance kept for every build.
startOxc(oxcWasm);

/**
 * What a frame loads to run an App's pages, by flat name: of the App's
 * modules, the route tree's and what it imports, directly or through
 * others; of the kit's, what those import, and the page runtime.
 */
interface PageClosure {
  modules: string[];
  kitModules: string[];
  /**
   * The files of the App's approved packages it loads, by address, with
   * their SHA-256 and size: never their code, which core stages from
   * its package files and a frame checks by that SHA-256.
   */
  packages: Record<string, LoadedPackageFile>;
  /** The approved graph `packages` are of: what a revocation of it stops. */
  packageGraph?: string;
}

/**
 * An App's modules by flat name, what its pages load of them and of the
 * kit's from their route tree's module and the CSS they use; or why it
 * failed. Errors fail a build; warnings don't.
 */
export type PageBuild =
  | {
      ok: true;
      /** Each importing the others by address (module-addresses.ts). */
      modules: Record<string, string>;
      /** Each module's address, by flat name: where a frame loads it. */
      addresses: Record<string, string>;
      /** The route tree's module, which the frame's runtime routes by. */
      entry: string;
      /** Each page's address, as the route tree names it (route-tree.ts `RouteTree.pages`). */
      pages: string[];
      /** What the frame loads, from `entry`. */
      closure: PageClosure;
      css: string;
      /** The App's functions each page file calls, by its path (server-reads.ts). */
      calls: Record<string, string[]>;
      diagnostics: Diagnostic[];
    }
  | {
      ok: false;
      diagnostics: Diagnostic[];
      /** What each page file that compiled as far as its parse calls. */
      calls?: Record<string, string[]>;
    };

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** An `imports` error in `file`, at `line` when known. */
const importDiagnostic = (
  file: string,
  message: string,
  line?: number
): Diagnostic =>
  errorDiagnostic(
    "imports",
    message,
    line === undefined ? { file } : { file, line }
  );

/** A compile error's message, in words for whoever fixes the file. */
const compileMessage = (message: string): string =>
  message.includes("Handle Import expressions")
    ? "import() can't be used inside a component or hook: import the module at the top of the file."
    : message;

/**
 * Why `transformed` (`file`) failed, each error where it is: a syntax
 * error, or what the React Compiler refuses, with how to fix it when it
 * says. A file that doesn't parse is added to `unparsed`.
 */
const transformErrors = (
  file: string,
  transformed: Transformed,
  unparsed: Set<string>
): Diagnostic[] => {
  if (!transformed.parsed) {
    unparsed.add(file);
  }
  return transformed.errors.map(({ message, help, line, column }) => ({
    ...errorDiagnostic("compile", compileMessage(message), {
      file,
      ...(line === undefined ? {} : { line }),
      ...(column === undefined ? {} : { column }),
    }),
    ...(help === undefined ? {} : { fix: help }),
  }));
};

/** What `transformed` names of modules, and its directives to the type check. */
const sitesOf = (
  transformed: Transformed
): { imports: ImportSite[]; directives: DirectiveSite[] } => ({
  imports: importSitesOf(transformed),
  directives: directivesIn(transformed.comments),
});

/**
 * What a preview build's module starts with (spec 19.2.1): the names the
 * Refresh instrumentation calls (`refreshNames`), bound to the preview
 * kit's registry, each component's family its file's path and its name.
 */
const refreshHeader = (path: string): string =>
  `import{register as __graspRefreshRegister,signature as ${refreshNames.signature}}from${JSON.stringify(kitModuleName(previewRefresh))};const ${refreshNames.register}=(type,id)=>__graspRefreshRegister(type,${JSON.stringify(`${path} `)}+id);`;

/** Where a directive is in `file`, as a diagnostic points at it. */
const directiveAt = (
  file: string,
  { line, column }: DirectiveSite
): Location => {
  if (line === undefined) {
    return { file };
  }
  return column === undefined ? { file, line } : { file, line, column };
};

/**
 * What of `typeFiles` a page's directive may name: never the server code
 * a build reads for the references' types alone (`isTypeOnlyFile`).
 */
const referable = (typeFiles: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...typeFiles].filter((path) => !isTypeOnlyFile(path)));

/**
 * What a page's or a declaration's triple-slash directives reach beyond
 * the App's files (directives.ts `referenceError`), each refused where it is.
 */
const referenceErrors = (
  path: string,
  directives: readonly DirectiveSite[],
  files: ReadonlySet<string>
): Diagnostic[] =>
  directives.flatMap((site) => {
    const message = referenceError(site.directive, path, files);
    return message === undefined
      ? []
      : [errorDiagnostic("imports", message, directiveAt(path, site))];
  });

/** The names among `set`, once each, in order. */
const namesIn = (set: ReadonlySet<string | undefined>): string[] =>
  [...set].filter((name) => name !== undefined).toSorted();

/**
 * The names the compile of `path` looks up in its build (increments.ts
 * `resolutionsOf`): each module its source names (`imports`, type-only
 * ones too), each one the code its transform made imports (`code`, which
 * also names the JSX runtime a `@jsxImportSource` comment picks), and the
 * file each `/// <reference path>` among `directives` names. Once each, in
 * order, so the same names are the same list.
 */
const lookedUp = (
  path: string,
  code: string,
  imports: readonly ImportSite[],
  directives: readonly DirectiveSite[]
): Lookup[] => {
  const [compiled] = parseImports(code);
  const specifiers = new Set([
    ...imports.map(({ specifier }) => specifier),
    ...compiled.map(({ specifier }) => specifier ?? undefined),
  ]);
  const references = new Set(
    directives.map(({ directive }) => referencedPath(directive, path))
  );
  return [
    ...namesIn(specifiers).map((name) => ["import", name] as const),
    ...namesIn(references).map((name) => ["reference", name] as const),
  ];
};

/**
 * An import of a package `file` makes that its module refused
 * (`PackageImportError`), where the source first imports a value of it.
 */
const packageImportDiagnostic = (
  file: string,
  { message, specifier }: PackageImportError,
  imports: readonly ImportSite[]
): Diagnostic => {
  const line = imports.find(
    (site) => site.specifier === specifier && site.typeOnly !== true
  )?.line;
  return importDiagnostic(file, message, line);
};

/**
 * Compiles one App file, with what it imports, or says why it can't be:
 * with `refresh`, for a preview, instrumented for React Fast Refresh. A
 * file the parser refuses is added to `unparsed`, and one whose compiled
 * code imports what its source doesn't (a refused JSX runtime) to
 * `untyped` (`mergeDiagnostics`).
 */
const compileFile = (
  path: string,
  source: string,
  {
    files,
    typeFiles,
    bundled,
  }: {
    files: ReadonlySet<string>;
    typeFiles: ReadonlySet<string>;
    bundled?: BundledPackages;
  },
  { unparsed, untyped }: { unparsed: Set<string>; untyped: Set<string> },
  refresh: boolean
):
  | {
      code: string;
      imported: ModuleImports;
      calls: string[];
      design: DesignSites;
      looked: Lookup[];
    }
  | { errors: Diagnostic[]; calls: string[] } => {
  const transformed = compileReact(path, source, { refresh });
  // What it calls and the classes and styles it writes, read from its syntax tree:
  // what it calls is read even when it doesn't compile, as far as it
  // parses.
  const tree = transformed.parsed ? parsed(path, source) : undefined;
  const calls = apiCallsOf(tree);
  if (transformed.code === null) {
    return { errors: transformErrors(path, transformed, unparsed), calls };
  }
  const { imports, directives } = sitesOf(transformed);
  const errors = referenceErrors(path, directives, referable(typeFiles));
  const declarations = new Set(
    [...typeFiles].filter((typeFile) => declarationFile.test(typeFile))
  );
  for (const site of imports) {
    // A type may also name the App's declarations (`typeFiles`); a value
    // never does, as they compile to nothing.
    const message = site.typeOnly
      ? pageTypeImportError(site, path, typeFiles, kit)
      : (declarationValueImportError(site, path, { files, declarations }) ??
        importError(site, path, files, kit, bundled));
    if (message !== undefined) {
      errors.push(importDiagnostic(path, message, site.line));
    }
  }
  if (errors.length > 0) {
    return { errors, calls };
  }
  const imported: ModuleImports = {
    app: new Set(),
    kit: new Set(),
    icons: new Set(),
  };
  const looked = lookedUp(path, transformed.code, imports, directives);
  try {
    const code = rewriteImports(
      transformed.code,
      path,
      files,
      kit,
      imported,
      bundled
    );
    const design = isDesignLinted(path)
      ? designSitesOf(tree)
      : { classes: [], styles: [] };
    if (!refresh) {
      return { code, imported, calls, design, looked };
    }
    imported.kit.add(kitModuleName(previewRefresh));
    return {
      code: `${refreshHeader(path)}${code}`,
      imported,
      calls,
      design,
      looked,
    };
  } catch (error) {
    if (error instanceof PackageImportError) {
      return { errors: [packageImportDiagnostic(path, error, imports)], calls };
    }
    // An import only the compiled code makes, refused: its JSX runtime.
    untyped.add(path);
    return {
      errors: [importDiagnostic(path, messageOf(error))],
      calls,
    };
  }
};

/**
 * Why an App's declaration file (`*.d.ts`) can't import what it does:
 * all it imports is types, held to what a page's types may name
 * (`pageTypeImportError`) among `typeFiles`.
 */
const declarationImportErrors = (
  path: string,
  source: string,
  typeFiles: ReadonlySet<string>,
  unparsed: Set<string>
): Diagnostic[] => {
  const transformed = stripTypes(path, source);
  if (transformed.code === null) {
    return transformErrors(path, transformed, unparsed);
  }
  const { imports, directives } = sitesOf(transformed);
  return [
    ...referenceErrors(path, directives, referable(typeFiles)),
    ...imports.flatMap((site) => {
      const { line } = site;
      const message = pageTypeImportError(site, path, typeFiles, kit);
      return message === undefined
        ? []
        : [importDiagnostic(path, message, line)];
    }),
  ];
};

/**
 * The transform of the page source `path`, as a build keeps it, or why
 * it can't be (`compileFile`), in a build that answers what it looks up
 * as `lookups` do.
 */
const transformSource = (
  path: string,
  source: string,
  lookups: Lookups,
  flags: { unparsed: Set<string>; untyped: Set<string> },
  preview: boolean
): { record: ModuleRecord } | { errors: Diagnostic[]; calls: string[] } => {
  const { known, typeFiles, bundled } = lookups;
  const result = compileFile(
    path,
    source,
    { files: known, typeFiles, ...(bundled === undefined ? {} : { bundled }) },
    flags,
    preview
  );
  if (!("code" in result)) {
    return result;
  }
  return {
    record: {
      path,
      code: result.code,
      app: [...result.imported.app],
      kit: [...result.imported.kit],
      icons: [...result.imported.icons],
      // The references', the release's functions' and the route tree's
      // classes are the host's.
      candidates:
        path === pageReferences.path ||
        path === pageFunctions.path ||
        path === routeTreePath
          ? []
          : extractCandidates(source),
      calls: result.calls,
      classes: result.design.classes,
      styles: result.design.styles,
      resolved: resolutionsOf(path, result.looked, lookups),
    },
  };
};

/** These modules and every module they import, through `importsOf`. */
const closureOf = (
  roots: Iterable<string>,
  importsOf: (name: string) => Iterable<string>
): string[] => {
  const needed = new Set<string>();
  const queue = [...roots];
  for (const name of queue) {
    if (!needed.has(name)) {
      needed.add(name);
      queue.push(...importsOf(name));
    }
  }
  return [...needed].toSorted();
};

/**
 * The kit's modules these import, and every kit module those import. The
 * runtime renders the pages: a page needs it for any of them.
 */
const kitModulesFor = (imported: Iterable<string>, preview = false): string[] =>
  preview
    ? closureOf(
        // The preview runtime loads the page runtime by name, once
        // React Fast Refresh is in (runtime/src/app/page/preview-runtime.ts).
        [
          ...imported,
          kitModuleName(previewRuntime),
          kitModuleName(pageRuntime),
        ],
        (name) => ownEntry(kit.previewModuleImports, name) ?? []
      )
    : closureOf(
        [...imported, kitModuleName(pageRuntime)],
        (name) => ownEntry(kit.moduleImports, name) ?? []
      );

/**
 * What a frame loads from the module `entry`, the route tree, given what
 * each of the App's modules imports: what nothing a page reaches uses,
 * of the App's or the kit's, stays out.
 */
const pageClosure = (
  entry: string,
  imports: ReadonlyMap<string, ModuleImports>,
  bundled: BundledPackages | undefined,
  preview = false
): PageClosure => {
  const reached = closureOf([entry], (name) => imports.get(name)?.app ?? []);
  // An approved package's entry is no module of the build: its files are
  // the package builder's, loaded by address.
  const packages = packageFilesFor(
    bundled,
    reached.filter((name) => name.startsWith(packageModulePrefix))
  );
  return {
    modules: reached.filter((name) => !name.startsWith(packageModulePrefix)),
    kitModules: kitModulesFor(
      [
        ...reached.flatMap((name) => [...(imports.get(name)?.kit ?? [])]),
        ...packageKitModules(bundled, Object.keys(packages)),
      ],
      preview
    ),
    packages,
    ...(bundled === undefined || Object.keys(packages).length === 0
      ? {}
      : { packageGraph: bundled.graphHash }),
  };
};

/**
 * Adds to `errors` what the classes and inline styles `records` write
 * break, by the design system's checks (classes.ts), every file looked
 * through in one build, the classes the stylesheets of `bundled` its
 * modules import declare among those a page has: each on its own, never
 * spread into one call, as an App can hold more findings than a call
 * takes arguments.
 */
const addClassErrors = async (
  records: readonly ModuleRecord[],
  bundled: BundledPackages | undefined,
  errors: Diagnostic[]
): Promise<void> => {
  const check = {
    looked: new Set<string>(),
    packageClasses: packageClassesOf(
      bundled,
      records.flatMap(({ app }) =>
        app.filter((name) => name.startsWith(packageModulePrefix))
      )
    ),
  };
  for (const record of records) {
    // oxlint-disable-next-line no-await-in-loop -- the design system loads once, then each is quick
    for (const found of await classProblems(record.path, record, check)) {
      errors.push(found);
    }
  }
};

/**
 * The CSS of the isolate's latest builds (`buildCss`), by a digest of the
 * classes each was made for (css-cache.ts). Of one set of classes it is
 * the same whichever App's build asks, as the kit's stylesheet is the
 * release's. Tailwind's compiler itself is never kept for a later build:
 * its `build` adds the classes it is given to all it was given before and
 * answers the CSS of them all, and its design system keeps the theme's
 * variables any of them used (tailwindcss 4, `compileAst`), so one
 * build's CSS would hold an earlier one's classes.
 */
const cssCache = new CssCache();

/**
 * The CSS for the kit's theme and every class used by the App and by the
 * kit modules it loads (`kitModules`): Tailwind's, from a compiler of its
 * own, or cached from an earlier build of the same classes (`cssCache`).
 */
const buildCss = async (
  candidates: string[],
  kitModules: string[]
): Promise<string> => {
  const classes = [
    ...kitModules.flatMap((name) => ownEntry(kit.moduleCandidates, name) ?? []),
    ...candidates,
  ];
  const key = await sha256Hex(JSON.stringify(classes));
  const cached = cssCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const tailwind = await compile(kit.stylesheets[kitStylesheet] ?? "", {
    // The kit's stylesheet only imports stylesheets that ship with the kit.
    // oxlint-disable-next-line require-await -- Tailwind expects a promise
    loadStylesheet: async (id: string) => {
      const content = ownEntry(kit.stylesheets, id);
      if (content === undefined) {
        throw new Error(`The stylesheet "${id}" is not in the kit`);
      }
      return { path: id, base: "/", content };
    },
  });
  const css = tailwind.build(classes);
  cssCache.set(key, css);
  return css;
};

/**
 * What a page's type check resolves an App file's imports to by name:
 * the kit's modules, its icons, the JSX runtime the compile names, and
 * the server module's types the data model names (`pageDataModel`). Nothing
 * else of the kit, however a file names it (type-check.ts); a page's own
 * import of the server module is refused at its compile (imports.ts).
 */
const pagesAllowed: ReadonlySet<string> = new Set([
  ...kit.imports,
  "lucide-react",
  "react/jsx-runtime",
  // The server code the references' types read imports these: types
  // alone in a page, whose own imports of them its compile refuses.
  ...serverSdkImports,
]);

const pagesTarget = pageTarget(pagesAllowed);

/** `record`'s own entry for `key`, never one it inherits. */
const ownRecord = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * A record as core handed it: its JSON text, parsed here as it is used,
 * so the records of an App never sit parsed all at once; anything that
 * doesn't parse is no record.
 */
const recordOf = (handed: unknown): unknown => {
  if (typeof handed !== "string") {
    return handed;
  }
  try {
    const record: unknown = JSON.parse(handed);
    return record;
  } catch {
    return undefined;
  }
};

/**
 * The record of `path`'s transform `reuse` hands under `key`, if this
 * build may reuse it: one of a page in a build that compiles it as
 * written (`kept`), one handed over under another key, shaped otherwise,
 * or made in a build that answered a name it looked up otherwise (its
 * imports resolve otherwise now), is not.
 */
const reusable = (
  reuse: Handed,
  key: string,
  path: string,
  lookups: Lookups,
  /** Whether this build reuses and keeps `path`'s transform at all. */
  kept: (path: string) => boolean
): ModuleRecord | undefined => {
  const record = kept(path)
    ? moduleRecordOf(recordOf(ownRecord(reuse.modules, key)), path)
    : undefined;
  return record !== undefined && resolvedAlike(record, lookups)
    ? record
    : undefined;
};

/**
 * Hands `record`, made now under `key`, back for core to keep, when this
 * build keeps its file's transform at all (`kept`).
 */
const keepFresh = (
  fresh: FreshRecords,
  key: string,
  record: ModuleRecord,
  kept: (path: string) => boolean
): void => {
  if (kept(record.path)) {
    fresh.modules[key] = { path: record.path, text: recordText(record) };
  }
};

/**
 * Adds the build's icons module (`pageIcons`) to its `modules` and
 * `imports`, holding every icon the modules its route tree (`entry`)
 * reaches import, when they import any: one module for every page, made
 * afresh by every build, as the route tree is. A file no page reaches
 * draws nothing, so its icons stay out.
 */
const addIconsModule = (
  entry: string,
  modules: Record<string, string>,
  imports: Map<string, ModuleImports>
): void => {
  const icons = closureOf(
    [entry],
    (name) => imports.get(name)?.app ?? []
  ).flatMap((name) => [...(imports.get(name)?.icons ?? [])]);
  if (icons.length > 0) {
    modules[pageIconsModule] = iconsModuleCode(icons, kit);
    imports.set(pageIconsModule, {
      app: new Set(),
      kit: new Set([kitModuleName(iconFactory)]),
      icons: new Set(),
    });
  }
};

/**
 * Each approved package entry as a module of no declared types, for a
 * type check: what it exports is the package's, unchecked.
 */
const packageDeclarations = (
  entries: readonly string[]
): Record<string, string> =>
  entries.length === 0
    ? {}
    : {
        ".grasp/packages.d.ts": entries
          .map((entry) => `declare module ${JSON.stringify(entry)};`)
          .join("\n"),
      };

/**
 * `tree`, its module also handing the page runtime the release's
 * functions (`pageFunctions`) when the build has them: the route tree is
 * what the runtime imports first, and the functions become its client's
 * (page-runtime.ts `runPage`).
 */
const withFunctions = (
  tree: RouteTree,
  app: Readonly<Record<string, string>>
): RouteTree =>
  tree.source === undefined || !Object.hasOwn(app, pageFunctions.path)
    ? tree
    : {
        ...tree,
        source: `${tree.source}\nexport { functions } from "../${pageFunctions.path}";\n`,
      };

/**
 * The type check of the App's pages against the kit's types, which core
 * runs in the checker's isolate (checked-build.ts): `buildPages`' last
 * gate, beside its compile and import checks. In parts (check-parts.ts),
 * the same for every target, so a write's check and publishing's agree.
 */
const pagesCheck = (
  app: Record<string, string>,
  {
    found,
    unparsed,
    untyped,
  }: {
    found: Diagnostic[];
    unparsed: ReadonlySet<string>;
    untyped: ReadonlySet<string>;
  }
): TypeCheckPlan => ({
  requests: checkParts(
    // The release's functions as what their module exports: the route
    // tree hands them on, and their descriptors are data no type reads.
    Object.hasOwn(app, pageFunctions.path)
      ? { ...app, [pageFunctions.path]: pageFunctionsDeclaration }
      : app,
    {
      paths: pagesTarget.options.paths,
      unreported: Object.keys(app).filter((path) => isTypeOnlyFile(path)),
      allowed: pagesAllowed,
    },
    partCharacters
  ).map(({ files, unreported, part }) =>
    typeCheckRequest(files, pagesTarget, unreported, part)
  ),
  found,
  unparsed: [...unparsed],
  untyped: [...untyped],
  lenient: usesSymbolicModules(app) ? callbackParameters(app) : [],
  carries: true,
});

/**
 * Builds an App's pages: its file routes under `src/routes/`, the rest
 * of `src/` they use, and the declarations (`*.d.ts`) at the App's root
 * and under `src/`, which are types alone and never modules. Their route
 * tree is TanStack's generator's (route-tree.ts), made afresh by every
 * build: one file, and what the frame's runtime routes by.
 *
 * With `preview`, for a chat's draft (spec 19.2.1): each module is
 * instrumented for React Fast Refresh, and what a page loads of the kit
 * is the preview kit's. Every gate is the same.
 *
 * With `frame`, what a frame alone runs (`preview-frame`): no class checks
 * and no type check. A checkpoint or a version opened read-only is shown
 * as it was written, whatever today's checks say of it, and what stands in
 * for a refused draft is the App's version, which passed its checks once;
 * neither is a verdict, so neither waits for one. Neither is a boundary:
 * what a file may import is held at its compile, which runs either way,
 * and the frame's sandbox and policy hold whatever the code does.
 *
 * With `reuse`, what earlier builds kept (increments.ts): a module's
 * transform, as core keeps it (its JSON text, parsed only as it is used),
 * only where its key says it stands for what this build would make. What
 * it makes now it hands back (`fresh`) for core to keep, with how much it
 * reused (`metrics`).
 *
 * Its type check is core's to run, in the checker's isolate: the build
 * says what it checks (`Unchecked`), and core puts the two together
 * (checked-build.ts `withTypeCheck`).
 */
const buildPagesIncrementally = async (
  files: Record<string, string>,
  {
    preview = false,
    frame = false,
    reuse = noIncrements(),
  }: { preview?: boolean; frame?: boolean; reuse?: Handed } = {}
): Promise<IncrementalBuild<Unchecked<PageBuild>>> => {
  const fresh: FreshRecords = { modules: {} };
  const metrics: BuildMetrics = { compiled: 0, reused: 0 };
  const done = (
    built: PageBuild,
    typeCheck?: TypeCheckPlan
  ): IncrementalBuild<Unchecked<PageBuild>> => ({
    built: typeCheck === undefined ? { built } : { built, typeCheck },
    fresh,
    metrics,
  });
  // The App's approved packages, bundled by core: modules of the build,
  // never App files, so held to no App limit.
  const { [packageModulesFile]: bundled, ...given } = files;
  const approved = bundledPackagesOf(bundled);
  const app = buildFiles(given);
  const tooMuch = appCodeLimitErrors(app);
  if (tooMuch.length > 0) {
    return done({ ok: false, diagnostics: tooMuch });
  }
  const refused = pagePathErrors(app);
  if (refused.length > 0) {
    return done({ ok: false, diagnostics: refused });
  }
  // The pages as the generator left them (`RouteTree.routes`): what the
  // tree routes is what compiles. Each is kept under the key of the file
  // as written (`moduleKeys`): once the generator builds the tree, what it
  // makes of a page (its route id, `createLazyFileRoute` for a lazy one,
  // the router's import it adds) is a function of the page's path and
  // source alone, so the file pins down what compiles, as core works the
  // keys out (`pageIncrementKeys`). When it refuses the tree, over any
  // page, it rewrites none (`routes` is empty), and each page compiles as
  // written: so in such a build no page is reused or kept (`asWritten`),
  // and what a page compiles to never depends on another file.
  const tree = withFunctions(await routeTree(app), app);
  const routed = { ...app, ...tree.routes };
  const asWritten = (path: string): boolean =>
    tree.source === undefined && path.startsWith(pagesFolder);
  const kept = (path: string): boolean => !asWritten(path);
  // Only pages, components and the references they import are
  // compiled, whatever else is passed: what isn't is refused above, and
  // kept out should that ever miss it. Declarations are only types.
  const {
    sources,
    known: paths,
    typeFiles: typed,
  } = pageSources(app, packageModuleNames(approved));
  const known = new Set(paths);
  // What a type may name: the build's files and its declarations.
  const typeFiles = new Set(typed);
  const modules: Record<string, string> = {};
  const imports = new Map<string, ModuleImports>();
  const calls: Record<string, string[]> = {};
  const records: ModuleRecord[] = [];
  const errors: Diagnostic[] = [];
  // The files the parser refused, whose checks past the break are guesses.
  const unparsed = new Set<string>();
  // The files whose JSX runtime was refused, whose types are its guesses.
  const untyped = new Set<string>();
  const entries = entryDigests(approved);
  const lookups = lookupsOf(known, typeFiles, approved, entries);
  const keyed = await moduleKeys(sources, preview);
  const take = (record: ModuleRecord): void => {
    const name = appModuleName(record.path);
    modules[name] = record.code;
    imports.set(name, {
      app: new Set(record.app),
      kit: new Set(record.kit),
      icons: new Set(record.icons),
    });
    if (record.calls.length > 0) {
      calls[record.path] = record.calls;
    }
    records.push(record);
  };
  for (const [path, source, key] of keyed) {
    // A transform is reused only under the key this build works out for
    // it (`reusable`), and a page's only from the generator's rewrite.
    const reused = reusable(reuse, key, path, lookups, kept);
    if (reused !== undefined) {
      take(reused);
      metrics.reused += 1;
      continue;
    }
    const result = transformSource(
      path,
      routed[path] ?? source,
      lookups,
      { unparsed, untyped },
      preview
    );
    if ("record" in result) {
      take(result.record);
      keepFresh(fresh, key, result.record, kept);
      metrics.compiled += 1;
    } else {
      errors.push(...result.errors);
      // What it calls is read all the same: the parse got that far.
      if (result.calls.length > 0) {
        calls[path] = result.calls;
      }
    }
  }
  // The route tree, compiled afresh: it changes with the pages' paths,
  // never on its own, and takes a moment to compile. What is wrong with
  // it fails the build beside what the files' own checks find.
  errors.push(...tree.diagnostics);
  if (tree.source !== undefined) {
    const compiledTree = transformSource(
      routeTreePath,
      tree.source,
      lookupsOf(
        new Set([...known, routeTreePath]),
        typeFiles,
        approved,
        entries
      ),
      { unparsed, untyped },
      preview
    );
    if ("record" in compiledTree) {
      take(compiledTree.record);
    } else {
      errors.push(...compiledTree.errors);
    }
  }
  // The design system's checks of every class the pages write, beside
  // the type check, which a frame alone skips too (`frame`).
  if (!frame) {
    await addClassErrors(records, approved, errors);
  }
  // The App's declarations aren't modules, but they name modules for
  // their types: held to what a page must never reach, as a page's
  // own types are.
  for (const [path, source] of Object.entries(routed)) {
    if (declarationFile.test(path)) {
      errors.push(
        ...declarationImportErrors(path, source, typeFiles, unparsed)
      );
    }
  }
  // The type check runs whatever the compile found, so one build names
  // everything there is to fix; only what says a compile error again is
  // left out (`mergeDiagnostics`). A frame alone has none (`frame`): its compile
  // errors still fail it.
  const typeCheck = frame
    ? undefined
    : pagesCheck(
        {
          ...(tree.source === undefined
            ? routed
            : { ...routed, [routeTreePath]: tree.source }),
          ...packageDeclarations(packageEntriesOf(bundled)),
        },
        { found: errors, unparsed, untyped }
      );
  if (errors.some((diagnostic) => isError(diagnostic))) {
    return done({ ok: false, diagnostics: errors, calls }, typeCheck);
  }
  const entry = appModuleName(routeTreePath);
  addIconsModule(entry, modules, imports);
  const kitModules = kitModulesFor(
    [...imports.values()].flatMap(({ kit: imported }) => [...imported])
  );
  // Each record's own, never spread into one call: a file within the
  // App's limits can hold more candidates than a call takes arguments.
  const css = await buildCss(
    records.flatMap((record) => record.candidates),
    kitModules
  );
  return done(
    {
      ok: true,
      ...(await addressModules(modules, entryAddresses(approved))),
      entry,
      pages: tree.pages,
      closure: pageClosure(entry, imports, approved, preview),
      css,
      calls,
      diagnostics: errors,
    },
    typeCheck
  );
};

/** Builds an App's pages with nothing reused (`buildPagesIncrementally`). */
const buildPages = async (
  files: Record<string, string>,
  {
    preview = false,
    frame = false,
  }: { preview?: boolean; frame?: boolean } = {}
): Promise<Unchecked<PageBuild>> => {
  const { built } = await buildPagesIncrementally(files, { preview, frame });
  return built;
};

/**
 * The module the host generated from a JSON workflow, built: as one module
 * by flat name; or why it failed.
 */
export type GeneratedWorkflowBuild =
  | { ok: true; modules: Record<string, string> }
  | { ok: false; diagnostics: Diagnostic[] };

/**
 * Compiles the module the host generated from a JSON workflow
 * (`generatedWorkflowEntry`): its types stripped and its imports pointed
 * at their flat names; or why it can't be. Every import in it, a type's
 * and an ambient module's too, names one of `generatedWorkflowSdkImports`.
 */
const compileGeneratedWorkflow = (source: string): GeneratedWorkflowBuild => {
  const path = generatedWorkflowEntry;
  const transformed = stripTypes(path, source);
  if (transformed.code === null) {
    return {
      ok: false,
      diagnostics: transformErrors(path, transformed, new Set()),
    };
  }
  const refused = sitesOf(transformed).imports.flatMap(({ specifier, line }) =>
    generatedWorkflowSdkImports.some((allowed) => allowed === specifier)
      ? []
      : [
          importDiagnostic(
            path,
            `${specifier === undefined ? "This" : `"${specifier}"`} can't be imported here: a generated workflow imports only ${generatedWorkflowSdkImports.join(", ")}.`,
            line
          ),
        ]
  );
  return refused.length > 0
    ? { ok: false, diagnostics: refused }
    : {
        ok: true,
        modules: {
          [appModuleName(path)]: rewriteGeneratedWorkflowImports(
            transformed.code
          ),
        },
      };
};

/**
 * How the generated workflow module is type-checked: as it runs, in a
 * Worker isolate with no DOM, resolving by name only what it imports.
 */
const generatedWorkflowTarget = serverTarget(
  {},
  new Set(generatedWorkflowSdkImports)
);

/**
 * Builds the module the host generated from a JSON workflow
 * (`generatedWorkflowEntry`): compiled (`compileGeneratedWorkflow`), and
 * type-checked against the SDK's own declarations as it runs
 * (`generatedWorkflowTarget`). It is the host's own output, so a type
 * error is the generator's, and nothing is sealed that doesn't check.
 */
const buildGeneratedWorkflow = (
  files: Record<string, string>
): Unchecked<GeneratedWorkflowBuild> => {
  const wrong = generatedWorkflowErrors(files);
  if (wrong.length > 0) {
    return { built: { ok: false, diagnostics: wrong } };
  }
  const built = compileGeneratedWorkflow(files[generatedWorkflowEntry] ?? "");
  return built.ok
    ? {
        built,
        typeCheck: {
          requests: [typeCheckRequest(files, generatedWorkflowTarget)],
        },
      }
    : { built };
};

/**
 * An App's server code of spec 8's layout (app-code.ts) as modules by
 * flat name, the host's generated modules among them; or why it failed.
 */
export type AppCodeBuild =
  | {
      ok: true;
      /** Each importing an approved package's entry by its file's name (`packageFileOf`). */
      modules: Record<string, string>;
      /**
       * The files of the App's approved packages its modules load, by
       * address, with their SHA-256 and size: never their code, which
       * core reads from its package files as an isolate starts.
       */
      packages: Record<string, LoadedPackageFile>;
      /** The approved graph `packages` are of: what a revocation of it stops. */
      packageGraph?: string;
      /**
       * Each of its own modules' source map, as a `data:` URL, by flat
       * name: kept beside the modules, never in them, so the isolates that
       * load the modules don't hold them. Read only to place an error in
       * the App's files (core's apps/versions/inspection.ts).
       */
      maps: Record<string, string>;
      /** The indexes its functions read (server-reads.ts). */
      indexReads?: IndexRead[];
      /**
       * The public queries and mutations its server files export, by
       * path, sorted (server-reads.ts, `exportedFunctionsOf`).
       */
      functions?: string[];
    }
  | {
      ok: false;
      diagnostics: Diagnostic[];
      /**
       * As above, for code whose server files all parse but that doesn't
       * build, say for a package not approved yet: which functions it
       * exports is read from their syntax alone.
       */
      functions?: string[];
    };

/** `typeImportError` and `typeFileError` for App code, as `appCodeImport` answers. */
const typeImportErrorAsResult = (
  path: string,
  specifier: string | undefined,
  typeFiles: ReadonlySet<string>
): { module: undefined } | { error: string } => {
  const error =
    typeImportError(path, specifier, false) ??
    typeFileError(path, specifier, typeFiles);
  return error === undefined ? { module: undefined } : { error };
};

/**
 * Compiles one file of an App's server code, or says why it can't be. A
 * file the parser refuses is added to `unparsed` (`mergeDiagnostics`).
 */
const compileAppCodeFile = (
  path: string,
  source: string,
  files: ReadonlySet<string>,
  unparsed: Set<string>,
  /** What its types may name by path: every file the build was given. */
  typeFiles: ReadonlySet<string> = files,
  options: {
    /** Where the indexes its functions read are listed; omitted when not collected (tests). */
    readonly reads?: IndexRead[];
    /** Where the queries and mutations it exports are listed; omitted when not collected (tests). */
    readonly functions?: string[];
    /** The App's approved packages, for why one of them didn't build for its server. */
    readonly bundled?: BundledPackages | undefined;
    /** Whether to build a source map (false when `buildAppCode` checks tests for `.ok` only). */
    readonly sourceMap?: boolean;
  } = {}
): { code: string; map?: string } | { errors: Diagnostic[] } => {
  const { reads, functions, bundled, sourceMap = true } = options;
  // With its source map for built modules, so a stack trace of the module
  // is read back to the line of the file to fix (core's
  // apps/versions/inspection.ts).
  const transformed = stripTypes(path, source, { sourceMap });
  if (transformed.code === null) {
    return { errors: transformErrors(path, transformed, unparsed) };
  }
  const collectFunctions = functions !== undefined && isServerModule(path);
  if (reads !== undefined || collectFunctions) {
    const tree = parsed(path, source);
    if (reads !== undefined) {
      reads.push(...indexReadsOf(path, tree));
    }
    if (collectFunctions) {
      functions.push(...exportedFunctionsOf(path, tree));
    }
  }
  const { code: compiled, map } = transformed;
  const { imports, directives } = sitesOf(transformed);
  // What would steer the type check (`buildAppCode`) rather than be
  // checked by it: a triple-slash directive reaches the whole program (a
  // migration's `/// <reference lib="dom" />` would give every function
  // the DOM), and a suppression switches the check off. Server code holds
  // neither, migrations and tests included.
  const steering = directives.map((site) =>
    errorDiagnostic(
      "imports",
      `${site.directive} is never in an App's server code: its type check is the platform's, as it is, for the whole App.`,
      directiveAt(path, site)
    )
  );
  const errors = imports.flatMap(({ specifier, line, typeOnly, ambient }) => {
    // An ambient module would declare, or shadow, a module by name in the
    // type check (`buildAppCode`): server code declares none. A type is
    // erased: held only to what no App code may name.
    if (ambient) {
      return [
        importDiagnostic(
          path,
          specifier === undefined
            ? "declare global is never in an App's server code: it would declare globals its isolate doesn't have, for every file."
            : `declare module "${specifier}" is never in an App's server code: it would declare, or shadow, a module the SDK doesn't give it.`,
          line
        ),
      ];
    }
    const resolved = typeOnly
      ? typeImportErrorAsResult(path, specifier, typeFiles)
      : appCodeImport(path, specifier, files, bundled);
    return "error" in resolved
      ? [importDiagnostic(path, resolved.error, line)]
      : [];
  });
  if (steering.length > 0 || errors.length > 0) {
    return { errors: [...steering, ...errors] };
  }
  try {
    // Pointing imports elsewhere changes no line, so the map holds.
    return { code: rewriteAppCodeImports(compiled, path, files, bundled), map };
  } catch (error) {
    return {
      errors: [
        error instanceof PackageImportError
          ? packageImportDiagnostic(path, error, imports)
          : importDiagnostic(path, messageOf(error)),
      ],
    };
  }
};

/**
 * Compiled server `modules`, each import of an approved package's entry
 * (`packageModuleName`) pointed at its file's name in the isolate
 * (`packageFileOf`), with the files of `bundled` they load
 * (`packageFilesFor`).
 */
const withPackageFiles = (
  modules: Record<string, string>,
  bundled: BundledPackages | undefined
): {
  modules: Record<string, string>;
  packages: Record<string, LoadedPackageFile>;
  packageGraph?: string;
} => {
  const names = Object.fromEntries(
    Object.entries(entryAddresses(bundled)).map(([name, address]) => [
      name,
      packageFileOf(address),
    ])
  );
  const imported = new Set<string>();
  const pointed = Object.fromEntries(
    Object.entries(modules).map(([name, code]) => [
      name,
      pointPackageModules(code, names, imported),
    ])
  );
  const packages = packageFilesFor(bundled, imported);
  return {
    modules: pointed,
    packages,
    ...(bundled === undefined || Object.keys(packages).length === 0
      ? {}
      : { packageGraph: bundled.graphHash }),
  };
};

/**
 * What App code (`code`) may import as a module: its own files, the entry
 * the host runs the App from (`serverEntryPath`), and the App's approved
 * packages (`approved`), built by the package builder for its isolate,
 * which has no network: each entry imported by its flat name
 * (`packageModuleName`), pointed at its file once compiled.
 */
const modulesKnown = (
  code: Readonly<Record<string, string>>,
  approved: BundledPackages | undefined
): ReadonlySet<string> =>
  new Set([
    ...Object.keys(code),
    serverEntryPath,
    ...packageModuleNames(approved),
  ]);

/**
 * `inspectAppCode` (below) of the App's server code (`appCode`, its
 * `appCodeFiles`) and approved packages, adding each file the parser
 * refuses to `unparsed`.
 */
const compileAppCodeNoting = (
  appCode: Readonly<Record<string, string>>,
  approved: BundledPackages | undefined,
  unparsed: Set<string>
): AppCodeBuild => {
  const tooMuch = appCodeLimitErrors(appCode);
  if (tooMuch.length > 0) {
    return { ok: false, diagnostics: tooMuch };
  }
  // Nothing under server/ is passed over: what isn't server code is
  // refused, by name.
  const strays = strayFileErrors(appCode, serverCodeFolders, "server");
  if (strays.length > 0) {
    return { ok: false, diagnostics: strays };
  }
  if (!isAppLayout(appCode)) {
    return {
      ok: false,
      diagnostics: [
        errorDiagnostic(
          "server",
          "The App has no grasp.config.ts and server/schema.ts, which Grasp generates from its definition."
        ),
      ],
    };
  }
  // With the entry the host runs the App from, made from its file list:
  // its config and schema with every server module's functions and every
  // migration, built as the host's own code, never type-checked as the
  // App's.
  const code = {
    ...appCode,
    [serverEntryPath]: serverEntrySource(Object.keys(appCode)),
  };
  const known = modulesKnown(code, approved);
  const modules: Record<string, string> = {};
  const maps: Record<string, string> = {};
  const errors: Diagnostic[] = [];
  // Only server code becomes a module, whatever else is passed: what isn't
  // is refused above, and never compiled, should that check ever miss it.
  const compiled = Object.entries(code).filter(
    ([path]) => appCodeKind(path) !== undefined
  );
  const named = new Map<string, string>();
  const indexReads: IndexRead[] = [];
  const functions: string[] = [];
  for (const [path, source] of compiled) {
    const name = appModuleName(path);
    const taken = named.get(name);
    if (taken !== undefined) {
      errors.push(
        errorDiagnostic(
          "server",
          `${path} would load as the same module as ${taken}: rename one of them.`,
          { file: path }
        )
      );
      continue;
    }
    named.set(name, path);
    const result = compileAppCodeFile(path, source, known, unparsed, known, {
      reads: indexReads,
      functions,
      bundled: approved,
    });
    if ("code" in result) {
      modules[name] = result.code;
      if (result.map !== undefined) {
        maps[name] = result.map;
      }
    } else {
      errors.push(...result.errors);
    }
  }
  if (errors.length === 0) {
    return {
      ok: true,
      ...withPackageFiles(modules, approved),
      maps,
      indexReads,
      functions: functions.toSorted(),
    };
  }
  // A server file that doesn't parse, or isn't compiled as its name is
  // another's, hides what it exports: then none.
  const allRead = compiled.every(
    ([path]) => !unparsed.has(path) && named.get(appModuleName(path)) === path
  );
  return allRead
    ? { ok: false, diagnostics: errors, functions: functions.toSorted() }
    : { ok: false, diagnostics: errors };
};

/**
 * Builds an App's server code of spec 8's layout: its schema, values,
 * registration and functions, with the modules the host generated for
 * it (`.grasp/`), each held to what its kind may import. Types are
 * stripped, not checked.
 */
const inspectAppCode = (files: Record<string, string>): AppCodeBuild =>
  compileAppCodeNoting(
    appCodeFiles(files),
    bundledPackagesOf(files[packageModulesFile]),
    new Set()
  );

/**
 * An App's tests (`tests/**`) compiled, each held to what a test may
 * import and name (app-code.ts), or why they don't build: what
 * `buildAppTests` builds, and the tests `buildAppCode` checks with the
 * server code. Its approved packages are `approved`.
 */
const compiledAppTests = (
  files: Record<string, string>,
  approved: BundledPackages | undefined,
  sourceMap = true
):
  | { ok: true; compiled: [path: string, { code: string; map?: string }][] }
  | { ok: false; diagnostics: Diagnostic[] } => {
  const code = appTestFiles(files);
  const tooMuch = limitErrors(code);
  if (tooMuch.length > 0) {
    return { ok: false, diagnostics: tooMuch };
  }
  // Nothing under tests/ is passed over: what isn't a suite or a helper is
  // refused, by name.
  const strays = strayTestFiles(code);
  if (strays.length > 0) {
    return {
      ok: false,
      diagnostics: strays.map((file) =>
        errorDiagnostic("tests", strayTestFileMessage(file), { file })
      ),
    };
  }
  // The same suites core runs (`isAppTestSuite`).
  const suites = Object.keys(code).filter(isAppTestSuite).length;
  if (suites > maxAppTestSuites) {
    return {
      ok: false,
      diagnostics: [
        errorDiagnostic(
          "tests",
          `An App has at most ${maxAppTestSuites} test suites (tests/**.test.ts); this one has ${suites}. Put more tests in each suite.`
        ),
      ],
    };
  }
  const known = modulesKnown(code, approved);
  const typeFiles = new Set(Object.keys(files));
  const compiled: [string, { code: string; map?: string }][] = [];
  const errors: Diagnostic[] = [];
  for (const [path, source] of Object.entries(code)) {
    if (appCodeKind(path) === "test") {
      const result = compileAppCodeFile(
        path,
        source,
        known,
        new Set(),
        typeFiles,
        { bundled: approved, sourceMap }
      );
      if ("code" in result) {
        compiled.push([path, result]);
      } else {
        errors.push(...result.errors);
      }
    }
  }
  return errors.length > 0
    ? { ok: false, diagnostics: errors }
    : { ok: true, compiled };
};

/**
 * Builds an App's tests (`compiledAppTests`): only the test files become
 * modules. The schema and values they import, and the
 * `@server/_generated/api` references, are the release's own modules,
 * which core loads with them. Types are stripped, not checked.
 */
const buildAppTests = (files: Record<string, string>): AppCodeBuild => {
  const approved = bundledPackagesOf(files[packageModulesFile]);
  const tests = compiledAppTests(files, approved);
  if (!tests.ok) {
    return tests;
  }
  const modules: Record<string, string> = {};
  const maps: Record<string, string> = {};
  for (const [path, { code, map }] of tests.compiled) {
    modules[appModuleName(path)] = code;
    if (map !== undefined) {
      maps[appModuleName(path)] = map;
    }
  }
  return { ok: true, ...withPackageFiles(modules, approved), maps };
};

/**
 * An App's server code of spec 8's layout built (`inspectAppCode`) and
 * type-checked against the SDK's server side, with the host's generated
 * modules (`.grasp/`) among its files: what it would build to, or why it
 * fails, its type errors included. No DOM: its isolate has none. A seal
 * holds its release to this before anything is sealed (core's
 * apps/versions/sealing.ts); a build alone, as the seal's first, symbolic
 * inspection makes it, doesn't, since its generated modules are stand-ins
 * without types.
 */
const buildAppCode = (
  files: Record<string, string>
): Unchecked<AppCodeBuild> => {
  const appCode = appCodeFiles(files);
  const tooMuch = appCodeLimitErrors(appCode);
  if (tooMuch.length > 0) {
    return { built: { ok: false, diagnostics: tooMuch } };
  }
  const approved = bundledPackagesOf(files[packageModulesFile]);
  // The type check runs whatever the build found, so one check names
  // everything there is to fix (`mergeDiagnostics`).
  const unparsed = new Set<string>();
  const built = compileAppCodeNoting(appCode, approved, unparsed);
  // Its tests, checked in the same program: their `@server/_generated/api` is the
  // references generated for this very release, which exist only here.
  // Only tests that build (`compiledAppTests`: what a test may import and
  // name, no directive, suppression or ambient module) join it, so none
  // can steer the server code's check; tests that don't build are
  // refused where they run, as a version is made current
  // (apps/versions/tests.ts).
  const candidates = Object.fromEntries(
    Object.entries(files).filter(([path]) => appCodeKind(path) === "test")
  );
  const tests =
    Object.keys(candidates).length > 0 &&
    compiledAppTests(files, approved, false).ok
      ? candidates
      : {};
  // Its migrations included: a migration's row is typed as the previous
  // shape it declares (`input`), or as the stored JSON it is handed when
  // it declares none, so a correct one checks and a wrong output fails here,
  // before the host refuses it at run time anyway.
  const checked = { ...appCode, ...tests };
  return {
    built,
    typeCheck: {
      requests: [
        typeCheckRequest(
          {
            ...checked,
            ...packageDeclarations([...(approved?.entries.keys() ?? [])]),
          },
          appCodeTarget
        ),
      ],
      found: built.ok ? [] : built.diagnostics,
      unparsed: [...unparsed],
      // A draft whose server code doesn't register is checked against the
      // stand-ins (core's apps/drafts/check-builds.ts).
      lenient: usesSymbolicModules(checked) ? callbackParameters(checked) : [],
    },
  };
};

/**
 * What the compiler builds: an App's pages, its server code of spec
 * 8's layout (`app`), its tests and a JSON workflow's generated module.
 */
export type CompileTarget =
  | "pages"
  | "preview-pages"
  | "preview-frame"
  | "app"
  | "app-tests"
  | "generated-workflow";

/** What a build of each target answers, once its type check is in (`Unchecked`). */
interface TargetBuilds {
  pages: PageBuild;
  "preview-pages": PageBuild;
  "preview-frame": PageBuild;
  app: AppCodeBuild;
  "app-tests": AppCodeBuild;
  "generated-workflow": GeneratedWorkflowBuild;
}

/**
 * Each target's build, with every gate it has: for `app`, the server code
 * type-checked against the host's real generated modules, as a seal holds
 * a release to it (`buildAppCode`).
 */
const targetBuilds: {
  readonly [Target in CompileTarget]: (
    files: Record<string, string>
  ) =>
    | Unchecked<TargetBuilds[Target]>
    | Promise<Unchecked<TargetBuilds[Target]>>;
} = {
  pages: async (files) => await buildPages(files),
  // A chat's draft (spec 19.2.1): every gate of `pages`, instrumented
  // for React Fast Refresh, on the preview kit.
  "preview-pages": async (files) => await buildPages(files, { preview: true }),
  // What a frame alone runs of a preview that is no verdict (a checkpoint
  // or a version opened read-only, the version standing in for a refused
  // draft): built as `preview-pages` is, without the class checks and the
  // type check (`buildPagesIncrementally`).
  "preview-frame": async (files) =>
    await buildPages(files, { preview: true, frame: true }),
  app: buildAppCode,
  "app-tests": (files) => ({ built: buildAppTests(files) }),
  "generated-workflow": buildGeneratedWorkflow,
};

/** The targets contract inspection loads, and what it builds of each. */
interface TargetInspections {
  app: AppCodeBuild;
}

/** What `inspect` builds a target to. */
export type InspectTarget = keyof TargetInspections;

/**
 * What contract inspection (spec 19.1) loads to read what the App
 * registers, before anything is generated for it: its server code built
 * with stand-in generated modules, whose types are stripped, not checked
 * (`inspectAppCode`). Never what a release is sealed from.
 */
const targetInspections: {
  readonly [Target in InspectTarget]: (
    files: Record<string, string>
  ) => TargetInspections[Target];
} = {
  app: inspectAppCode,
};

/**
 * The target `target` names, or an error: a call names it as a string over
 * RPC, and one the compiler doesn't know never falls through to another.
 */
const knownTarget = <Target extends string>(
  table: Readonly<Record<Target, unknown>>,
  target: unknown,
  what: string
): Target => {
  if (typeof target !== "string" || !Object.hasOwn(table, target)) {
    throw new TypeError(
      `${what} has no target ${JSON.stringify(target)}: it takes ${Object.keys(table).join(", ")}.`
    );
  }
  // SAFETY: `target` is one of `table`'s own keys, checked just above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return target as Target;
};

/**
 * The targets built reusing earlier builds' parts, and how each builds:
 * a draft's pages, which its App's gate builds at every change (core's
 * apps/drafts/gate.ts). A version's are built whole, once, as it is sealed.
 */
const incrementalTargets = {
  "preview-pages": { preview: true },
} as const;

/** What `buildIncrementally` builds. */
type IncrementalTarget = keyof typeof incrementalTargets;

/**
 * What core handed over of earlier builds, as records by key: anything
 * else is nothing. Each record is checked again where it is used.
 */
const incrementsOf = (value: unknown): Handed => {
  const records = (field: string): Record<string, unknown> => {
    const found: unknown =
      typeof value === "object" && value !== null && Object.hasOwn(value, field)
        ? Reflect.get(value, field)
        : undefined;
    return typeof found === "object" && found !== null && !Array.isArray(found)
      ? Object.fromEntries(Object.entries(found))
      : {};
  };
  return { modules: records("modules") };
};

/**
 * The App compiler, in an isolate of its own: it parses, checks and
 * transforms App code, and never runs it. Each method takes the target it
 * acts on, and nothing else is exposed.
 */
export default class AppCompiler extends WorkerEntrypoint {
  /**
   * Builds `target` from `files`, with every gate the target has (lint,
   * import boundaries, limits): its output, or why it fails; and the type
   * check it waits on, which core runs in the checker's isolate and puts
   * together with it (checked-build.ts `withTypeCheck`).
   */
  // RPC exposes prototype methods only, so these can't be static.
  async build<Target extends CompileTarget>(
    target: Target,
    files: Record<string, string>
  ): Promise<Unchecked<TargetBuilds[Target]>> {
    assertNoBindings(this.env, this.ctx.props, "The App compiler");
    const known = knownTarget(targetBuilds, target, "build");
    // SAFETY: `known` is `target`, which picks its own builder.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return (await targetBuilds[known](files)) as Unchecked<
      TargetBuilds[Target]
    >;
  }

  /**
   * Builds a draft's pages (`target`: `preview-pages`) from `files` as
   * `build` does, every gate the same, reusing what earlier builds kept
   * (`reuse`, increments.ts: each record's JSON text) where its key says
   * it is what this build would make; with what it makes now, for core to
   * keep, and how much it reused.
   */
  async buildIncrementally(
    target: IncrementalTarget,
    files: Record<string, string>,
    reuse: unknown
  ): Promise<IncrementalBuild<Unchecked<PageBuild>>> {
    assertNoBindings(this.env, this.ctx.props, "The App compiler");
    const known = knownTarget(incrementalTargets, target, "buildIncrementally");
    return await buildPagesIncrementally(files, {
      ...incrementalTargets[known],
      reuse: incrementsOf(reuse),
    });
  }

  /**
   * Builds `target` as contract inspection loads it (`targetInspections`):
   * only `app` has one.
   */
  inspect<Target extends InspectTarget>(
    target: Target,
    files: Record<string, string>
  ): TargetInspections[Target] {
    assertNoBindings(this.env, this.ctx.props, "The App compiler");
    const known = knownTarget(targetInspections, target, "inspect");
    return targetInspections[known](files);
  }
}

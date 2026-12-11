import { sha256Hex } from "@grasp-os/shared/encoding";

import { isRelative } from "./app-code.ts";
import type { ClassSite, KitComponent, StyleSite } from "./classes.ts";
import type { Diagnostic } from "./diagnostic.ts";
import { resolveRelative, resolveTypeFile } from "./imports.ts";
import { buildFiles, declarationFile, sourceCode } from "./inputs.ts";
import {
  packageModuleIn,
  packageModulePrefix,
  packageModulesFile,
  pageDataModel,
  pageFunctions,
  pageReferences,
} from "./kit.ts";
import type { BundledPackages } from "./kit.ts";

// What a pages build keeps of each of its files, so the next build of
// files that changed only in part reuses it (spec 19.2, GRA-958): each
// module's transform, and each file's lint (`lintKey`). Core keeps them
// in the App's own object, which only core writes, the set the latest
// build used, under the toolchain that made them (core's app-gate.ts), so
// a release that changes the compiler, the kit or the lint's rules finds
// none and builds everything again; and hands them to the next build. The
// compiler uses one only under the key it works out itself from what the
// record stands for, and checks everything else again.
//
// - A module's transform (oxc's React Compiler, types stripped, imports
//   pointed at flat names) and the classes it writes is a function of the
//   toolchain, whether it is a preview's, its path and source, and what
//   each name it looks up in its build resolves to there. Its key is the
//   hash of the first three (`moduleKeys`; the toolchain is in the key
//   core keeps it under), so editing it is a new key; and its record holds
//   each name it looked up with what that resolved to (`resolutionsOf`),
//   which a build looks up again before it reuses the record: a file
//   added, removed or renamed compiles again only the modules whose
//   lookups it changes, never every module.
// - The type check reads every file each build, in an isolate of its own
//   (checker.ts): tsrs keeps no program between checks, and checks a whole
//   App in about the time a kept check would save. The CSS is built again
//   from every module's candidates, and its classes checked again against
//   the kit (classes.ts): "incremental" never skips a gate. A file's lint
//   is a function of its path and source under one toolchain: kept, it is
//   the same lint.

/**
 * Part of every key: a change to what a record holds or means, or to how
 * its key is formed, misses every one.
 */
export const incrementSchema = "i6";

/**
 * A name a module's compile looks up in its build: a module it imports,
 * as written (an import, a re-export, an `import()` or a type import, in
 * its source or in the code its transform made), or the file a `///
 * <reference path>` names, from the App's root.
 */
export type Lookup = readonly ["import" | "reference", string];

/**
 * A name a module's compile looked up, and what it resolved to in its
 * build: every answer to it the compile may read (`resolutionsOf`).
 */
export type Resolution = readonly [...Lookup, ...(string | boolean | null)[]];

/** A module's transform, as a build keeps it. */
export interface ModuleRecord {
  path: string;
  code: string;
  /** The App's modules and the kit's it imports, by flat name. */
  app: string[];
  kit: string[];
  /** lucide-react's icons it imports, by export name (imports.ts `ModuleImports`). */
  icons: string[];
  /** Its Tailwind class candidates (candidates.ts). */
  candidates: string[];
  /** The App's functions it calls, `api.deals.list` as `deals.list` (index-uses.ts). */
  calls: string[];
  /** The classes it writes where a class goes, which the build checks (classes.ts). */
  classes: ClassSite[];
  /** The inline styles it writes on kit components, which the build refuses (classes.ts). */
  styles: StyleSite[];
  /** Each name it looked up, with what it resolved to (`resolutionsOf`). */
  resolved: Resolution[];
}

/**
 * How much of a build was done now and how much reused: counts, as the
 * compiler's isolate can't time its own work (a Worker's clock stands
 * still while it computes). Core times what it can: putting the build
 * together from what it kept, and the compiler's run (pages.ts).
 */
export interface BuildMetrics {
  /** Modules transformed now, and reused. */
  compiled: number;
  reused: number;
}

/**
 * What a build made now for the next to reuse: each record as the JSON
 * text core keeps, with the path it is of beside it, so core keeps it
 * without ever holding the records parsed, all at once, next to their
 * text (at 2,000 files those objects alone are about 24 MB).
 */
export interface FreshRecords {
  modules: Record<string, { path: string; text: string }>;
}

/** A build, what it kept for the next, and how it came about. */
export interface IncrementalBuild<Build> {
  built: Build;
  fresh: FreshRecords;
  metrics: BuildMetrics;
}

/**
 * What a build is handed of earlier ones, as it came: records by key (each
 * its JSON text, as core keeps it), each parsed and checked where it is
 * used (`moduleRecordOf`).
 */
export interface Handed {
  modules: Readonly<Record<string, unknown>>;
}

/** No records. */
export const noIncrements = (): Handed => ({ modules: {} });

const keyOf = async (parts: readonly unknown[]): Promise<string> =>
  await sha256Hex(JSON.stringify([incrementSchema, ...parts]));

/**
 * The key of each transform of `sources` (path and source): its path and
 * source, and whether it is a preview's. What the rest of the build gives
 * it, the names it looks up, its record holds (`resolutionsOf`).
 */
export const moduleKeys = async (
  sources: readonly (readonly [path: string, source: string])[],
  preview: boolean
): Promise<(readonly [path: string, source: string, key: string])[]> =>
  await Promise.all(
    sources.map(
      async ([path, source]) =>
        [path, source, await keyOf(["module", preview, path, source])] as const
    )
  );

/**
 * What a pages build's modules look names up in: its modules (`known`),
 * what their types may name (`typeFiles`), and its approved packages
 * (`bundled`), with each entry's module by its digest (`entries`); and,
 * worked out once from those, its modules and declarations together,
 * which a value import resolves among (`declarationValueImportError`),
 * and the approved packages' modules among each (`packageModuleIn`).
 */
export interface Lookups {
  known: ReadonlySet<string>;
  typeFiles: ReadonlySet<string>;
  bundled: BundledPackages | undefined;
  entries: ReadonlyMap<string, string>;
  values: ReadonlySet<string>;
  packages: ReadonlySet<string>;
  typedPackages: ReadonlySet<string>;
  /** Each answer worked out so far, as its text (`resolvedAlike`). */
  answered: Map<string, string>;
}

/** Each of `bundled`'s entries' file, by its address: what names its code. */
export const entryDigests = (
  bundled: BundledPackages | undefined
): ReadonlyMap<string, string> =>
  new Map(
    [...(bundled?.entries ?? [])].map(
      ([entry, { address }]) => [entry, address] as const
    )
  );

/** Of `paths`, those that may be an approved package's module (`packageModuleIn`). */
const packagesIn = (paths: ReadonlySet<string>): Set<string> =>
  new Set([...paths].filter((path) => path.startsWith(packageModulePrefix)));

/**
 * The lookups of a build of `known` and `typeFiles`, with its approved
 * packages `bundled`, their entries' digests `entries` (`entryDigests`).
 */
export const lookupsOf = (
  known: ReadonlySet<string>,
  typeFiles: ReadonlySet<string>,
  bundled: BundledPackages | undefined,
  entries: ReadonlyMap<string, string>
): Lookups => ({
  known,
  typeFiles,
  bundled,
  entries,
  values: new Set([
    ...known,
    ...[...typeFiles].filter((path) => declarationFile.test(path)),
  ]),
  packages: packagesIn(known),
  typedPackages: packagesIn(typeFiles),
  answered: new Map(),
});

/** The generated modules a page may import by name, by the file each is. */
const generatedModules: ReadonlyMap<string, string> = new Map([
  [pageReferences.specifier, pageReferences.path],
  [pageDataModel.specifier, pageDataModel.path],
]);

/** A name's package answers when it names no approved package: its module, its type module, its digest, CommonJS. */
const noPackage: readonly (string | boolean | null)[] = [
  null,
  null,
  null,
  false,
];

/** A specifier's `.js` or `.jsx`, which a type import names its file's `.ts` by (imports.ts `resolveTypeFile`). */
const scriptExtension = /\.(?:js|jsx)$/u;

/**
 * The path a relative `specifier` names from `importer`'s folder, as
 * imports.ts resolves one before it tries each suffix; undefined when it
 * climbs past the App's root.
 */
const joined = (importer: string, specifier: string): string | undefined => {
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
  return parts.join("/");
};

/** `resolved` (`base` and a suffix) as that suffix; null for none. */
const suffixOf = (
  resolved: string | undefined,
  base: string | undefined
): string | null =>
  resolved === undefined || base === undefined || !resolved.startsWith(base)
    ? (resolved ?? null)
    : resolved.slice(base.length);

/** What `lookup`, looked up by the compile of `path`, resolves to (`resolutionsOf`). */
const resolutionOf = (
  path: string,
  [kind, name]: Lookup,
  {
    known,
    typeFiles,
    bundled,
    entries,
    values,
    packages,
    typedPackages,
  }: Lookups
): Resolution => {
  if (kind === "reference") {
    return [kind, name, typeFiles.has(name)];
  }
  if (isRelative(name)) {
    // Each the suffix after the path the name joins to from `path`'s
    // folder (`joined`), which the two answer among: `.ts` for
    // `./card` as `card.ts`, `/index.tsx` for a folder's index.
    const module = suffixOf(
      resolveRelative(path, name, known),
      joined(path, name)
    );
    const asType = joined(path, name.replace(scriptExtension, ""));
    const type = suffixOf(resolveTypeFile(path, name, typeFiles), asType);
    const value = suffixOf(resolveTypeFile(path, name, values), asType);
    // One suffix for all three, as it mostly is, said once.
    return module === type && type === value
      ? [kind, name, module]
      : [kind, name, module, type, value];
  }
  const generated = generatedModules.get(name);
  const found = [
    packageModuleIn(packages, name) ?? null,
    packageModuleIn(typedPackages, name) ?? null,
    entries.get(name) ?? null,
    bundled?.entries.get(name)?.commonJs ?? false,
  ];
  // What isn't an approved package's (the kit's modules, mostly) said
  // with what it is: the answers past the last that isn't its default.
  while (found.length > 0 && found.at(-1) === noPackage[found.length - 1]) {
    found.pop();
  }
  return generated === undefined
    ? [kind, name, ...found]
    : [kind, name, known.has(generated), typeFiles.has(generated), ...found];
};

/**
 * Each of `looked`, the names the compile of `path` looked up, with every
 * answer its compile may read of it in a build of `lookups` (worker.ts
 * `compileFile`, imports.ts), so two builds that answer each the same
 * compile the module the same, and a build that answers one otherwise
 * compiles it again:
 *
 * | Name | Answers |
 * | --- | --- |
 * | a relative import (`./x`, `../x`) | the module it resolves to (`resolveRelative`); the file its types resolve to among what types may name, and among the modules and declarations (`resolveTypeFile`); once, when the three are one file |
 * | any other import | for the references and the data model, whether the build has them; the approved package's module it names, among the modules and among what types may name (`packageModuleIn`), that entry's module by its digest, and whether it stands in for CommonJS, but for what answers as no package does |
 * | a `/// <reference path>` | whether what types may name holds it |
 *
 * The rest of what a transform makes is its own path and source, whether
 * it is a preview's, and the toolchain (the kit's modules, icons and
 * rules): each in the key it is kept under.
 */
export const resolutionsOf = (
  path: string,
  looked: readonly Lookup[],
  lookups: Lookups
): Resolution[] => looked.map((lookup) => resolutionOf(path, lookup, lookups));

/**
 * Whether `record` was made in a build that answers each name it looked
 * up as `lookups` do. Each answer is worked out once per build, as its
 * text, by what it depends on (`answered`): a relative import's on the
 * folder of the module that imports it, any other name's on itself
 * alone; so the modules of a folder that import the same file share it.
 */
export const resolvedAlike = (
  record: ModuleRecord,
  lookups: Lookups
): boolean =>
  record.resolved.every((resolution) => {
    const [kind, name] = resolution;
    const folder =
      kind === "import" && isRelative(name)
        ? record.path.slice(0, record.path.lastIndexOf("/") + 1)
        : "";
    const at = JSON.stringify([kind, folder, name]);
    let answer = lookups.answered.get(at);
    if (answer === undefined) {
      answer = JSON.stringify(resolutionOf(record.path, [kind, name], lookups));
      lookups.answered.set(at, answer);
    }
    return answer === JSON.stringify(resolution);
  });

/**
 * What a pages build compiles of `app` (its build files): its front
 * end under `src/` and the references it imports, never a declaration
 * (only types), nor the route tree, which every build makes afresh
 * (route-tree.ts); the paths they may import (`known`); and what their
 * types may name (`typeFiles`), the build's files and its declarations.
 */
export const pageSources = (
  app: Readonly<Record<string, string>>,
  /** The flat names of the App's approved packages' entries (`packageModuleNames`). */
  packages: Iterable<string> = []
): {
  sources: [string, string][];
  known: string[];
  typeFiles: string[];
} => {
  const sources = Object.entries(app)
    .filter(
      ([path]) =>
        sourceCode.isFile(path) ||
        path === pageReferences.path ||
        path === pageFunctions.path
    )
    .filter(([path]) => !declarationFile.test(path));
  const approved = [...packages];
  return {
    sources,
    known: [...sources.map(([path]) => path), ...approved],
    typeFiles: [...Object.keys(app), ...approved],
  };
};

/**
 * The key Ultracite's lint of `path` (`source`) is kept under (`lint`,
 * ultracite.ts): its result reads that file alone. The compiler's
 * version, which every cache key holds, stands for the rules.
 */
export const lintKey = async (path: string, source: string): Promise<string> =>
  await keyOf(["lint", path, source]);

/** Ultracite's lint of one file, as core keeps it. */
export interface LintRecord {
  path: string;
  diagnostics: Diagnostic[];
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === "string");

const isComponents = (value: unknown): value is KitComponent[] =>
  Array.isArray(value) &&
  value.every(
    (each: unknown) =>
      typeof each === "object" &&
      each !== null &&
      "name" in each &&
      typeof each.name === "string" &&
      "module" in each &&
      typeof each.module === "string"
  );

/** Whether `value` holds what each name its module looked up resolved to. */
const holdsResolutions = (value: object): value is { resolved: Resolution[] } =>
  "resolved" in value &&
  Array.isArray(value.resolved) &&
  value.resolved.every(
    (each: unknown) =>
      Array.isArray(each) &&
      (each[0] === "import" || each[0] === "reference") &&
      typeof each[1] === "string" &&
      each.every(
        (answer: unknown) =>
          answer === null ||
          typeof answer === "string" ||
          typeof answer === "boolean"
      )
  );

/** A class site as a record keeps it: its name, line, column and its component's index. */
type StoredSite = [string, number, number] | [string, number, number, number];

/** A style site as a record keeps it: its line, column and its component's index. */
type StoredStyle = [number, number, number];

/**
 * `record` as the JSON text core keeps: its class and style sites as
 * tuples, each kit component they are on named once (`components`). A
 * file within the App's limits writes up to 100,000 classes, which as
 * objects naming their component each took 11 MB, past a Durable
 * Object's 8 MB row.
 */
export const recordText = (record: ModuleRecord): string => {
  const components: KitComponent[] = [];
  const indexes = new Map<string, number>();
  const indexOf = (component: KitComponent): number => {
    const key = JSON.stringify([component.name, component.module]);
    let index = indexes.get(key);
    if (index === undefined) {
      index = components.length;
      components.push(component);
      indexes.set(key, index);
    }
    return index;
  };
  const classes = record.classes.map(
    ({ name, line, column, component }): StoredSite =>
      component === undefined
        ? [name, line, column]
        : [name, line, column, indexOf(component)]
  );
  const styles = record.styles.map(
    ({ line, column, component }): StoredStyle => [
      line,
      column,
      indexOf(component),
    ]
  );
  return JSON.stringify({ ...record, classes, styles, components });
};

const isList = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value);

/** The class sites a record keeps (`recordText`), or nothing when they aren't. */
const classSitesIn = (
  value: unknown,
  components: readonly KitComponent[]
): ClassSite[] | undefined => {
  if (!isList(value)) {
    return undefined;
  }
  const sites: ClassSite[] = [];
  for (const each of value) {
    const [name, line, column, index] = isList(each) ? each : [];
    const component = typeof index === "number" ? components[index] : undefined;
    if (
      typeof name !== "string" ||
      typeof line !== "number" ||
      typeof column !== "number" ||
      (index !== undefined && component === undefined)
    ) {
      return undefined;
    }
    sites.push(
      component === undefined
        ? { name, line, column }
        : { name, line, column, component }
    );
  }
  return sites;
};

/** The style sites a record keeps (`recordText`), or nothing when they aren't. */
const styleSitesIn = (
  value: unknown,
  components: readonly KitComponent[]
): StyleSite[] | undefined => {
  if (!isList(value)) {
    return undefined;
  }
  const sites: StyleSite[] = [];
  for (const each of value) {
    const [line, column, index] = isList(each) ? each : [];
    const component = typeof index === "number" ? components[index] : undefined;
    if (
      typeof line !== "number" ||
      typeof column !== "number" ||
      component === undefined
    ) {
      return undefined;
    }
    sites.push({ line, column, component });
  }
  return sites;
};

/** The class and style sites `value`, a record, keeps (`recordText`), or nothing when they aren't. */
const storedSites = (
  value: object
): { classes: ClassSite[]; styles: StyleSite[] } | undefined => {
  const components =
    "components" in value && isComponents(value.components)
      ? value.components
      : [];
  const classes =
    "classes" in value ? classSitesIn(value.classes, components) : undefined;
  const styles =
    "styles" in value ? styleSitesIn(value.styles, components) : undefined;
  return classes === undefined || styles === undefined
    ? undefined
    : { classes, styles };
};

/** Whether `value` holds the App's functions its module calls, and what each name it looked up resolved to. */
const holdsCallsAndLookups = (
  value: object
): value is { calls: string[]; resolved: Resolution[] } =>
  "calls" in value && isStrings(value.calls) && holdsResolutions(value);

/** `value` as a module record of `path` (`recordText`), or nothing when it isn't one. */
export const moduleRecordOf = (
  value: unknown,
  path: string
): ModuleRecord | undefined => {
  const sites =
    typeof value === "object" && value !== null
      ? storedSites(value)
      : undefined;
  return sites !== undefined &&
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    value.path === path &&
    "code" in value &&
    typeof value.code === "string" &&
    "app" in value &&
    isStrings(value.app) &&
    "kit" in value &&
    isStrings(value.kit) &&
    "icons" in value &&
    isStrings(value.icons) &&
    "candidates" in value &&
    isStrings(value.candidates) &&
    holdsCallsAndLookups(value)
    ? {
        path,
        code: value.code,
        app: value.app,
        kit: value.kit,
        icons: value.icons,
        candidates: value.candidates,
        calls: value.calls,
        classes: sites.classes,
        styles: sites.styles,
        resolved: value.resolved,
      }
    : undefined;
};

const isDiagnostics = (value: unknown): value is Diagnostic[] =>
  Array.isArray(value) &&
  value.every(
    (each: unknown) =>
      typeof each === "object" &&
      each !== null &&
      "rule" in each &&
      typeof each.rule === "string" &&
      "message" in each &&
      typeof each.message === "string" &&
      "severity" in each &&
      (each.severity === "error" || each.severity === "warning")
  );

/** `value` as a lint record of `path`'s, if it is one. */
export const lintRecordOf = (
  value: unknown,
  path: string
): LintRecord | undefined =>
  typeof value === "object" &&
  value !== null &&
  "path" in value &&
  value.path === path &&
  "diagnostics" in value &&
  isDiagnostics(value.diagnostics)
    ? { path, diagnostics: value.diagnostics }
    : undefined;

/** The keys of what a pages build of `files` may reuse: each module's transform, by its path. */
export const pageIncrementKeys = async (
  files: Readonly<Record<string, string>>,
  preview: boolean
): Promise<{ modules: Record<string, string> }> => {
  const { [packageModulesFile]: _bundled, ...given } = files;
  const keyed = await moduleKeys(
    pageSources(buildFiles(given)).sources,
    preview
  );
  return {
    modules: Object.fromEntries(keyed.map(([path, , key]) => [path, key])),
  };
};

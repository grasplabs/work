import { sha256Hex } from "@grasp-os/shared/encoding";

import type { ClassSite } from "./classes.ts";
import type { Diagnostic } from "./diagnostic.ts";
import { buildFiles, declarationFile, sourceCode } from "./inputs.ts";
import {
  bundledPackagesOf,
  packageModulesByName,
  packageModulesFile,
  pageFunctions,
  pageReferences,
} from "./kit.ts";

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
//   pointed at flat names) and the classes it writes is a function of its path and source, the
//   App's files it may import, the declarations its types may name, and
//   whether it is a preview's: its key is the hash of all of those, so a
//   change to any is a new key, and the module is compiled again.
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
export const incrementSchema = "i5";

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
 * A list of paths as one part of a key: the SHA-256 of the list sorted,
 * as JSON. In whatever order the list comes, the same paths are the same
 * digest, and any path added, removed or renamed is another.
 */
const pathsDigest = async (paths: readonly string[]): Promise<string> =>
  await sha256Hex(JSON.stringify(paths.toSorted()));

/**
 * The key of each transform of `sources` (path and source) in a build
 * whose modules are `known` and whose types may name `typeFiles`, as
 * `pageSources` gives them: its path and source, those two lists and
 * whether it is a preview's. Each list is in every key as its digest
 * (`pathsDigest`), worked out once for the build: as the list itself, a
 * build of N files held N keys of N paths each at once, some 200 MB at
 * 2,000 files.
 */
export const moduleKeys = async (
  {
    sources,
    known,
    typeFiles,
  }: {
    sources: readonly (readonly [path: string, source: string])[];
    known: readonly string[];
    typeFiles: readonly string[];
  },
  preview: boolean
): Promise<(readonly [path: string, source: string, key: string])[]> => {
  const [knownDigest, typeFilesDigest] = await Promise.all([
    pathsDigest(known),
    pathsDigest(typeFiles),
  ]);
  return await Promise.all(
    sources.map(
      async ([path, source]) =>
        [
          path,
          source,
          await keyOf([
            "module",
            preview,
            path,
            source,
            knownDigest,
            typeFilesDigest,
          ]),
        ] as const
    )
  );
};

/**
 * What a pages build compiles of `app` (its build files): its front
 * end under `src/` and the references it imports, never a declaration
 * (only types), nor the route tree, which every build makes afresh
 * (route-tree.ts); the paths they may import (`known`); and what their
 * types may name (`typeFiles`), the build's files and its declarations.
 */
export const pageSources = (
  app: Readonly<Record<string, string>>,
  /** The flat names of the App's approved packages' modules (`packageModulesByName`). */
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

/** A kit component a class is on, as `ClassSite` names it. */
type Component = NonNullable<ClassSite["component"]>;

const isComponents = (value: unknown): value is Component[] =>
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

/** A class site as a record keeps it: its name, line, column and its component's index. */
type StoredSite = [string, number, number] | [string, number, number, number];

/**
 * `record` as the JSON text core keeps: its class sites as tuples, each
 * kit component they are on named once (`components`). A file within the
 * App's limits writes up to 100,000 classes, which as objects naming
 * their component each took 11 MB, past a Durable Object's 8 MB row.
 */
export const recordText = (record: ModuleRecord): string => {
  const components: Component[] = [];
  const indexes = new Map<string, number>();
  const classes = record.classes.map(
    ({ name, line, column, component }): StoredSite => {
      if (component === undefined) {
        return [name, line, column];
      }
      const key = JSON.stringify([component.name, component.module]);
      let index = indexes.get(key);
      if (index === undefined) {
        index = components.length;
        components.push(component);
        indexes.set(key, index);
      }
      return [name, line, column, index];
    }
  );
  return JSON.stringify({ ...record, classes, components });
};

const isList = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value);

/** The class sites a record keeps (`recordText`), or nothing when they aren't. */
const classSitesIn = (
  value: unknown,
  components: readonly Component[]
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

/** The class sites `value`, a record, keeps (`recordText`), or nothing when they aren't. */
const storedClasses = (value: object): ClassSite[] | undefined =>
  "classes" in value
    ? classSitesIn(
        value.classes,
        "components" in value && isComponents(value.components)
          ? value.components
          : []
      )
    : undefined;

/** `value` as a module record of `path` (`recordText`), or nothing when it isn't one. */
export const moduleRecordOf = (
  value: unknown,
  path: string
): ModuleRecord | undefined => {
  const classes =
    typeof value === "object" && value !== null
      ? storedClasses(value)
      : undefined;
  return classes !== undefined &&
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
    isStrings(value.candidates)
    ? {
        path,
        code: value.code,
        app: value.app,
        kit: value.kit,
        icons: value.icons,
        candidates: value.candidates,
        // One kept before it was recorded calls nothing that's known.
        calls: "calls" in value && isStrings(value.calls) ? value.calls : [],
        classes,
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
  const { [packageModulesFile]: bundled, ...given } = files;
  const app = buildFiles(given);
  const keyed = await moduleKeys(
    pageSources(app, packageModulesByName(bundledPackagesOf(bundled)).keys()),
    preview
  );
  return {
    modules: Object.fromEntries(keyed.map(([path, , key]) => [path, key])),
  };
};

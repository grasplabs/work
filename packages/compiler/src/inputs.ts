import {
  dataModelSource,
  generatedPaths,
  generatedServerFolder,
  pageDataModelStandIn,
  serverModuleSource,
} from "@grasp-os/runtime/host";
/**
 * What a build reads of an App's files, and how much of it a build takes.
 * Core uses these before it hashes and sends the files; the compiler again
 * on what it is sent.
 */
import { serverModuleOf } from "@grasp-os/runtime/server-modules";
import {
  appLimits,
  appManifestMaxBytes,
  appPathSegmentPattern,
} from "@grasp-os/shared/app-limits";

import type { Diagnostic } from "./diagnostic.ts";
import { pageDataModel, pageFunctions, pageReferences } from "./kit.ts";

/**
 * Where an App's front end is, as an ordinary Vite React app's: its
 * pages (`pagesFolder`) and its own code, `src/components/` and
 * `src/lib/` by convention, all TypeScript.
 */
export const sourceFolder = "src/";

/**
 * Where an App's pages are: TanStack Router file routes, one `.tsx`
 * file each (`index.tsx` is `/`, `tasks.$taskId.tsx` is `/tasks/$taskId`,
 * `__root.tsx` the layout around them).
 */
export const pagesFolder = "src/routes/";

/**
 * The route tree TanStack's generator makes of the pages
 * (route-tree.ts), as its convention names it: the host's, written into
 * every build, never one of the App's files.
 */
export const routeTreePath = "src/routeTree.gen.ts";

/** The extensions of the TypeScript an App's code is in. */
export const codeExtensions = ["ts", "tsx"] as const;

/** A declaration file's extension: types, not code. */
export const declarationExtension = ".d.ts";

/**
 * What Ultracite lints and formats of an App's files (ultracite.ts):
 * its TypeScript, but its declarations.
 */
export const isLintedCode = (path: string): boolean =>
  codeExtensions.some((extension) => path.endsWith(`.${extension}`)) &&
  !path.endsWith(declarationExtension);
/**
 * Types the App's code can use but that aren't code, e.g. its server's:
 * at its root, or under `src/`, in folders named as any App path's may be
 * (`appPathSegmentPattern`). Never compiled into a module, so only a type
 * import may name one (`declarationValueImportError`).
 */
export const declarationFile =
  /^(?:[\w-]+|src\/(?:[\w$()-][\w.$()-]*\/)*[\w$()-][\w.$()-]*)\.d\.ts$/u;

/**
 * Whether every folder and file name in `path` is one an App's path may
 * have (`appPathSegmentPattern`, what a save allows): dots, but never
 * leading, so no `.`, `..`, empty or hidden one, and a path can't step
 * out of its folder.
 */
export const hasAppPathSegments = (path: string): boolean =>
  path.split("/").every((segment) => appPathSegmentPattern.test(segment));

/**
 * A folder of an App's files that holds one kind of code only: what a
 * file in it must be, and what a refusal says it holds. A build of that
 * code reads the whole folder, so it can refuse what isn't
 * (`strayFilesIn`), by name: nothing there is ever silently left out.
 */
export interface CodeFolder {
  readonly folder: string;
  readonly isFile: (path: string) => boolean;
  readonly holds: string;
}

/** The files in `code`'s folder that aren't its code. */
export const strayFilesIn = (
  files: Readonly<Record<string, string>>,
  { folder, isFile }: CodeFolder
): string[] =>
  Object.keys(files).filter((path) => path.startsWith(folder) && !isFile(path));

/** Why `file`, one of `strayFilesIn(…, code)`, is refused. */
export const strayFileMessage = (
  file: string,
  { folder, holds }: CodeFolder
): string => `${file} is in ${folder}, which holds only ${holds}.`;

const typeScriptFile = /\.tsx?$/u;

/**
 * The App's front end: TypeScript (`.ts`, `.tsx`, declarations included)
 * anywhere under `src/`, its pages under `src/routes/` among it.
 */
export const sourceCode: CodeFolder = {
  folder: sourceFolder,
  isFile: (path) =>
    path.startsWith(sourceFolder) &&
    typeScriptFile.test(path) &&
    hasAppPathSegments(path),
  holds:
    "the App's front end: TypeScript files (*.ts, *.tsx), in folders whose names don't start with a dot",
};

/** Whether `path` is one of the App's pages: a file route under `src/routes/`. */
export const isPageFile = (path: string): boolean =>
  path.startsWith(pagesFolder) &&
  sourceCode.isFile(path) &&
  !path.endsWith(declarationExtension);

/** The root route, TanStack's `__root.tsx`: the layout every page renders in. */
export const rootPage = `${pagesFolder}__root.tsx`;

/**
 * Whether the design system's checks read `path`'s classes (classes.ts):
 * a page or anything else of the App's front end, not a declaration.
 */
export const isDesignLinted = (path: string): boolean =>
  isLintedCode(path) && sourceCode.isFile(path);

/**
 * The root route of an App whose pages have none of their own:
 * TanStack's default, which renders the route matched and nothing around
 * it, as a root route without a component does.
 */
const defaultRoot = `import { createRootRoute } from "@tanstack/react-router";

export const Route = createRootRoute();
`;

/** Where the generated module of the server constructors is (`@server/_generated/server`). */
const serverModulePath = generatedPaths.server;

/**
 * Whether `path` is App server code that the references' types may read
 * (`typeof import("../tasks.ts").list`, for a function that declares no
 * `returns`): its config, values, schema and server modules, and the
 * `internal` tree they import; never its migrations or tests. Read by the
 * pages' type check for their types alone, and only as far as what it
 * checks imports them, never compiled into a page, and reported by the
 * server's own check (`isTypeOnlyFile`).
 */
export const isServerTypeFile = (path: string): boolean =>
  path === "grasp.config.ts" ||
  path === "values.ts" ||
  path === generatedPaths.internal ||
  path === "server/schema.ts" ||
  (serverModuleOf(path) !== undefined && !path.endsWith(".test.ts"));

/**
 * Whether `path`, one of a pages build's files (`buildFiles`), is there
 * for its types alone: the App's server code and the modules the host
 * generates for it, whose problems the server's own check reports.
 */
export const isTypeOnlyFile = (path: string): boolean =>
  isServerTypeFile(path) ||
  path === serverModulePath ||
  path === generatedPaths.dataModel ||
  path === pageDataModel.path;

/** Whether any of `files`' front end names `name`. */
const frontEndNames = (
  files: Readonly<Record<string, string>>,
  name: string
): boolean =>
  Object.entries(files).some(
    ([path, source]) => path.startsWith(sourceFolder) && source.includes(name)
  );

/**
 * Whether any of `files`' front end names the references
 * (`@server/_generated/api`), so a build of its pages reads them.
 */
export const importsReferences = (
  files: Readonly<Record<string, string>>
): boolean => frontEndNames(files, pageReferences.specifier);

/** `files`' own of `paths`, those it has. */
const picked = (
  files: Readonly<Record<string, string>>,
  paths: readonly string[]
): Record<string, string> =>
  Object.fromEntries(
    paths.flatMap((path) => {
      const source = Object.hasOwn(files, path) ? files[path] : undefined;
      return source === undefined ? [] : [[path, source]];
    })
  );

/** Where the host's own generated files are, which App code never imports. */
export const hostGeneratedFolder = ".grasp/";

/**
 * Whether `path` is one Grasp generates (`server/_generated/`, `.grasp/`,
 * the route tree), never one a builder writes: a build generates its own,
 * whatever the files hold of it.
 */
export const isGeneratedPath = (path: string): boolean =>
  path.startsWith(generatedServerFolder) ||
  path.startsWith(hostGeneratedFolder) ||
  path === routeTreePath;

/**
 * Where an App file names the data model's module
 * (`@server/_generated/dataModel`), however: in an import, an export,
 * an `import()` type.
 */
const dataModelUse = new RegExp(
  String.raw`["']${pageDataModel.specifier}["']`,
  "gu"
);

/**
 * The text right before `"@server/_generated/dataModel"` in an import of
 * named types alone, plain names (no escape) in braces: `import type {
 * Doc, Id } from`, `import { type Doc } from`.
 */
const namedTypesImport = /\bimport\s+(?:type\s+)?\{[\w$\s,]*\}\s*from\s*$/u;

/**
 * Whether `source`, an App file, may reach the data model's `DataModel`:
 * it names it, or it takes the module otherwise than by an import of
 * other names (a namespace, a re-export, an `import()` type), which
 * could reach it under another name. When in doubt, it may.
 */
const mayNameDataModel = (source: string): boolean =>
  source.includes("DataModel") ||
  [...source.matchAll(dataModelUse)].some(
    ({ index }) => !namedTypesImport.test(source.slice(0, index))
  );

/**
 * The data model's types a pages check is given (`pageDataModel`): the
 * host's, written from the schema's descriptors as plain types, when the
 * host generated them beside the references; otherwise, or should any
 * App file the check reads (`checked`) reach `DataModel` (the schema's
 * tables, which only the schema gives; `mayNameDataModel`), the schema's
 * own (`pageDataModelStandIn`), as server code has them: always right,
 * at the schema's cost.
 */
const pageDataModelOf = (
  files: Readonly<Record<string, string>>,
  checked: Readonly<Record<string, string>>
): string => {
  const generated = Object.hasOwn(files, pageDataModel.path)
    ? files[pageDataModel.path]
    : undefined;
  return generated === undefined ||
    Object.entries(checked).some(
      ([path, source]) => !isGeneratedPath(path) && mayNameDataModel(source)
    )
    ? pageDataModelStandIn
    : generated;
};

/**
 * The files a build reads: the App's front end and declarations, the
 * references the host generated for the App's server code, which pages
 * import as `@server/_generated/api`, with the release's functions
 * (`pageFunctions`) and, for the types of the references that name the
 * server code, that code (`isServerTypeFile`) and the server
 * constructors' module; and, for a front end beside a schema, its data
 * model's types (`pageDataModelOf`), with the schema's own, which server
 * code reads, and what that reads (`pageDataModel.reads`); with the
 * default root route (`defaultRoot`) when the App's pages have none.
 * The check reads each type-only file (`isTypeOnlyFile`) only as far as
 * what it checks imports it. Never a route tree of the App's own: the
 * build writes the one its pages make (route-tree.ts).
 */
export const buildFiles = (
  files: Record<string, string>
): Record<string, string> => {
  const own = Object.fromEntries(
    Object.entries(files).filter(
      ([path]) =>
        path !== routeTreePath &&
        (path.startsWith(sourceFolder) || declarationFile.test(path))
    )
  );
  // Only for a front end: an App of server code alone has no pages to
  // build. Its references only for one that imports them, so a build
  // reads the same files whether or not they hold their own copy of
  // `server/_generated/` (every save writes one).
  const frontEnd = Object.keys(own).some((path) =>
    path.startsWith(sourceFolder)
  );
  const referenced = importsReferences(own)
    ? {
        ...picked(files, [pageReferences.path, pageFunctions.path]),
        ...Object.fromEntries(
          Object.entries(files).filter(([path]) => isServerTypeFile(path))
        ),
        [serverModulePath]: serverModuleSource,
      }
    : {};
  const schema = picked(files, pageDataModel.reads);
  const typed =
    frontEnd && Object.hasOwn(schema, pageDataModel.reads[0])
      ? {
          ...schema,
          [generatedPaths.dataModel]: dataModelSource,
          [pageDataModel.path]: pageDataModelOf(files, {
            ...own,
            ...referenced,
            ...schema,
          }),
        }
      : {};
  const read = { ...own, ...referenced, ...typed };
  const routed = Object.keys(read).some((path) => isPageFile(path));
  return routed && !Object.hasOwn(read, rootPage)
    ? { ...read, [rootPage]: defaultRoot }
    : read;
};

/**
 * The module the host generates from a JSON workflow's definition: one
 * file, never anything a person wrote.
 */
export const generatedWorkflowEntry = ".grasp/workflow.ts";

/**
 * The most characters the generated module may have: four times the
 * largest definition grasp-workflow/2 takes (1 MiB, `formatLimits`), as it restates each
 * literal once, with a few characters of code around it.
 */
const generatedWorkflowMaxLength = 4 * 1024 * 1024;

/**
 * Why `files` aren't one generated workflow module within its bounds, if
 * they aren't: exactly `generatedWorkflowEntry`, at most
 * {@link generatedWorkflowMaxLength} characters.
 */
export const generatedWorkflowErrors = (
  files: Record<string, string>
): Diagnostic[] => {
  const paths = Object.keys(files);
  if (paths.length !== 1 || paths[0] !== generatedWorkflowEntry) {
    return [
      {
        rule: "limits",
        severity: "error",
        message: `A generated workflow is one module, ${generatedWorkflowEntry}.`,
      },
    ];
  }
  const source = files[generatedWorkflowEntry] ?? "";
  return source.length > generatedWorkflowMaxLength
    ? [
        {
          file: generatedWorkflowEntry,
          rule: "limits",
          severity: "error",
          message: `The generated module has ${source.length} characters; a build takes at most ${generatedWorkflowMaxLength}.`,
        },
      ]
    : [];
};

/**
 * The most a build takes: as much as an App holds, so any App fits, and a
 * mistake (or an attack) fails fast and says why.
 */
const limits = appLimits;

const tooMuch = (message: string, file?: string): Diagnostic => ({
  ...(file === undefined ? {} : { file }),
  rule: "limits",
  severity: "error",
  message,
});

/** Why a build's files (`buildFiles`) are more than it takes, if they are. */
export const limitErrors = (files: Record<string, string>): Diagnostic[] => {
  const entries = Object.entries(files);
  if (entries.length > limits.files) {
    return [
      tooMuch(
        `The App has ${entries.length} files; a build takes at most ${limits.files}.`
      ),
    ];
  }
  const errors = entries
    .filter(([, source]) => source.length > limits.fileLength)
    .map(([path, source]) =>
      tooMuch(
        `This file has ${source.length} characters; a file can have at most ${limits.fileLength}. Split it up.`,
        path
      )
    );
  const total = entries.reduce((sum, [, source]) => sum + source.length, 0);
  if (total > limits.totalLength) {
    errors.push(
      tooMuch(
        `The App's files have ${total} characters together; a build takes at most ${limits.totalLength}.`
      )
    );
  }
  return errors;
};

/**
 * What a build takes of the modules the host generates for an App
 * (`server/_generated/`, `.grasp/`), apart from the App's own files, so an App at its limits
 * still builds. The host writes them, never the App: each is derived from
 * the App's manifest, which the host has already read and bounded
 * (`appManifestMaxBytes`, whatever the size of the App's source), or
 * from its definition and the names of the functions it registers, and
 * restates its descriptors at most a few times over (as types and as
 * values). So these bounds admit every manifest the platform accepts,
 * and still cap what one build hands the compiler.
 */
const generatedLimits = {
  files: 8,
  fileLength: 4 * appManifestMaxBytes,
  totalLength: 8 * appManifestMaxBytes,
} as const;

/**
 * Why a build of an App's server code (`appCodeFiles`) or pages
 * (`buildFiles`) is more than it takes: the App's own files held to the
 * App's limits (`limitErrors`), the host's generated modules to their own.
 */
export const appCodeLimitErrors = (
  files: Record<string, string>
): Diagnostic[] => {
  const own: Record<string, string> = {};
  const generated: [string, string][] = [];
  for (const [path, source] of Object.entries(files)) {
    if (isGeneratedPath(path)) {
      generated.push([path, source]);
    } else {
      own[path] = source;
    }
  }
  const errors = limitErrors(own);
  if (generated.length > generatedLimits.files) {
    errors.push(
      tooMuch(
        `The host generated ${generated.length} modules; a build takes at most ${generatedLimits.files}.`
      )
    );
  }
  const oversized = generated.filter(
    ([, source]) => source.length > generatedLimits.fileLength
  );
  for (const [path, source] of oversized) {
    errors.push(
      tooMuch(
        `This generated module has ${source.length} characters; a build takes at most ${generatedLimits.fileLength}.`,
        path
      )
    );
  }
  const total = generated.reduce((sum, [, source]) => sum + source.length, 0);
  if (total > generatedLimits.totalLength) {
    errors.push(
      tooMuch(
        `The generated modules have ${total} characters together; a build takes at most ${generatedLimits.totalLength}.`
      )
    );
  }
  return errors;
};

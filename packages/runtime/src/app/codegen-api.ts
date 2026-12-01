import { canonicalText } from "@grasp-os/shared/json";

import type { AppManifest, FunctionManifest } from "./app-types.ts";
import type { BoundWorkflow } from "./bound-workflows.ts";
import {
  appReferenceTypeOf,
  banner,
  dataOf,
  freezer,
  key,
  renderTree,
  treeOf,
  typeImports,
  valueTypes,
} from "./codegen-render.ts";
import { workflowsExport } from "./codegen-workflows.ts";
import { declaredPermissions } from "./manifest-permissions.ts";
import { pageFunctionsOf, pageWorkflowsOf } from "./page-functions.ts";
import type { Declared } from "./server-modules.ts";
import { workflowFunctions } from "./workflow-functions.ts";

/**
 * An App's server functions as its modules' syntax declares them: each
 * one's visibility by its path (`tasks.list` for `server/tasks.ts`'s
 * `export const list = query(…)`), read without running the code
 * (server-modules.ts). What the generated `api` and `internal` trees
 * hold, so the names in them depend only on the server files' paths and
 * what they export, never on a release; their types are what the
 * release's manifest declares of each (`appReferenceTypeOf`).
 */
export type ServerFunctions = Readonly<Record<string, Declared>>;

/** The App's functions as its release's manifest declares them, by path. */
type DeclaredFunctions = AppManifest["functions"];

/**
 * A tree of function references as a module's typed, frozen export, each
 * typed by what `declared` says of it (`appReferenceTypeOf`).
 */
const referenceExport = (
  name: string,
  paths: readonly string[],
  declared: DeclaredFunctions
): string => {
  const tree = treeOf(paths.map((path) => [path, path]));
  const type = renderTree(
    tree,
    (path) =>
      appReferenceTypeOf(
        path,
        Object.hasOwn(declared, path) ? declared[path] : undefined
      ),
    (member) => `readonly ${key(member)}`,
    ";",
    0,
    "Readonly<Record<never, never>>"
  );
  const value = renderTree(
    tree,
    (path) => `{ name: ${JSON.stringify(path)} }`,
    key,
    ",",
    0
  );
  return `export const ${name}: ${type} = frozen(${value});\n`;
};

/** The paths of `functions` of `visibility`, in order. */
const pathsOf = (
  functions: ServerFunctions,
  visibility: "public" | "internal"
): string[] =>
  Object.keys(functions)
    .filter((path) => functions[path]?.visibility === visibility)
    .toSorted();

/** `@server/_generated/internal`: the internal tree. */
export const serverReferencesText = (
  functions: ServerFunctions,
  declared: DeclaredFunctions
): string => {
  const body = referenceExport(
    "internal",
    pathsOf(functions, "internal"),
    declared
  );
  return `${banner}${typeImports(body, [
    "FunctionReference",
    "FunctionReferenceFromExport",
    ...valueTypes,
  ])}\n${freezer}\n${body}`;
};

/**
 * What `.grasp/functions.ts` exports: the release's functions as data,
 * which the page runtime reads and checks (page-functions.ts), so a type
 * says nothing of them.
 */
export const pageFunctionsExport = "functions: unknown";

/**
 * `.grasp/functions.ts` as a pages check reads it: what it exports and
 * no more. Its descriptors are one string the check gains nothing from,
 * as the export's type is the same either way, and megabytes in a large
 * App, which the checker's memory would hold.
 */
export const pageFunctionsDeclaration = `export declare const ${pageFunctionsExport};\n`;

/**
 * `.grasp/functions.ts`: the release's public functions by name, as data
 * (page-functions.ts), built into its pages beside their route tree: the
 * App's own, and the queries and mutations of each workflow it declares
 * (workflow-functions.ts), which forms and grids take as any other; and
 * each workflow's events, listen tasks and decisions, by alias, which
 * `useWorkflow` and a decision's form read.
 */
export const pageFunctionsText = (
  manifest: AppManifest,
  workflows: readonly BoundWorkflow[]
): string => {
  const functions: Record<string, FunctionManifest> = {
    ...manifest.functions,
  };
  for (const workflow of workflows) {
    const { queries, mutations } = workflowFunctions(workflow);
    for (const fn of [...Object.values(queries), ...Object.values(mutations)]) {
      if (fn !== undefined) {
        functions[fn.path] = fn;
      }
    }
  }
  // Parsed from JSON text, not written as an object literal: a field a
  // descriptor names `__proto__` stays a field, never the prototype.
  const data = JSON.stringify(
    canonicalText({
      functions: pageFunctionsOf(functions),
      workflows: pageWorkflowsOf(workflows),
    })
  );
  return `${banner}export const ${pageFunctionsExport} = JSON.parse(${data});\n`;
};
/** `@server/_generated/api`: the public api and everything else a browser may hold. */
export const referencesText = (
  functions: ServerFunctions,
  app: Pick<AppManifest, "permissions" | "functions">,
  workflows: readonly BoundWorkflow[]
): string => {
  const parts: string[] = [
    referenceExport("api", pathsOf(functions, "public"), app.functions),
    workflowsExport(workflows),
  ];

  const referenced = [
    ...declaredPermissions(app, "files"),
    ...declaredPermissions(app, "links"),
  ].toSorted((a, b) => (a.alias < b.alias ? -1 : 1));
  const referencedTypes = referenced.map((declared) => {
    const literals = (
      declared["~permission"] === "files"
        ? declared.operations
        : declared.origins
    )
      .map((item) => JSON.stringify(item))
      .join(", ");
    const type =
      declared["~permission"] === "files"
        ? `FilesReference<${JSON.stringify(declared.alias)}, readonly [${literals}]>`
        : `LinksReference<${JSON.stringify(declared.alias)}, readonly [${literals}]>`;
    return `  readonly ${key(declared.alias)}: ${type};`;
  });
  const referencedValues = referenced.map((declared) => {
    const data =
      declared["~permission"] === "files"
        ? {
            kind: "files",
            alias: declared.alias,
            operations: declared.operations,
          }
        : { kind: "links", alias: declared.alias, origins: declared.origins };
    return `  ${key(declared.alias)}: ${dataOf(data, 1)},`;
  });
  parts.push(
    referenced.length === 0
      ? "export const permissions: Readonly<Record<never, never>> = frozen({});\n"
      : `export const permissions: {\n${referencedTypes.join("\n")}\n} = frozen({\n${referencedValues.join("\n")}\n});\n`
  );

  const body = parts.join("\n");
  return `${banner}${typeImports(body, [
    "FilesReference",
    "LinksReference",
    "FunctionReference",
    "FunctionReferenceFromExport",
    "WorkflowDecisionDetail",
    "WorkflowDecisionInboxItem",
    "WorkflowDecisionReference",
    "WorkflowDecisionWait",
    "WorkflowEngineWait",
    "WorkflowEventReference",
    "WorkflowEventWait",
    "WorkflowQueryPage",
    "WorkflowReference",
    ...valueTypes,
  ])}\n${freezer}\n${body}`;
};

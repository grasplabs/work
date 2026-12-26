import {
  importsGenerated,
  isAppLayout,
  isGeneratedPath,
} from "@grasp-os/compiler";
import { ownFiles, generatedPaths } from "@grasp-os/runtime/host";
import type { AppManifest } from "@grasp-os/runtime/host";
import type { MigrationEvidence } from "@grasp-os/shared/app-releases";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";

import type { BuildOptions } from "../versions/builds.ts";
import { filesManifest } from "../versions/inspection.ts";
import type { sealedCheck } from "../versions/releases.ts";

// What an App's pages import as `@server/_generated/api` (spec 8, 10.1): the public
// references the host generates from its server code, each function's
// name alone; and beside them `.grasp/functions.ts`, the release's public
// functions as data, which the page runtime gives its client for forms
// and grids (page-functions.ts). Both grant nothing: core resolves every
// call by name in the release that answers it, the App's current one,
// refuses a name it doesn't hold or a function of another kind, and
// checks the arguments with that function's own validator
// (apps/functions/functions.ts, `publicFunctionOf`). With them, the types of
// the App's records the pages import as `@server/_generated/dataModel`.
//
// Generation is deterministic: the same files and manifest make the same
// references (named from the functions their syntax declares, typed from
// what the manifest declares of each) and data model, and the same
// manifest the same functions, whatever the App binds: a binding's pin is
// sealed only in `.grasp/contracts.json`, which no page imports. This
// module makes them from files as they are, never from their copy of
// `server/_generated/`, which is what a save and a draft's check build
// (check-builds.ts): nothing of them is sealed. A running version's pages
// get them from its release, built into its sealed pages
// (apps/versions/releases.ts).

/**
 * The modules of what the host generates that a page's build holds, by
 * path: the references (`@server/_generated/api`), the `internal` tree
 * the server code their types may read imports, the data model's types
 * the pages import as `@server/_generated/dataModel`
 * (`.grasp/dataModel.ts`) and the release's functions
 * (`.grasp/functions.ts`).
 */
export type PageModules = Readonly<Record<string, string>>;

const pageModulePaths: readonly string[] = [
  generatedPaths.api,
  generatedPaths.internal,
  generatedPaths.pageDataModel,
  generatedPaths.functions,
];

/** `generated`'s page modules, or undefined when it has no references. */
export const pageModulesOf = (
  generated: Readonly<Record<string, string>>
): PageModules | undefined => {
  const modules: Record<string, string> = {};
  for (const path of pageModulePaths) {
    const text = Object.hasOwn(generated, path) ? generated[path] : undefined;
    if (text === undefined) {
      return undefined;
    }
    modules[path] = text;
  }
  return modules;
};

/**
 * `files`, without their own copy of `server/_generated/`, with the page
 * modules (`PageModules`) as `referencesOf` answers them: none when no
 * page names a module the host generates for its server code
 * (`importsGenerated`), when the
 * files aren't of spec 8's layout, or when there are none (their server
 * code doesn't build or inspect: an expected error). A page that imports
 * them then fails its build and says so, and the server build says why.
 */
export const withReferencesText = async (
  files: Record<string, string>,
  referencesOf: () => Promise<PageModules | undefined>
): Promise<Record<string, string>> => {
  // Never the files' own copy of `server/_generated/` (every save writes
  // one): a page builds only with what is generated here, or without.
  const own = ownFiles(files);
  if (!(importsGenerated(own) && isAppLayout(own))) {
    return own;
  }
  let references: PageModules | undefined;
  try {
    references = await referencesOf();
  } catch (error) {
    if (isExpectedError(error)) {
      return own;
    }
    throw error;
  }
  return references === undefined ? own : { ...own, ...references };
};

/**
 * How inspecting a draft's server code went (`inspectDraft`): what it
 * registers, with what running its migrations on their fixtures found
 * as its seal ran them (`evidence`, gate.ts; none from an inspection
 * alone) and what its seal's type check answered (`checked`,
 * apps/versions/releases.ts `sealedCheck`; none from an inspection alone), or
 * the expected error it was refused with (it doesn't build, its registration
 * threw, or the sandbox ended it).
 */
export type DraftInspection =
  | {
      readonly manifest: AppManifest;
      readonly evidence?: readonly MigrationEvidence[];
      readonly checked?: typeof sealedCheck;
    }
  | { readonly failed: Error };

/**
 * Inspects the server code of `files` once (`filesManifest`, without
 * whatever they hold under `.grasp/`, which is the host's to generate).
 * What a draft's server check reads (check-builds.ts `draftServerBuild`).
 * Throws what isn't an expected error.
 */
export const inspectDraft = async (
  env: Env,
  app: AppId,
  files: Readonly<Record<string, string>>,
  options?: BuildOptions
): Promise<DraftInspection> => {
  const code = Object.fromEntries(
    Object.entries(files).filter(([path]) => !isGeneratedPath(path))
  );
  try {
    return { manifest: await filesManifest(env, code, app, options) };
  } catch (error) {
    if (error instanceof Error && isExpectedError(error)) {
      return { failed: error };
    }
    throw error;
  }
};

import type { FunctionManifest } from "@grasp-os/runtime/host";
import { isExpectedError } from "@grasp-os/shared/errors";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { formatLimits } from "@grasp-os/workflow-schema/format";
import type { Permissions } from "@grasp-os/workflow-schema/format";

import { loadRelease } from "./app-releases.ts";
import { releaseFunctionsOf, usableApp } from "./apps.ts";
import type { Acting } from "./auth/identity.ts";

// What a workflow's App permissions (`permissions.apps`, GRA-1663) name,
// as each App's current version has it, for whoever saves or publishes
// the workflow: the queries and mutations it gives a stable ID.
// Publication refuses a function an App doesn't give (anymore), and the
// typed check types a call's result by what the function returns.
//
// Read as that person, through their role in the App (`usableApp`): an
// App they can't use gives them no function at all, so the document's
// check says nothing of an App they can't see but that its function
// isn't one they may name. Whether a run may call it is decided per call,
// on the workflow's own grant (workflows/app-calls.ts). Nothing here
// names a build's members: those are the document's own hints, so a build
// is the definition's alone.

/**
 * The public queries and mutations App `app`'s current version gives
 * stable IDs, by ID, as `by` may use the App: none for anyone without a
 * role in it (or nobody, a blueprint's check), an ID that isn't an App's,
 * an App with no current version, or one whose release can't be read.
 */
const callableFunctionsOf = async (
  env: Env,
  by: Acting | undefined,
  app: string
): Promise<ReadonlyMap<string, FunctionManifest>> => {
  if (by === undefined) {
    return new Map();
  }
  try {
    const { id, currentVersion } = await usableApp(env, by, app);
    if (currentVersion === null) {
      return new Map();
    }
    const release = await loadRelease(env, id, currentVersion);
    const callable = new Map<string, FunctionManifest>();
    for (const [fn, path] of await releaseFunctionsOf(env, release)) {
      const declared = Object.hasOwn(release.app.functions, path)
        ? release.app.functions[path]
        : undefined;
      if (declared?.visibility === "public" && declared.kind !== "action") {
        callable.set(fn, declared);
      }
    }
    return callable;
  } catch (error) {
    if (isExpectedError(error)) {
      return new Map();
    }
    throw error;
  }
};

/** Each App permission's callable functions, by ID, by its alias. */
export type PermittedFunctions = ReadonlyMap<
  string,
  ReadonlyMap<string, FunctionManifest>
>;

/**
 * Each App permission's callable functions, by its alias, as `by` may use
 * them: each App read once, however many aliases name it.
 */
export const permittedFunctionsOf = async (
  env: Env,
  by: Acting | undefined,
  apps: Permissions["apps"]
): Promise<PermittedFunctions> => {
  const reads = new Map<
    string,
    Promise<ReadonlyMap<string, FunctionManifest>>
  >();
  const readOf = async (app: string) => {
    const read = reads.get(app) ?? callableFunctionsOf(env, by, app);
    reads.set(app, read);
    return await read;
  };
  return new Map(
    await Promise.all(
      Object.entries(apps ?? {}).map(
        async ([alias, { app }]) => [alias, await readOf(app)] as const
      )
    )
  );
};

/** Whether `value` is a JSON object, as parsed. */
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `source`, a workflow's document as text, with each App function's path
 * hint (`permissions.apps.<alias>.functions.<id>`) as the App's current
 * version names that function, for `by`: so after a rename, the next save
 * shows, and the next build calls, the function by its new name, while
 * what is called stays its ID. The text as given when nothing changed, or
 * when it isn't a document with App permissions. When a name changed, the
 * document is written again as `JSON.stringify` writes it, two spaces
 * deep, or compact where that would take it past a definition's bound
 * (`formatLimits.bytes`): drafts are written by the chat, never kept for
 * their layout, and JSON keeps every value (a number as it reads back),
 * so only the layout of the text changes, and only on a rename.
 *
 * Only a document that passes the format's check is read for its Apps:
 * one of another shape, or past its limits (64 permissions and App
 * functions in all, one alias an App), reads none, and its save answers
 * its problems. Each App is read once, and what it read is answered
 * (`permitted`) for the save's check to read none again. Apps that
 * can't be read now rename nothing: the text is saved as given, with why
 * as `permitted`, so its check answers it unchecked without reading them
 * again, and the next save names them afresh.
 */
export const withCurrentFunctionNames = async (
  env: Env,
  by: Acting,
  source: string
): Promise<{ source: string; permitted?: PermittedFunctions | Error }> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { source };
  }
  const checked = checkWorkflow(parsed);
  const apps =
    isObject(parsed) && isObject(parsed.permissions)
      ? parsed.permissions.apps
      : undefined;
  if (!checked.ok || !isObject(apps)) {
    return { source };
  }
  let permitted: PermittedFunctions;
  try {
    permitted = await permittedFunctionsOf(
      env,
      by,
      checked.workflow.document.permissions?.apps
    );
  } catch (error) {
    return {
      source,
      permitted: error instanceof Error ? error : new Error(String(error)),
    };
  }
  let renamed = false;
  for (const [alias, permission] of Object.entries(apps)) {
    const functions = isObject(permission) ? permission.functions : undefined;
    if (!isObject(functions)) {
      continue;
    }
    for (const [id, fn] of permitted.get(alias) ?? []) {
      if (Object.hasOwn(functions, id) && functions[id] !== fn.path) {
        functions[id] = fn.path;
        renamed = true;
      }
    }
  }
  if (!renamed) {
    return { source, permitted };
  }
  const pretty = JSON.stringify(parsed, null, 2);
  return {
    source:
      new TextEncoder().encode(pretty).byteLength <= formatLimits.bytes
        ? pretty
        : JSON.stringify(parsed),
    permitted,
  };
};

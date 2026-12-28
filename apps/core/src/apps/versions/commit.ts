import {
  emptyDefinition,
  isFunctionPath,
  withExportedFunctions,
} from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { ownFiles } from "@grasp-os/runtime/host";
import { appErrors } from "@grasp-os/shared/apps";
import type { App, AppVersion } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxedWhere } from "../../audit/outbox.ts";
import type { Acting } from "../../auth/identity.ts";
import { appVersions } from "../../db/core/schema.ts";
import { isUniqueViolation } from "../../db/d1.ts";
import { storedDefinition } from "../../versions/versions.ts";
import type {
  AppVersionRow,
  StoredDefinition,
} from "../../versions/versions.ts";
import {
  toVersion,
  changeEntry,
  findApp,
  editableApp,
  archivedNow,
  versionTree,
  baseVersionOf,
  definitionToBuildOn,
  storeTree,
  hasPages,
} from "../apps.ts";
import type { Tree } from "../apps.ts";
import { withGeneratedCode } from "../definition.ts";
import { refuseAppWorkflows } from "../no-workflows.ts";
import { requireRecordableBindings } from "../workflow-bindings.ts";
import { inspectAppCode, withinBuildWait } from "./builds.ts";
import { symbolicCode } from "./inspection.ts";

// Commits an App's draft as its next version (`commitDraft`), not live yet: a
// publish makes it so (activation.ts). How a version is kept is apps/apps.ts's.
//
// Versions are linear: each commit is the latest version with its changes
// over it, as the next number. Two commits at once both try the same
// number, and the database keeps one; the other is refused as a conflict.

/** A version as it is stored: its tree (the hash of its code) and its definition. */
export interface StoredVersion extends Tree {
  definition: StoredDefinition;
}

/** A version a commit is made over, as a draft builds on it (`baseVersionOf`). */
type BaseVersion = Awaited<ReturnType<typeof baseVersionOf>>;

/**
 * The definitions a commit over `latest` carries function IDs from,
 * nearest first: `latest`'s, then that of App `app`'s current version,
 * whose IDs workflows are bound by, so a function a commit in between
 * left out comes back with its ID.
 */
const carriedDefinitions = async (
  env: Env,
  app: AppId,
  latest: BaseVersion | undefined
): Promise<AppDefinition[]> => {
  if (latest === undefined) {
    return [];
  }
  const { currentVersion } = await findApp(env, app);
  const read = [latest.definition];
  if (currentVersion !== null && currentVersion !== latest.row.version) {
    read.push(await definitionToBuildOn(env, app, currentVersion));
  }
  return read.flatMap((stored) => (stored === null ? [] : [stored.definition]));
};

/**
 * The paths of the queries and mutations `files`' server code exports,
 * as the App compiler finds them building it with the symbolic references
 * an inspection lends it (apps/versions/inspection.ts `symbolicCode`), from
 * their syntax, so code
 * that doesn't build yet (a package not approved yet) has them too;
 * undefined for a server file that doesn't parse, a build refused (a
 * bound passed, the builders busy) or one that doesn't answer within the
 * build wait: a commit never waits
 * longer on whether its code compiles, nor fails on it. A seal refuses a
 * version whose code exports one it gave no ID (apps/versions/releases.ts), so
 * the next commit gives it.
 */
const exportedPaths = async (
  env: Env,
  app: AppId,
  files: ReadonlyMap<string, string>
): Promise<string[] | undefined> => {
  try {
    // Within the build wait, as a save waits on its builds: a later
    // commit gives what this one couldn't.
    const build = await withinBuildWait(
      env,
      // Without their copy of `server/_generated/`, with the symbolic
      // references in its place, so its relative imports of them
      // resolve: the build an inspection of the same files makes
      // (apps/versions/inspection.ts `filesManifest`), cached.
      async () =>
        await inspectAppCode(
          env,
          symbolicCode(ownFiles(Object.fromEntries(files))),
          app
        )
    );
    if (build === "late" || build.functions === undefined) {
      return undefined;
    }
    // Only paths a function may have: what a definition takes.
    return build.functions.filter((path) => isFunctionPath(path));
  } catch (error) {
    // Whatever stopped the build: the commit stands, and the next one
    // gives what this one couldn't (a seal refuses a version short of
    // one, apps/versions/releases.ts).
    log.warn("app.function_ids_unbuilt", { app, ...errorFields(error) });
    return undefined;
  }
};

/**
 * Refuses a definition that gives a path another function's ID: one the
 * version it is committed over (`previous`) gives another ID, whose
 * function the code still exports there. A rename moves a function to a
 * new path; an ID moved onto a function the App has is that function
 * (`app.definition_invalid`).
 */
const requireNoFunctionTaken = (
  definition: AppDefinition,
  previous: AppDefinition | undefined,
  exported: readonly string[]
): void => {
  const held = new Map(
    (previous?.functions ?? []).map(({ id, path }) => [path, id])
  );
  const taken = definition.functions.filter(
    ({ id, path }) =>
      exported.includes(path) &&
      held.get(path) !== undefined &&
      held.get(path) !== id
  );
  if (taken.length > 0) {
    throw appErrors.create("app.definition_invalid", {
      issues: taken.map(
        ({ path }) =>
          `\`${path}\` is another function's, with an ID of its own: rename a function to a new path, and that one away first in a version of its own.`
      ),
    });
  }
};

/**
 * `definition` giving stable IDs to exactly the queries and mutations
 * `files`' server code exports (sdk's `withExportedFunctions`): each keeps
 * the ID `definition` or `previous` gives its path, a new one gets one,
 * and one gone loses its. Found as the App compiler builds the code, from
 * its syntax (the compiler's `exportedFunctionsOf`), the build cached as
 * every build is. Code that doesn't build seals nothing, so its version
 * keeps the IDs it was given, or `previous`'s, for the next commit to
 * carry on.
 */
const exportedFunctionsOf = async (
  env: Env,
  app: AppId,
  files: ReadonlyMap<string, string>,
  definition: AppDefinition,
  previous: readonly AppDefinition[]
): Promise<AppDefinition> => {
  const exported = await exportedPaths(env, app, files);
  if (exported === undefined) {
    const named = definition.functions.map(({ path }) => path);
    requireNoFunctionTaken(definition, previous[0], named);
    return withExportedFunctions(definition, previous, named);
  }
  requireNoFunctionTaken(definition, previous[0], exported);
  return withExportedFunctions(definition, previous, exported);
};

/**
 * `files` and `definition` as a version stores them, `files` changed in
 * place to hold what is generated among them (`withGeneratedCode`: the
 * config, the schema and `server/_generated/`), whatever they held,
 * before the tree is hashed: every version is written through here, so its code is
 * always its definition's (see the header). `app.too_large` if they are
 * over an App's limits.
 */
export const storedVersion = async (
  env: Env,
  app: AppId,
  files: Map<string, string>,
  definition: AppDefinition,
  /** The definitions it carries function IDs from (`carriedDefinitions`). */
  previous: readonly AppDefinition[] = []
): Promise<StoredVersion> => {
  withGeneratedCode(files, definition);
  const defined = await exportedFunctionsOf(
    env,
    app,
    files,
    definition,
    previous
  );
  return {
    ...(await versionTree(files)),
    definition: await storedDefinition(defined),
  };
};

/** Whether `stored` is exactly the version `latest`: its code and its definition. */
const sameVersion = (
  stored: StoredVersion,
  latest: BaseVersion | undefined
): boolean =>
  stored.tree === latest?.row.tree &&
  stored.definition.hash === latest.definition?.hash;

/** What a publish commits of a draft: its files and definition, over its base. */
export interface DraftCommit {
  parent: number | null;
  /**
   * The number the version takes, read as the publish began: of two
   * publishes of one draft at once, the second finds it taken.
   */
  version: number;
  files: Map<string, string>;
  /** Null for a draft of an App with no version that holds none. */
  definition: AppDefinition | null;
  /**
   * Whether it may be `parent` again, the same files and definition: a
   * version live in a format this release doesn't read, sealed again
   * (src/versions/publish.ts `PublishSteps.outdated`).
   */
  again: boolean;
}

/**
 * What committing a draft of `app` over `parent` would store
 * (`commitDraft`), worked out without committing it: its tree, and its
 * definition (`definition`, or a new App's empty one) with the function
 * IDs it carries (`storedVersion`). What a publish checks before it
 * commits (apps/versions/publish.ts).
 */
export const draftVersion = async (
  env: Env,
  app: Pick<App, "id" | "name">,
  {
    parent,
    files,
    definition,
  }: Pick<DraftCommit, "parent" | "files" | "definition">
): Promise<StoredVersion> => {
  const latest =
    parent === null ? undefined : await baseVersionOf(env, app.id, parent);
  return await storedVersion(
    env,
    app.id,
    new Map(files),
    definition ?? emptyDefinition(),
    await carriedDefinitions(env, app.id, latest)
  );
};

/**
 * Commits the App's draft (`DraftCommit`) as its next version, by
 * `by`, one of its builders publishing it (apps/versions/publish.ts): not live
 * yet, which the publish makes it. Its files were built as they were
 * checked. A version committed meanwhile takes the number:
 * `draft.conflict`; one that is its parent again, `draft.empty`, unless
 * it is to be (`again`).
 */
export const commitDraft = async (
  env: Env,
  by: Acting,
  app: unknown,
  { parent, version, files, definition, again }: DraftCommit
): Promise<AppVersion> => {
  const { id: appId } = await editableApp(env, by, app);
  const latest =
    parent === null ? undefined : await baseVersionOf(env, appId, parent);
  const carried = await carriedDefinitions(env, appId, latest);
  const committed = definition ?? emptyDefinition();
  await requireRecordableBindings(env, by, committed, carried[0] ?? null);
  const stored = await storedVersion(env, appId, files, committed, carried);
  if (!again && sameVersion(stored, latest)) {
    throw draftErrors.create("draft.empty");
  }
  const { tree, json } = stored;
  refuseAppWorkflows(files.keys());
  await storeTree(env, appId, { tree, json });
  const row: AppVersionRow = {
    appId,
    version,
    parent,
    tree,
    definition: stored.definition.text,
    definitionHash: stored.definition.hash,
    files: files.size,
    authorId: by.userId,
    createdAt: new Date(),
    pages: hasPages(files),
    label: null,
    publishedManifestHash: null,
    picture: null,
  };
  const db = drizzle(env.DB);
  let undone: unknown;
  try {
    // Taken back in the same batch should the App have been archived since
    // `editableApp` let the draft in: no version, nothing audited.
    const write = [
      db.insert(appVersions).values(row),
      db
        .delete(appVersions)
        .where(
          and(
            eq(appVersions.appId, appId),
            eq(appVersions.version, row.version),
            archivedNow(appId)
          )
        )
        .returning({ version: appVersions.version }),
      outboxedWhere(
        db,
        changeEntry(by, "app.committed", appId, {
          version: row.version,
          parent,
          tree,
          definition: row.definitionHash,
          files: row.files,
        }),
        sql`NOT ${archivedNow(appId)}`
      ),
    ] as const;
    const results: readonly unknown[] = await auditedBatch(env, db, write);
    // The delete's rows: what an archive took back.
    undone = results.at(1);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw draftErrors.create("draft.conflict");
    }
    throw error;
  }
  if (Array.isArray(undone) && undone.length > 0) {
    throw appErrors.create("app.archived");
  }
  return toVersion(row);
};

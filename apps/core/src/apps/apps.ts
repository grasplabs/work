import { isPageFile } from "@grasp-os/compiler";
import {
  definitionSources,
  emptyDefinition,
  isFunctionPath,
  withExportedFunctions,
} from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { isUnderGeneratedServerFolder, ownFiles } from "@grasp-os/runtime/host";
import { appLimits } from "@grasp-os/shared/app-limits";
import { versionErrors } from "@grasp-os/shared/app-releases";
import {
  appErrors,
  appPicturePath,
  appVersionSchema,
  fileChangesSchema,
  newAppSchema,
} from "@grasp-os/shared/apps";
import type {
  App,
  AppContents,
  AppOverview,
  AppReach,
  AppFiles,
  AppVersion,
  ViewedApp,
  FileDiff,
} from "@grasp-os/shared/apps";
import type { AuditDetailValue, AuditEntry } from "@grasp-os/shared/audit";
import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import { storedProcessOf } from "@grasp-os/shared/business-processes";
import { draftErrors } from "@grasp-os/shared/drafts";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId, BlueprintId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireBuilder, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { dataErrors } from "@grasp-os/shared/stores";
import type { MemberRole } from "@grasp-os/shared/subject-members";
import { waitUntil } from "cloudflare:workers";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  outboxedEventWhere,
  outboxedIfChanged,
  outboxedWhere,
  storedEvent,
} from "../audit/outbox.ts";
import { actingNow } from "../auth/identity.ts";
import type { Acting, Member } from "../auth/identity.ts";
import { activeMember } from "../auth/membership-sql.ts";
import { liveStoreSql } from "../data-stores/deletion.ts";
import type { SchemaIds } from "../data-stores/schema-changes.ts";
import {
  appMembers,
  appReleaseStores,
  appVersions,
  apps,
} from "../db/core/schema.ts";
import { isUniqueViolation, retriedBatch } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { versionMadeCurrent } from "../permissions/access-revocations.ts";
import { pathCollisions } from "../platform/path-collisions.ts";
import {
  findVersion,
  isOutdated,
  readAppVersion,
  readStored,
  releaseDefinitionOf,
  storedDefinition,
  versionColumns,
} from "../versions/versions.ts";
import type {
  AppVersionRow,
  StoredDefinition,
  VersionRow,
} from "../versions/versions.ts";
import {
  appRoleRead,
  appRoleReads,
  appsBuiltBy,
  appsFoundBy,
  appsReadableBy,
  requireAppRole,
  requireNotArchived,
  stillBuiltBy,
} from "./access.ts";
import type { Person } from "./access.ts";
import {
  generatedPaths,
  functionIdsOf,
  schemaIdsOf,
  withGeneratedCode,
} from "./definition.ts";
import { nextLabel, subjectEntry } from "./drafts/drafts.ts";
import type { DraftKind } from "./drafts/drafts.ts";
import { landedLive, madeLiveStatement } from "./drafts/object-drafts.ts";
import type { MadeLive } from "./drafts/object-drafts.ts";
import type { DraftState } from "./drafts/store.ts";
import { refuseAppWorkflows } from "./no-workflows.ts";
import {
  releaseInForceSql,
  releaseRevocationRead,
  releaseRevocationSql,
  requireInForce,
  requireInForceIn,
} from "./versions/release-in-force.ts";
import type { Release } from "./versions/releases.ts";
import { queuedWebhookDeliveries } from "./webhook-queue.ts";

// The App registry and each App's code. The registry and the versions are
// rows in the core database. A version is its code and its definition. Its
// files, code only, are one object in R2 (EU),
// `apps/<app>/trees/<sha256>.json`: canonical JSON by path, stored under
// its own SHA-256, which the version row names. Reading a version is one
// read, checked against the hash. Its definition, what the App is as data
// (@grasp-os/runtime's definition-types.ts: its tables, with the stable IDs its
// store matches them by, and its permissions), is no file: the row holds
// it, as its text (`definitionText`), with its SHA-256, and a migration reaches it as
// it reaches any row.
//
// A tree is only ever written under its own hash and version rows never
// change, so a version's files stay exactly as committed whatever happens
// to the App later. The tree is stored before the row that names it, so a
// row never names a missing tree. A commit refused as a conflict can leave
// its tree named by no version: rare, and one version's size at most.
//
// Versions are linear: each commit is the latest version with its changes
// over it, as the next number. Two commits at once both try the same
// number, and the database keeps one; the other is refused as a conflict.
//
// Threat model of the definition beside the tree, and how each is closed:
//
// - The definition and the code generated from it drift apart: every
//   version is written through `storedVersion`, which generates its
//   `grasp.config.ts`, `server/schema.ts` and `server/_generated/` from
//   the definition it is committed with (and the last from its server
//   modules too), whatever the files held, before the tree is hashed;
//   nothing else writes those paths (the agent's `write` refuses them,
//   definition.ts). Generation goes one way: nothing reads a
//   definition back from code. Applying a version's schema to its store
//   refuses a table or field its definition gives no ID
//   (definition.ts, `schemaIdsOf`).
// - A definition changed or swapped after it was committed: the row
//   holds its SHA-256, checked on every read (`readStored`); a
//   trigger refuses any change of either (migration 0228); the version's
//   sealed release names the hash next to the tree's (`definitionHash`),
//   and its schema is applied only by the definition of that hash
//   (apps/versions/schema.ts).
// - A row that holds no definition: the column is nullable only as it
//   was added, and every version is written with one. Read anyway, it is
//   an invalid definition (`readStored`), refused as any other is.
// - The App's draft and a version made live meanwhile both change the
//   definition: the draft keeps its own copy (apps/drafts/drafts.ts), and is
//   published only over the version it is based on while that is live
//   (src/versions/publish.ts, `publish`), else refused as a conflict.

/** An App's row as it is read: with its live version's label (`appColumns`). */
export type AppRow = typeof apps.$inferSelect & { liveLabel: string | null };

/**
 * The label of an App's live version (`app_versions.label`), joined on
 * its `current_version`: stored once, on the version. Null while none is
 * live. Written out whole, so it reads the same in a `returning`.
 */
const liveLabelSql = sql<
  string | null
>`(SELECT live.label FROM app_versions AS live WHERE live.app_id = apps.id AND live.version = apps.current_version)`;

/** An App's row as it is read (`AppRow`), to select or return. */
export const appColumns = { ...getTableColumns(apps), liveLabel: liveLabelSql };

/** A tree as a version stores it. */
const storedTreeSchema = z.record(z.string(), z.string());

/** Most versions one `listVersions` call returns. */
const versionsPerPage = 100;

const treeKey = (app: AppId, tree: string): string =>
  `apps/${app}/trees/${tree}.json`;

/** Where every picture of App `app`'s versions is kept (pictures.ts). */
export const picturesPrefix = (app: AppId): string => `apps/${app}/pictures/`;

/**
 * Where picture `picture` of `version` of App `app` is kept: one object
 * each time one is set (pictures.ts).
 */
export const pictureKey = (
  app: AppId,
  version: number,
  picture: string
): string => `${picturesPrefix(app)}${version}/${picture}`;

/** A built-in blueprint's code (blueprints.ts), stored as a version's is. */
const blueprintTreeKey = (blueprint: BlueprintId, tree: string): string =>
  `blueprints/${blueprint}/trees/${tree}.json`;

/** The files stored under `key`, checked against the hash `tree`. */
const readTreeAt = async (
  env: Env,
  key: string,
  tree: string
): Promise<Map<string, string>> => {
  const object = await env.FILES.get(key);
  const text = await object?.text();
  if (text === undefined || (await sha256Hex(text)) !== tree) {
    throw new Error(`Tree ${key} is missing or damaged`);
  }
  return new Map(Object.entries(storedTreeSchema.parse(JSON.parse(text))));
};

/** A version's files, checked against the hash that names them. */
export const readTree = async (
  env: Env,
  app: AppId,
  tree: string
): Promise<Map<string, string>> =>
  await readTreeAt(env, treeKey(app, tree), tree);

/**
 * A blueprint's files, checked against the hash that names them: a marked
 * one's are its version's, stored once under its App (versions are never
 * deleted, so neither are they); a built-in's are its own.
 */
export const blueprintFiles = async (
  env: Env,
  { id, appId, tree }: { id: BlueprintId; appId: AppId | null; tree: string }
): Promise<Map<string, string>> =>
  await readTreeAt(
    env,
    appId === null ? blueprintTreeKey(id, tree) : treeKey(appId, tree),
    tree
  );

export const toApp = (row: AppRow): App => ({
  id: appIdSchema.parse(row.id),
  name: row.name,
  description: row.description,
  owner: row.ownerId,
  responsible: row.responsibleId ?? row.ownerId,
  audience:
    row.audienceType === null || row.audienceId === null
      ? null
      : { type: row.audienceType, id: row.audienceId },
  blueprint: row.blueprint,
  currentVersion: row.currentVersion,
  liveLabel: row.liveLabel,
  archived: row.archivedAt !== null,
  link: row.link,
  process: storedProcessOf(row.process),
  createdAt: row.createdAt.toISOString(),
});

export const toVersion = (row: VersionRow): AppVersion => ({
  kind: "app",
  app: appIdSchema.parse(row.appId),
  version: row.version,
  label: row.label,
  parent: row.parent,
  tree: row.tree,
  files: row.files,
  author: row.authorId,
  createdAt: row.createdAt.toISOString(),
});

/** The audit entry of a change to `app` by `by`: identifiers only. */
export const changeEntry = (
  by: Pick<Acting, "userId" | "staff" | "actor">,
  action:
    | "app.created"
    | "app.committed"
    | "app.preview.reset"
    | "app.version.built"
    | "app.version.unfinished"
    | "app.version.picture_set"
    | "app.blueprint.marked"
    | "app.blueprint.unmarked",
  app: AppId,
  detail: Record<string, AuditDetailValue>
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: "app", id: app },
  detail,
});

/**
 * The row of App `id`, unless it was removed (removal.ts), as a
 * statement to batch with what decides who may use it.
 */
export const appRead = (db: DrizzleD1Database, id: string) =>
  db
    .select(appColumns)
    .from(apps)
    .where(and(eq(apps.id, id), isNull(apps.removedAt)))
    .limit(1);

/** App `app`'s current version, as SQL read by the statement that holds it. */
export const currentVersionSql = (app: string): SQL =>
  sql`(SELECT ${apps.currentVersion} FROM ${apps} WHERE ${apps.id} = ${app})`;

/**
 * The App `input` names, which must exist and not be removed: a removed
 * App (removal.ts) is answered as one that isn't there.
 */
export const findApp = async (env: Env, input: unknown): Promise<App> => {
  const id = appIdSchema.safeParse(input);
  const [row] = id.success ? await appRead(drizzle(env.DB), id.data) : [];
  if (!row) {
    throw appErrors.create("app.not_found");
  }
  return toApp(row);
};

/**
 * The version of App `app` that runs now: what a page's calls are
 * answered by. `version.not_sealed` while none is current.
 */
export const currentVersionOf = async (
  env: Env,
  app: AppId
): Promise<number> => {
  const { currentVersion } = await findApp(env, app);
  if (currentVersion === null) {
    throw versionErrors.create("version.not_sealed");
  }
  return currentVersion;
};

/**
 * The App `input` names and `by`'s role in it, at least `needed`
 * (access.ts), in one round trip: an App they have no role in takes
 * as many as one that isn't there.
 */
const appAndRole = async (
  env: Env,
  by: Person,
  input: unknown,
  needed: MemberRole,
  options: { managing?: boolean } = {}
): Promise<{ app: App; role: MemberRole }> => {
  const id = appIdSchema.safeParse(input);
  if (!id.success) {
    throw appErrors.create("app.not_found");
  }
  // The App, as `findApp` reads it, and what decides `by`'s role in it.
  const db = drizzle(env.DB);
  const [[row], shares, grants] = await db.batch([
    appRead(db, id.data),
    ...appRoleReads(db, by.userId, id.data),
  ]);
  if (row === undefined) {
    throw appErrors.create("app.not_found");
  }
  const app = toApp(row);
  const role = await requireAppRole(env, by, app, needed, {
    ...options,
    read: appRoleRead(shares, grants),
  });
  return { app, role };
};

/**
 * The App `input` names, for `by` with at least `needed` in it
 * (access.ts).
 */
export const appFor = async (
  env: Env,
  by: Person,
  input: unknown,
  needed: MemberRole,
  /** For what manages the App without reading its data (`requireAppRole`). */
  options?: { managing?: boolean }
): Promise<App> => {
  const { app } = await appAndRole(env, by, input, needed, options);
  return app;
};

/**
 * The App `input` names, for `by` with at least `needed` in it, to use:
 * open its pages, call it or start its runs. An archived App is
 * refused (`app.archived`), its builders' too (access.ts).
 */
export const usableApp = async (
  env: Env,
  by: Person,
  input: unknown,
  needed: MemberRole = "user"
): Promise<App> => {
  const app = await appFor(env, by, input, needed);
  requireNotArchived(app);
  return app;
};

/**
 * The App `input` names, for one of its builders to change: its code, its
 * versions, whom it is shared with, its bindings, its builds. An archived
 * App is read-only (`app.archived`), until a builder restores it.
 */
export const editableApp = async (
  env: Env,
  by: Person,
  input: unknown,
  /** For what manages the App without reading its data (`requireAppRole`). */
  options: { managing?: boolean } = {}
): Promise<App> => {
  const app = await appFor(env, by, input, "builder", options);
  requireNotArchived(app);
  return app;
};

/**
 * The App `app`, after a write that held `stillBuiltBy` changed nothing:
 * refuses, as any call does, once `by` no longer builds it, by their role,
 * teams and shares now.
 */
export const stillBuiltApp = async (
  env: Env,
  by: Member,
  app: AppId
): Promise<App> =>
  await appFor(env, await actingNow(env, by), app, "builder", {
    managing: true,
  });

/**
 * That App `app` is archived when the statement runs, as SQL: for a write
 * an earlier `editableApp` let in, so an archive committed since stops it
 * (status.ts).
 */
export const archivedNow = (app: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${apps} WHERE ${apps.id} = ${app} AND ${apps.archivedAt} IS NOT NULL)`;

/**
 * That `by` may still change App `app` (a builder of it, not archived),
 * as SQL: held in the statement that writes, so a change of either since
 * they were let in refuses it.
 */
export const stillEditableSql = (
  env: Pick<Env, "SIGN_IN">,
  app: AppId,
  by: Pick<Person, "userId">
): SQL => sql`NOT ${archivedNow(app)} AND ${stillBuiltBy(env, by, app)}`;

/** The number of an App's latest version; null while it has none. */
export const latestVersion = async (
  env: Env,
  app: AppId
): Promise<number | null> => {
  const row = await drizzle(env.DB)
    .select({ version: appVersions.version })
    .from(appVersions)
    .where(eq(appVersions.appId, app))
    .orderBy(desc(appVersions.version))
    .limit(1)
    .get();
  return row?.version ?? null;
};

/** The number an App's next version takes: past every version it has. */
export const nextVersion = async (env: Env, app: AppId): Promise<number> =>
  ((await latestVersion(env, app)) ?? 0) + 1;

interface Size {
  files: number;
  /** Characters in all files together. */
  length: number;
}

/**
 * `files`' size against an App's limits: what Grasp generates under
 * `server/_generated/` (definition.ts) apart, so an App at its limits
 * can still be written, whatever its references take.
 */
const sizeOf = (files: ReadonlyMap<string, string>): Size => {
  let count = 0;
  let length = 0;
  for (const [path, content] of files) {
    if (!isUnderGeneratedServerFolder(path)) {
      count += 1;
      length += content.length;
    }
  }
  return { files: count, length };
};

/** An App's latest version, if it has one, and its files. */
const latestFiles = async (env: Env, app: AppId) => {
  const latest = await drizzle(env.DB)
    .select()
    .from(appVersions)
    .where(eq(appVersions.appId, app))
    .orderBy(desc(appVersions.version))
    .limit(1)
    .get();
  const files = latest
    ? await readTree(env, app, latest.tree)
    : new Map<string, string>();
  return { latest, files };
};

/**
 * `app.invalid` if two paths can't both exist on a disk
 * (`pathCollisions`): only collisions with a path this write `added`
 * count, as with the limits, so an App whose files already collide can
 * still be changed, and fixed.
 */
const checkPaths = (
  paths: Iterable<string>,
  added: ReadonlySet<string>
): void => {
  const issues = pathCollisions(paths, added);
  if (issues.length > 0) {
    throw appErrors.create("app.invalid", { issues });
  }
};

/**
 * `app.too_large` if `files` are over an App's limits. With `before`, a
 * draft's size before a write, only if they also grew: a draft that is
 * over them (from before they were lowered) can still shrink. A version
 * is always within them, so it always fits a build.
 */
const checkLimits = (
  files: ReadonlyMap<string, string>,
  before?: Size
): void => {
  const after = sizeOf(files);
  const over =
    after.files > appLimits.files || after.length > appLimits.totalLength;
  const grows =
    before === undefined ||
    after.files > before.files ||
    after.length > before.length;
  if (over && grows) {
    throw appErrors.create("app.too_large", {
      files: after.files,
      maxFiles: appLimits.files,
      length: after.length,
      maxLength: appLimits.totalLength,
    });
  }
};

/** A version's files as stored: canonical JSON, and its SHA-256. */
interface Tree {
  tree: string;
  json: string;
}

/**
 * `files` as a version's tree, or `app.too_large` if they are over an
 * App's limits: a version always fits them.
 */
export const versionTree = async (
  files: ReadonlyMap<string, string>
): Promise<Tree> => {
  checkLimits(files);
  const json = canonicalJson(Object.fromEntries(files));
  return { tree: await sha256Hex(json), json };
};

/**
 * Version `version` of App `app` as a draft and the commit of it build on
 * it (its base, its parent, the version live): its row, and its
 * definition (`readAppVersion`), none for one an earlier Grasp stored
 * (versions/versions.ts, `version.outdated`). Such a version's draft starts its
 * definition anew, as an App's first draft does, and publishing it
 * replaces the version: nothing else would let its builders go on.
 */
const baseVersionOf = async (
  env: Env,
  app: AppId,
  version: number
): Promise<{ row: VersionRow; definition: StoredDefinition | null }> => {
  try {
    return await readAppVersion(env, app, version);
  } catch (error) {
    if (isOutdated(error)) {
      return { row: await findVersion(env, app, version), definition: null };
    }
    throw error;
  }
};

/**
 * The definition of version `version` of App `app` a draft builds on
 * (`baseVersionOf`): none for no version.
 */
export const definitionToBuildOn = async (
  env: Env,
  app: AppId,
  version: number | null
): Promise<StoredDefinition | null> => {
  if (version === null) {
    return null;
  }
  const { definition } = await baseVersionOf(env, app, version);
  return definition;
};

/**
 * The stable IDs `release`'s schema is applied by (definition.ts,
 * `schemaIdsOf`): its version's definition's, only while that is the
 * definition the release was sealed with (versions/versions.ts
 * `releaseDefinitionOf`).
 */
export const releaseIdsOf = async (
  env: Env,
  release: Pick<Release, "manifest" | "app">
): Promise<SchemaIds> =>
  schemaIdsOf(await releaseDefinitionOf(env, release), release.app.schema);

/**
 * The paths of the functions `release` serves by stable ID
 * (definition.ts, `functionIdsOf`): its version's definition's, only
 * while that is the definition the release was sealed with, as
 * `releaseIdsOf` reads it.
 */
export const releaseFunctionsOf = async (
  env: Env,
  release: Pick<Release, "manifest" | "app">
): Promise<ReadonlyMap<string, string>> =>
  functionIdsOf(await releaseDefinitionOf(env, release), release.app);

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
  // Imported here, not at the top: builds reach back into this module.
  const [{ inspectAppCode, withinBuildWait }, { symbolicCode }] =
    await Promise.all([
      import("./versions/builds.ts"),
      import("./versions/inspection.ts"),
    ]);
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

/** Stores a tree under its hash, before any version row names it. */
export const storeTree = async (
  env: Env,
  app: AppId,
  { tree, json }: Tree
): Promise<void> => {
  // R2 checks the upload against its hash, so what's stored is what's named.
  await env.FILES.put(treeKey(app, tree), json, { sha256: tree });
};

/** Stores a blueprint's tree under its hash, before its row names it. */
export const storeBlueprintTree = async (
  env: Env,
  blueprint: BlueprintId,
  { tree, json }: Tree
): Promise<void> => {
  await env.FILES.put(blueprintTreeKey(blueprint, tree), json, {
    sha256: tree,
  });
};

/**
 * Deletes every tree stored for `blueprint` but `kept`, the one its row
 * names: the trees of its earlier releases, which nothing reads once the
 * row has moved on (Apps created from it hold their own copies). Without
 * `kept`, every one: a built-in the release no longer ships.
 */
export const deleteOtherBlueprintTrees = async (
  env: Env,
  blueprint: BlueprintId,
  kept?: string
): Promise<void> => {
  const keptKey =
    kept === undefined ? undefined : blueprintTreeKey(blueprint, kept);
  const prefix = `blueprints/${blueprint}/trees/`;
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- one page at a time
    const listed: R2Objects = await env.FILES.list({ prefix, cursor });
    const others = listed.objects
      .map(({ key }) => key)
      .filter((key) => key !== keptKey);
    if (others.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await env.FILES.delete(others);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor !== undefined);
};

/** The files of one of an App's versions. For the runtime and the compiler. */
export const versionFiles = async (
  env: Env,
  app: AppId,
  version: unknown
): Promise<AppFiles> => {
  const row = await findVersion(env, app, version);
  return Object.fromEntries(await readTree(env, app, row.tree));
};

/** Creates an App, with no versions yet. */
export const createApp = async (
  env: Env,
  by: Acting,
  input: unknown,
  /** Admits the write, called right before it is committed: throws to refuse it. */
  admit?: () => Promise<void>,
  /** Its ID, where one was kept for it before (chat/binding.ts `parts`). */
  id: string = crypto.randomUUID()
): Promise<App> => {
  requireBuilder(by);
  const { name, description, blueprint } = appErrors.parse(
    "app.invalid",
    newAppSchema,
    input
  );
  const row: typeof apps.$inferSelect = {
    id,
    name,
    description,
    ownerId: by.userId,
    responsibleId: null,
    audienceType: null,
    audienceId: null,
    process: null,
    blueprint: blueprint ?? null,
    currentVersion: null,
    archivedAt: null,
    archivedBy: null,
    createdAt: new Date(),
    link: null,
    removedAt: null,
    removedBy: null,
    draftGeneration: 0,
    draftFromRevision: null,
    draftMadeLiveBy: null,
    draftErasedAt: null,
    draftEraseTriedAt: null,
    guestSharedAt: null,
  };
  const app = toApp({ ...row, liveLabel: null });
  const db = drizzle(env.DB);
  // Admitted last, with nothing slow left before the write.
  await admit?.();
  const [created] = await auditedBatch(env, db, [
    insertWhere(
      db,
      apps,
      row,
      activeMember(env, by.userId, ["builder", "admin"])
    ).returning({ id: apps.id }),
    outboxedIfChanged(
      db,
      changeEntry(by, "app.created", app.id, { blueprint: row.blueprint })
    ),
  ]);
  if (created.length === 0) {
    // Their role taken away since their session was read.
    throw roleErrors.create("role.forbidden");
  }
  return app;
};

/**
 * The Apps `by` has a role in (access.ts), oldest first, each with that role
 * (`appsBuiltBy` decides the builders, as `requireAppRole` does for one).
 */
export const listApps = async (env: Env, by: Member): Promise<ViewedApp[]> => {
  const rows = await drizzle(env.DB)
    .select(appColumns)
    .from(apps)
    .where(appsFoundBy(env, by))
    .orderBy(asc(apps.createdAt), asc(apps.id));
  const found = rows.map(toApp);
  const builds = await appsBuiltBy(
    env,
    by,
    found.map(({ id }) => id)
  );
  return found.map((app) => ({
    ...app,
    role: builds.has(app.id) ? "builder" : "user",
  }));
};

/** The App `app` names, for anyone with a role in it, with that role. */
export const getApp = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<ViewedApp> => {
  const { app, role } = await appAndRole(env, by, input, "user");
  return { ...app, role };
};

/** Whether an App's files have pages: file routes under `src/routes/`. */
export const hasPages = (files: ReadonlyMap<string, string>): boolean =>
  [...files.keys()].some((path) => isPageFile(path));

/**
 * Whether an App's current version has pages, from its row
 * (`app_versions.pages`), as `listAppOverviews` reads it: no files are read.
 */
export const appContents = async (
  env: Env,
  by: Person,
  app: unknown
): Promise<AppContents> => {
  const { id, currentVersion } = await appFor(env, by, app, "user");
  if (currentVersion === null) {
    return { version: null, pages: false };
  }
  const [row] = await drizzle(env.DB)
    .select({ pages: appVersions.pages })
    .from(appVersions)
    .where(
      and(eq(appVersions.appId, id), eq(appVersions.version, currentVersion))
    );
  return { version: currentVersion, pages: row?.pages ?? false };
};

/** How `by` reaches `app`, given whether it is shared with them by name. */
const reachOf = (app: App, by: Person, named: boolean): AppReach => {
  if (app.owner === by.userId || app.responsible === by.userId) {
    return "mine";
  }
  return named ? "shared" : "company";
};

/**
 * The Apps `by` has a role in, as `listApps` gives them, each with what
 * `appContents` says of it, how `by` reaches it and where its current
 * version's picture is read: one query, from its current version's row
 * (`app_versions.pages`, `app_versions.picture`), so no files are read.
 */
export const listAppOverviews = async (
  env: Env,
  by: Member
): Promise<AppOverview[]> => {
  const db = drizzle(env.DB);
  const rows = await db
    .select({
      app: apps,
      liveLabel: appVersions.label,
      pages: appVersions.pages,
      picture: appVersions.picture,
      // Shared with them by name: a row of their own, not a team's they
      // are in.
      named: exists(
        db
          .select({ one: sql`1` })
          .from(appMembers)
          .where(
            and(
              eq(appMembers.appId, apps.id),
              eq(appMembers.memberType, "person"),
              eq(appMembers.memberId, by.userId)
            )
          )
      ).mapWith(Boolean),
    })
    .from(apps)
    .leftJoin(
      appVersions,
      and(
        eq(appVersions.appId, apps.id),
        eq(appVersions.version, apps.currentVersion)
      )
    )
    .where(appsFoundBy(env, by))
    .orderBy(asc(apps.createdAt), asc(apps.id));
  const found = rows.map((row) => ({
    ...row,
    app: toApp({ ...row.app, liveLabel: row.liveLabel }),
  }));
  const builds = await appsBuiltBy(
    env,
    by,
    found.map(({ app }) => app.id)
  );
  // A picture shows what the App showed: only to whoever may read what it
  // read, as its route asks (pictures.ts). Asked only of those with one.
  const readable = await appsReadableBy(
    env,
    by,
    found.filter(({ picture }) => picture !== null).map(({ app }) => app.id)
  );
  return found.map(({ app, pages, picture, named }) => ({
    app: { ...app, role: builds.has(app.id) ? "builder" : "user" },
    // None without a current version, whose row the join doesn't find.
    contents: {
      version: app.currentVersion,
      pages: pages ?? false,
    },
    reach: reachOf(app, by, named),
    picture:
      picture === null || app.currentVersion === null || !readable.has(app.id)
        ? null
        : appPicturePath(app.id, app.currentVersion, picture),
  }));
};

/** An App's files at `version`, or at its latest version without one. */
export const readFiles = async (
  env: Env,
  by: Member,
  app: unknown,
  version?: unknown
): Promise<AppFiles> => {
  const { id: appId } = await appFor(env, by, app, "builder");
  if (version !== undefined) {
    return await versionFiles(env, appId, version);
  }
  const { files } = await latestFiles(env, appId);
  return Object.fromEntries(files);
};

/**
 * Applies changes (`FileChanges`: new content by path, or null to delete a
 * file) to an App's `files`, its latest version's or its draft's, in the
 * App's `AppPreview` (apps/drafts/drafts.ts), with the config and schema
 * `definition` generates, refused as a whole when they would be over the App's
 * limits, or hold paths that can't both exist. The changes, checked.
 */
export const applyChanges = (
  files: Map<string, string>,
  input: unknown,
  /** The definition the files are of: their config and schema are its. */
  definition: AppDefinition
): [string, string | null][] => {
  const changes = Object.entries(
    appErrors.parse("app.invalid", fileChangesSchema, input)
  );
  const before = sizeOf(files);
  const added = new Set(
    changes.flatMap(([path, content]) =>
      content === null || files.has(path) ? [] : [path]
    )
  );
  for (const [path, content] of changes) {
    if (content === null) {
      files.delete(path);
    } else {
      files.set(path, content);
    }
  }
  // What is generated (the config, the schema and `server/_generated/`)
  // as the definition and the changed code generate it, whatever the
  // changes held of it, before the App's limits are checked.
  // Answered as changes too, so a draft saves the files it was checked
  // with.
  const submitted = new Map(
    [...generatedPaths].map((path) => [path, files.get(path)])
  );
  // The App's limits first, which `server/_generated/` doesn't count
  // toward: nothing past them is read for what it declares.
  const sources = definitionSources(definition);
  for (const [path, source] of Object.entries(sources)) {
    files.set(path, source);
  }
  checkLimits(files, before);
  withGeneratedCode(files, definition, sources);
  checkPaths(files.keys(), added);
  const generated = [...generatedPaths].flatMap((path): [string, string][] => {
    const content = files.get(path);
    return content === undefined || content === submitted.get(path)
      ? []
      : [[path, content]];
  });
  return [
    ...changes.filter(
      ([path]) => !generated.some(([changed]) => changed === path)
    ),
    ...generated,
  ];
};

/**
 * A draft's definition (`readStored`): its own, else its base version's;
 * null for a draft of an App with no version that hasn't written yet.
 */
export const draftDefinition = async (
  env: Env,
  app: AppId,
  { base, definition }: Pick<DraftState, "base" | "definition">
): Promise<StoredDefinition | null> => {
  if (definition !== null) {
    return await readStored({ definition });
  }
  return await definitionToBuildOn(env, app, base);
};

/**
 * `held`, the definition of `draft` (`draftDefinition`), as the draft
 * gives it to review, to change and to publish: one it holds of its base
 * starts with none of its base's answers, as an answer belongs to the
 * version it is committed with (the store's plan of the move from the
 * version people use asks again for any it still needs).
 */
export const draftOwnDefinition = (
  draft: Pick<DraftState, "definition">,
  held: AppDefinition
): AppDefinition =>
  draft.definition === null ? { ...held, answers: [] } : held;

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
  // Imported here, not at the top: bindings reach back into this module.
  const { requireRecordableBindings } = await import("./workflow-bindings.ts");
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

/** An App's versions, newest first, a page at a time. */
export const listVersions = async (
  env: Env,
  by: Member,
  app: unknown,
  before?: unknown
): Promise<AppVersion[]> => {
  const { id } = await appFor(env, by, app, "builder");
  const until =
    before === undefined
      ? undefined
      : appErrors.parse("app.invalid", appVersionSchema, before);
  const rows = await drizzle(env.DB)
    .select(versionColumns)
    .from(appVersions)
    .where(
      and(
        eq(appVersions.appId, id),
        until === undefined ? undefined : lt(appVersions.version, until)
      )
    )
    .orderBy(desc(appVersions.version))
    .limit(versionsPerPage);
  return rows.map(toVersion);
};

export const getVersion = async (
  env: Env,
  by: Member,
  app: unknown,
  version: unknown
): Promise<AppVersion> => {
  const { id: appId } = await appFor(env, by, app, "builder");
  return toVersion(await findVersion(env, appId, version));
};

/** How the files `after` differ from `before`, by path. */
export const diffFiles = (
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>
): FileDiff[] => {
  const paths = [...new Set([...before.keys(), ...after.keys()])].toSorted();
  return paths.flatMap((path): FileDiff[] => {
    const old = before.get(path);
    const now = after.get(path);
    if (old === undefined) {
      return now === undefined ? [] : [{ path, change: "added", after: now }];
    }
    if (now === undefined) {
      return [{ path, change: "deleted", before: old }];
    }
    return old === now
      ? []
      : [{ path, change: "modified", before: old, after: now }];
  });
};

/**
 * Holds while `version` of `app` has a sealed release in force
 * (apps/versions/release-in-force.ts), and whose bound store, if any,
 * is neither deleted nor being deleted (data-stores/data-stores.ts), as the
 * statement runs: a deletion marks the store closing first, in a statement of
 * its own that requires no current version to bind it, so of a deletion and
 * an activation of a version bound to the store, one wins.
 */
const runnableReleaseSql = (app: AppId, version: number) =>
  sql`${releaseInForceSql(app, version)}
    AND NOT EXISTS (SELECT 1 FROM app_release_stores AS bound
      WHERE bound.app_id = ${app} AND bound.version = ${version}
        AND NOT ${liveStoreSql(sql`bound.store_id`, Date.now())})`;

/**
 * Refuses `version` of `app` once its release is out of force
 * (`requireInForceIn`: an admin revoked it, or a package graph of it was
 * revoked as malware): what it holds is never restored to be shared
 * again. A version never sealed has no release to be out of force.
 */
export const requireReleaseInForce = async (
  env: Env,
  app: AppId,
  version: number
): Promise<void> => {
  const standing = await releaseRevocationRead(drizzle(env.DB), app, version);
  if (standing.length > 0) {
    requireInForceIn(standing);
  }
};

/**
 * Whether a version of `app` whose release an admin revoked holds exactly
 * `tree` and `definitionHash` (SQL, or values), its files and its
 * definition alike, as SQL.
 */
const revokedContentSql = (
  app: AppId,
  { tree, definitionHash }: { tree: SQL; definitionHash: SQL }
) =>
  sql`EXISTS (SELECT 1 FROM app_versions AS revoked
    JOIN sdk_release_manifests AS manifest
      ON manifest.app_id = revoked.app_id
      AND manifest.version = revoked.version
    WHERE revoked.app_id = ${app}
      AND revoked.tree = ${tree}
      AND revoked.definition_hash IS ${definitionHash}
      AND ${releaseRevocationSql(sql.raw("manifest"))} = 'version')`;

/**
 * That `version` of `app` doesn't hold exactly what a version whose
 * release an admin revoked holds (`revokedContentSql`), as SQL: held in
 * the statement that makes the version live, so a revocation landing at
 * any time before refuses it.
 */
const contentUnrevokedSql = (app: AppId, version: number) =>
  sql`NOT EXISTS (SELECT 1 FROM app_versions AS this
    WHERE this.app_id = ${app} AND this.version = ${version}
      AND ${revokedContentSql(app, {
        tree: sql`this.tree`,
        definitionHash: sql`this.definition_hash`,
      })})`;

/**
 * Refuses content, `tree` and `definitionHash`, that is exactly what a
 * version of `app` whose release an admin revoked holds, its files and
 * its definition alike (`version.content_revoked`): the exact revoked
 * code isn't published again as a new version, from a checkpoint or a
 * version restored. Code changed in the least is another version's: a
 * guard against bringing the same back by accident, not a review of it.
 * Checked for a draft before it is committed (apps/versions/publish.ts), and
 * for a version before its build (`requireVersionContentUnrevoked`); held again
 * as it goes live (`contentUnrevokedSql`).
 */
export const requireDraftContentUnrevoked = async (
  env: Env,
  app: AppId,
  { tree, definitionHash }: { tree: string; definitionHash: string | null }
): Promise<void> => {
  const row = await drizzle(env.DB).get<{ revoked: number }>(
    sql`SELECT ${revokedContentSql(app, {
      tree: sql`${tree}`,
      definitionHash: sql`${definitionHash}`,
    })} AS revoked`
  );
  if (row?.revoked === 1) {
    throw versionErrors.create("version.content_revoked");
  }
};

/**
 * Refuses `version` of `app` when it holds exactly what a version whose
 * release an admin revoked holds (`requireDraftContentUnrevoked`): checked
 * before its build for a clear refusal, and as a version is restored.
 */
export const requireVersionContentUnrevoked = async (
  env: Env,
  app: AppId,
  version: number
): Promise<void> => {
  await findVersion(env, app, version);
  const row = await drizzle(env.DB).get<{ unrevoked: number }>(
    sql`SELECT ${contentUnrevokedSql(app, version)} AS unrevoked`
  );
  if (row?.unrevoked !== 1) {
    throw versionErrors.create("version.content_revoked");
  }
};

/**
 * Refuses `version` of `app` unless it has a sealed release in force
 * (`requireInForce`), on a store that isn't deleted:
 * `data.store_unavailable`.
 */
const requireRunnableRelease = async (
  env: Env,
  app: AppId,
  version: number
): Promise<void> => {
  await requireInForce(env, app, version);
  const goneStore = await drizzle(env.DB)
    .select({ store: appReleaseStores.storeId })
    .from(appReleaseStores)
    .where(
      and(
        eq(appReleaseStores.appId, app),
        eq(appReleaseStores.version, version),
        sql`NOT ${liveStoreSql(sql`${appReleaseStores.storeId}`, Date.now())}`
      )
    )
    .get();
  if (goneStore !== undefined) {
    throw dataErrors.create("data.store_unavailable");
  }
};

/**
 * Holds while `version` of `app` is published (apps/versions/publish.ts), as
 * the statement runs: it passed publishing, and the release it tested, by its
 * manifest's hash, is still stored. A release deleted, by whatever
 * release of core, or sealed again, is published again before it runs.
 * The database's own trigger, `apps_current_published`, asks exactly
 * the same (migration 0345).
 */
export const publishedSql = (app: AppId, version: number) =>
  sql`EXISTS (SELECT 1 FROM app_versions AS published
    WHERE published.app_id = ${app} AND published.version = ${version}
      AND EXISTS (SELECT 1 FROM sdk_release_manifests AS tested
        WHERE tested.app_id = published.app_id
          AND tested.version = published.version
          AND tested.manifest_hash = published.published_manifest_hash))`;

/** Whether `version` of `app` is published now (`publishedSql`). */
export const isPublished = async (
  env: Env,
  app: AppId,
  version: number
): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ published: number }>(
    sql`SELECT (${publishedSql(app, version)}) AS published`
  );
  return row?.published === 1;
};

/**
 * What making `version` of `app` live over `previous` tells besides,
 * with the change (the audit event `eventId`) or not at all: its first
 * live version opens the App to the people it is shared with, which its
 * webhooks are told.
 */
const firstLive = (
  db: ReturnType<typeof drizzle<Record<string, never>, D1Database>>,
  {
    app,
    version,
    previous,
  }: { app: AppId; version: number; previous: number | null },
  eventId: string
) =>
  previous === null
    ? queuedWebhookDeliveries(
        db,
        {
          app,
          event: "published",
          dedupe: `published:${eventId}`,
          version,
        },
        storedEvent(eventId)
      )
    : [];

/** Whether a switch binds or unbinds anything (workflow-bindings.ts). */
const rebound = ({
  changes,
  removals,
}: {
  readonly changes: readonly unknown[];
  readonly removals: readonly unknown[];
}): boolean => changes.length > 0 || removals.length > 0;

/**
 * Makes a published version the one that runs, live (apps/versions/publish.ts):
 * the App's draft just published, or the version an App made from a
 * blueprint has before it ever went live. Only over `basedOn`, the version current when its publish began
 * (null for none), and only while the version is still published and
 * whoever publishes still builds the App, in the statement that makes it
 * current: they may have been let in long before, as building and testing
 * takes minutes, so their role and teams are read again first (`actingNow`). A
 * version runs only from its release, read back from storage here first, every
 * byte checked, so a publish never switches to bytes changed since they were
 * sealed. Its tests ran as it was published, never again here. It takes its
 * label (`nextLabel`) as it goes live, in the batch that makes it live, and one
 * that was live before is refused (`draft.invalid`): a version goes live once.
 * Its first live version opens the App to everyone it is shared with. That
 * batch records `made`, who made it live and from which revision of the draft
 * (apps/drafts/object-drafts.ts, `madeLiveStatement`), audited as
 * `version.published`; one whose answer was lost is answered as live once it
 * landed (`landedLive`). What an admin granted the App stays granted, whichever
 * version runs: only new access waits for an admin, asked for as the version
 * declares it.
 */
export const activateVersion = async (
  env: Env,
  publisher: Identity,
  app: unknown,
  version: unknown,
  basedOn: number | null,
  made: MadeLive | null
): Promise<App> => {
  const by = await actingNow(env, publisher);
  const found = await appFor(env, by, app, "builder");
  const appId = found.id;
  const row = await findVersion(env, appId, version);
  const { version: number } = row;
  if (found.currentVersion === number) {
    return found;
  }
  // A version goes live once, as it is published: one live before never
  // again, as nothing but a publish makes a version live.
  if (row.label !== null) {
    throw draftErrors.create("draft.invalid");
  }
  // Published over the version current then: any other since is a change
  // its publish never saw.
  if (found.currentVersion !== basedOn) {
    throw draftErrors.create("draft.conflict");
  }
  if (!(await isPublished(env, appId, number))) {
    throw versionErrors.create("version.unpublished");
  }
  // Nothing makes a version current unsealed or revoked: checked here for
  // a clear refusal, and again as the version is made current, so neither
  // a revocation nor the retention sweep's deletion lands in between.
  await requireRunnableRelease(env, appId, number);
  await requireVersionContentUnrevoked(env, appId, number);
  // Imported here, not at the top: releases reach back into this module.
  const { readBackRelease } = await import("./versions/releases.ts");
  const { applyVersionSchema, unfinishedPublish } =
    await import("./versions/schema.ts");
  const { boundFunctionsServedSql, requireBoundFunctionsServed } =
    await import("./function-bindings.ts");
  const {
    bindableSql,
    bindingChangeStatements,
    tellBindingChanged,
    versionBindingChanges,
  } = await import("./workflow-bindings.ts");
  const release = await readBackRelease(env, appId, number);
  const previous = found.currentVersion;
  // No workflow bound to one of the App's functions loses it, or finds it
  // changed so its calls no longer fit (function-bindings.ts).
  const functionIds = await releaseFunctionsOf(env, release);
  const served = await requireBoundFunctionsServed(
    env,
    appId,
    previous,
    release,
    functionIds
  );
  // What the version binds of its workflows, as its release sealed it,
  // checked now and bound in the same batch (workflow-bindings.ts).
  const bindingsOf = async () =>
    await versionBindingChanges(env, await actingNow(env, by), found, release);
  // Last before the batch, after every gate above, so no refused gate
  // leaves the store changed: the version's schema applied to its store,
  // its migrations with it, all or nothing (apps/versions/schema.ts). The store
  // and D1 share no transaction: the store's state is read first, D1's current
  // version after it (still `previous`, or `draft.conflict`), and the store
  // takes the schema only over the state read, so of two publishes at once
  // one goes on, whatever their hashes and however long a migration ran;
  // the batch is retried here if it fails, and a version found current
  // after all is answered as such. A batch that doesn't make it current
  // puts the current version's schema back, or clears a first publish's,
  // or, where it can't, says so (`unfinishedPublish`).
  const applied = await applyVersionSchema(env, by, release, previous, {
    // Whether they still build the App is asked here alone: once the store
    // has changed, the batch below holds it, so a source of the App's that
    // can't be read just then leaves no publish unfinished.
    admit: async () => {
      await editableApp(env, await actingNow(env, by), appId);
      await bindingsOf();
    },
  });
  // Again, as roles may have changed while its schema applied.
  let rebinding: Awaited<ReturnType<typeof bindingsOf>>;
  try {
    rebinding = await bindingsOf();
  } catch (error) {
    if (applied !== null) {
      await unfinishedPublish(env, by, appId, number, applied.appliedAt);
    }
    throw error;
  }
  // Its label, taken only by the batch below that makes it live.
  const label = await nextLabel(env, { kind: "app", id: appId }, new Date());
  const event = createAuditEvent(
    subjectEntry(
      by,
      "version.published",
      { kind: "app", id: appId },
      {
        version: number,
        label,
        previous,
        // What its schema did to the store, counted; each change by name is
        // the store's own entry (data-stores/host.ts, `app.data.*`).
        ...(applied === null
          ? {}
          : {
              schemaHash: applied.schemaHash,
              schemaChanged: applied.changed,
              tablesRenamed: applied.changes.renamedTables.length,
              fieldsRenamed: applied.changes.renamedFields.length,
              tablesMigrated: applied.changes.migratedTables.length,
              tablesKept: applied.changes.keptTables.length,
              fieldsKept: applied.changes.keptFields.length,
              fieldsFilled: applied.changes.filledFields.length,
              recordsRewritten: applied.records,
            }),
      }
    ),
    "core"
  );
  const db = drizzle(env.DB);
  // Only over the current version read above, so the event's `previous`
  // is the version this replaced. The event is stored only if this batch
  // made it current, and what follows it only then.
  const batch = async () =>
    await retriedBatch(
      async () =>
        await auditedBatch(env, db, [
          db
            .update(apps)
            .set({ currentVersion: number })
            .where(
              and(
                eq(apps.id, appId),
                sql`${apps.currentVersion} IS ${previous}`,
                // Archived since `editableApp` let it in: read-only now,
                // and only by one who still builds it.
                stillEditableSql(env, appId, by),
                runnableReleaseSql(appId, number),
                // What a release revoked since its build held, too.
                contentUnrevokedSql(appId, number),
                publishedSql(appId, number),
                // Never live before: the label taken below is its own.
                sql`(SELECT ${appVersions.label} FROM ${appVersions} WHERE ${appVersions.appId} = ${appId} AND ${appVersions.version} = ${number}) IS NULL`,
                // A workflow granted a function since it was checked.
                boundFunctionsServedSql(appId, served),
                // A workflow it binds deleted, or made live at another
                // version, since it was checked.
                bindableSql(appId, rebinding)
              )
            )
            .returning(),
          outboxedEventWhere(db, event, sql`changes() > 0`),
          db
            .update(appVersions)
            .set({ label })
            .where(
              and(
                eq(appVersions.appId, appId),
                eq(appVersions.version, number),
                isNull(appVersions.label),
                storedEvent(event.id)
              )
            ),
          ...(made === null
            ? []
            : [
                madeLiveStatement(env, "app", appId, {
                  version: number,
                  made,
                  live: storedEvent(event.id),
                }),
              ]),
          // Its workflows bound with it, or not at all.
          ...bindingChangeStatements(
            env,
            by,
            { app: appId, appVersion: number, switchId: event.id },
            rebinding,
            storedEvent(event.id)
          ),
          // Its webhooks told of the version, with the change or not at all.
          ...queuedWebhookDeliveries(
            db,
            {
              app: appId,
              event: "changed",
              dedupe: `changed:${event.id}`,
              version: number,
            },
            storedEvent(event.id)
          ),
          ...firstLive(db, { app: appId, version: number, previous }, event.id),
        ])
    );
  const [[changed]] = await batch().catch(async (error: unknown) => {
    if (applied !== null) {
      await unfinishedPublish(env, by, appId, number, applied.appliedAt);
    }
    throw error;
  });
  if (!changed) {
    // Only this call's batch stores its event, and only if it made the
    // version current: an earlier try committed and its answer was lost
    // when its event is found, or, once the outbox drained it, the
    // version is current with this publish's revision (`landedLive`), as
    // a workflow's is. Read as it is now, archived since or not. The
    // version current by someone else's hand (or over changed triggers)
    // is a conflict, even if it is this version.
    if (
      await landedLive(env, "app", appId, {
        version: number,
        made,
        eventId: event.id,
      })
    ) {
      // The try whose answer was lost may have told no page either.
      if (rebound(rebinding)) {
        waitUntil(tellBindingChanged(env, appId));
      }
      waitUntil(versionMadeCurrent(env, appId));
      const [current, recorded] = await Promise.all([
        findApp(env, appId),
        db
          .select({ label: appVersions.label })
          .from(appVersions)
          .where(
            and(eq(appVersions.appId, appId), eq(appVersions.version, number))
          )
          .get(),
      ]);
      // Carry this version's own label even if a newer version went live
      // before the outbox drained.
      return { ...current, liveLabel: recorded?.label ?? label };
    }
    if (applied !== null) {
      await unfinishedPublish(env, by, appId, number, applied.appliedAt);
    }
    // Archived, or their role taken away, since it was read.
    await editableApp(env, await actingNow(env, by), appId);
    // Revoked or deleted since it was checked: refused as such, its own
    // release or another holding the same.
    await requireRunnableRelease(env, appId, number);
    await requireVersionContentUnrevoked(env, appId, number);
    // Unpublished since it was checked: its release deleted by the sweep.
    if (!(await isPublished(env, appId, number))) {
      throw versionErrors.create("version.unpublished");
    }
    // A workflow bound since to a function it doesn't serve: named.
    await requireBoundFunctionsServed(
      env,
      appId,
      previous,
      release,
      functionIds
    );
    // A workflow it binds deleted, or no longer the person's to bind.
    await bindingsOf();
    // What is left is a conflict: the base moved.
    throw draftErrors.create("draft.conflict");
  }
  if (rebound(rebinding)) {
    waitUntil(tellBindingChanged(env, appId));
  }
  // The pages open on the App hear of it (spec 11.5): their pages show
  // a new version ready, and switch to it (apps/pages/rpc.ts, `watchVersion`).
  waitUntil(versionMadeCurrent(env, appId));
  // Its label, taken in the same batch, after this row was returned.
  return toApp({ ...changed, liveLabel: label });
};

/**
 * An App as drafts and versions see it (apps/drafts/drafts.ts,
 * src/versions/publish.ts): its draft, kept in its own object
 * (apps/drafts/drafted.ts), written by its builders while it isn't archived.
 * How it is published is apps/versions/publish.ts' `appSteps`.
 */
export const appKind: DraftKind = {
  kind: "app",
  readable: async (env, by, input) => {
    const { id } = await appFor(env, by, input, "builder");
    return id;
  },
  editable: async (env, by, input) => {
    const { id } = await editableApp(env, by, input);
    return id;
  },
  currentVersion: async (env, app) => {
    const { currentVersion } = await findApp(env, app);
    return currentVersion;
  },
  versionFiles: async (env, app, version) =>
    new Map(
      Object.entries(await versionFiles(env, appIdSchema.parse(app), version))
    ),
  // None for a version a draft builds no definition on (`baseVersionOf`).
  versionDefinition: async (env, app, version) => {
    const built = await definitionToBuildOn(
      env,
      appIdSchema.parse(app),
      version
    );
    return built?.text ?? null;
  },
  versions: {
    list: async (env, by, app, before) =>
      await listVersions(env, by, app, before),
    get: async (env, by, app, version) =>
      await getVersion(env, by, app, version),
  },
};

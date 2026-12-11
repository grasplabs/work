import { versionErrors } from "@grasp-os/shared/app-releases";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  dependencyRequests,
  sdkArtifactRefs,
  sdkArtifacts,
  sdkReleaseManifests,
} from "./db/core/schema.ts";
import { inForce } from "./packages/approvals.ts";

// Whether a sealed release is in force: the one answer wherever a
// release's code runs, its built files are served or its output is
// delivered. A release is out of force once an admin revoked it
// (`revoked_at`, release-retention.ts), or once one of the package graphs
// it records (`package_graphs`, its server's and its pages') is in force
// for nobody any more: revoked as malware (packages/rescan.ts). An
// admin's revocation is for good; a graph is in force again once it is
// approved again. One SQL test decides it (`releaseRevocationSql`): read for one
// release (`releaseRevocationRead`, then `requireInForceIn`), or held in the
// statement that acts on it (`releaseInForceSql`). A build of a draft or
// a preview, which has no release, is decided by the same test of its
// graphs (`bundlesRevoked`). No gate reads either fact on its own. Its
// refusals are the out-of-force codes (`@grasp-os/shared/in-force`), by
// which everything that reacts to a release going out of force knows it;
// either cause tells the App's open pages the same way, through its
// access revocations (release-retention.ts `revokeRelease`,
// packages/rescan.ts `revokeGraph`).

/** Why a release is out of force: revoked by an admin, or a package graph it records revoked. */
export type Revocation = "version" | "dependency";

/**
 * That package graph `graph` (SQL, its hash) is in force for nobody now,
 * as SQL. Deployment-wide: any App's approval of the graph keeps every
 * release recording it in force, so revoking it tells every App with
 * such a release (packages/rescan.ts `revokeGraph`).
 */
const graphRevokedSql = (graph: SQL): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${dependencyRequests}
    WHERE ${dependencyRequests.graphHash} = ${graph}
      AND ${inArray(dependencyRequests.status, [...inForce])})`;

/**
 * Why the release `row` names (a row of `sdk_release_manifests`, by its
 * table or alias) is out of force, as SQL: `version` once an admin
 * revoked it, `dependency` once a package graph it records is revoked,
 * NULL while it is in force. One sealed before graphs were recorded
 * records none.
 */
export const releaseRevocationSql = (row: SQL): SQL<Revocation | null> =>
  sql<Revocation | null>`(CASE
    WHEN ${row}.revoked_at IS NOT NULL THEN 'version'
    WHEN EXISTS (SELECT 1 FROM json_each(${row}.package_graphs) AS graph
      WHERE ${graphRevokedSql(sql`graph.value`)}) THEN 'dependency'
  END)`;

/**
 * Why release `version` of `app` is out of force, if it is (none while it
 * is), as a statement to batch with others; no row for a version never
 * sealed. `version` may be SQL, as an App's current version is read by
 * the batch itself. Decided by `requireInForceIn`.
 */
export const releaseRevocationRead = (
  db: DrizzleD1Database,
  app: string,
  version: number | SQL
) =>
  db
    .select({
      revocation: releaseRevocationSql(sql`${sdkReleaseManifests}`),
    })
    .from(sdkReleaseManifests)
    .where(
      and(
        eq(sdkReleaseManifests.appId, app),
        eq(sdkReleaseManifests.version, version)
      )
    )
    .limit(1);

/**
 * The row of a release `releaseRevocationRead` read (or a read that selects
 * `releaseRevocationSql` the same way), refused unless the release is in
 * force: `version.not_sealed` for a version never sealed,
 * `version.revoked` once an admin revoked it, `dependency.revoked` once a
 * package graph it records was revoked as malware. Its bytes stay.
 */
export const requireInForceIn = <
  Row extends { revocation: Revocation | null },
>([row]: readonly Row[]): Row => {
  if (row === undefined) {
    throw versionErrors.create("version.not_sealed");
  }
  if (row.revocation === "version") {
    throw versionErrors.create("version.revoked");
  }
  if (row.revocation === "dependency") {
    throw dependencyErrors.create("dependency.revoked");
  }
  return row;
};

/** Refuses release `version` of `app` unless it is in force now, as `requireInForceIn` says. */
export const requireInForce = async (
  env: Pick<Env, "DB">,
  app: string,
  version: number
): Promise<void> => {
  requireInForceIn(await releaseRevocationRead(drizzle(env.DB), app, version));
};

/**
 * Holds while release `version` of `app` is sealed and in force, as the
 * statement runs: for a statement that acts on it (making it current,
 * starting what it grants), so a revocation never lands between a check
 * and the change.
 */
export const releaseInForceSql = (app: string, version: number | SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${sdkReleaseManifests} AS in_force
    WHERE in_force.app_id = ${app} AND in_force.version = ${version}
      AND ${releaseRevocationSql(sql.raw("in_force"))} IS NULL)`;

/** Where a file a frame loads stands now (`readFileStatus`). */
export type FileStatus = "revoked" | "unheld" | "moved" | "served";

/**
 * What a frame's file is served as of (page-frame.ts): the package graph
 * its build is of, none for a published build's own module, whose
 * release's graphs stand for it (`releaseRevocationSql`); for a file a
 * release keeps among its artifacts (a published build's module or
 * package file), its SHA-256 and the generation of the artifact it is
 * read from; and for a published build's package file that is no module
 * (`asset`), which its address names by its SHA-256 alone, the path of
 * the release's page build it is served for (`pages`) and a GLOB pattern
 * of the paths a release keeps such a file at, of its type (`paths`).
 */
export interface ServedFrom {
  readonly graph?: string;
  /** A published build's App module, of the page build its release keeps at `pages`. */
  readonly released?: {
    readonly sha256: string;
    readonly generation: string;
    readonly pages: string;
  };
  readonly asset?: {
    readonly sha256: string;
    readonly pages: string;
    readonly paths: string;
  };
}

/** Whether `manifest` (SQL, a release's manifest text) names an artifact for which `test` (SQL over `named.value`) holds. */
const namesArtifact = (manifest: SQL, test: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM json_each(${manifest}, '$.artifacts') AS named
    WHERE ${test})`;

/** That a release of App `app` in force holds artifact `sha256` (`sdk_artifact_refs`), and `also` of its row `sealed`, as SQL. */
const heldInForceSql = (app: string, sha256: string, also: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${sdkArtifactRefs} AS held
    JOIN ${sdkReleaseManifests} AS sealed
      ON sealed.seal_id = held.seal AND sealed.app_id = ${app}
    WHERE held.sha256 = ${sha256}
      AND ${releaseRevocationSql(sql.raw("sealed"))} IS NULL
      AND ${also})`;

/**
 * That the page build App `app`'s releases keep at `pages` is out of force
 * for a package graph, as SQL: a release of the App revoked for a graph it
 * records seals it (`releaseRevocationSql`), and none in force does. Each
 * release's revocation is read before its manifest's artifacts are, so an
 * App none of whose releases was revoked for a graph reads no manifest.
 */
const pagesRevokedSql = (app: string, pages: string): SQL => {
  const manifestHasPages = namesArtifact(
    sql.raw("sealed.manifest"),
    sql`json_extract(named.value, '$.path') = ${pages}`
  );
  return sql`(EXISTS (SELECT 1 FROM ${sdkReleaseManifests} AS sealed
      WHERE sealed.app_id = ${app}
        AND ${releaseRevocationSql(sql.raw("sealed"))} = 'dependency'
        AND ${manifestHasPages})
    AND NOT EXISTS (SELECT 1 FROM ${sdkReleaseManifests} AS sealed
      WHERE sealed.app_id = ${app}
        AND ${releaseRevocationSql(sql.raw("sealed"))} IS NULL
        AND ${manifestHasPages}))`;
};

/**
 * Whether the file `from` names is out of force for a package graph
 * (`fileStatusRead`), as SQL: once its graph is in force for nobody,
 * and a published build's file, its packages' too, once its page build is.
 */
const fileRevokedSql = (
  app: string,
  { graph, released, asset }: ServedFrom
): SQL<number> => {
  const pages = released?.pages ?? asset?.pages;
  if (graph === undefined) {
    return pages === undefined
      ? sql<number>`0`
      : sql<number>`${pagesRevokedSql(app, pages)}`;
  }
  const graphRevoked = graphRevokedSql(sql`${graph}`);
  return pages === undefined
    ? sql<number>`${graphRevoked}`
    : sql<number>`(${graphRevoked} OR ${pagesRevokedSql(app, pages)})`;
};

/** Whether a release of App `app` in force holds the file `from` names (`fileStatusRead`), as SQL. */
const fileHeldSql = (
  app: string,
  { released, asset }: ServedFrom
): SQL<number> => {
  if (released !== undefined) {
    return sql<number>`${heldInForceSql(app, released.sha256, sql`1`)}`;
  }
  if (asset === undefined) {
    return sql<number>`1`;
  }
  return sql<number>`${heldInForceSql(
    app,
    asset.sha256,
    sql`${namesArtifact(
      sql.raw("sealed.manifest"),
      sql`json_extract(named.value, '$.path') = ${asset.pages}`
    )} AND ${namesArtifact(
      sql.raw("sealed.manifest"),
      sql`json_extract(named.value, '$.sha256') = ${asset.sha256}
        AND json_extract(named.value, '$.path') GLOB ${asset.paths}`
    )}`
  )}`;
};

/**
 * Where a file of App `app` served as of `from` stands now, as one
 * statement to batch with others (app-hosts.ts reads it with who asks):
 * `revoked` once its graph is in force for nobody (`bundlesRevoked`), or
 * a published build's file once its page build is (`pagesRevokedSql`);
 * for a file a release keeps, `unheld` unless a release of the App in
 * force (`releaseRevocationSql`) holds it among its artifacts
 * (`sdk_artifact_refs`), `moved` when one does but the artifact is at
 * another generation now (`sdk_artifacts`: its releases' artifacts went,
 * and a later release sealed it again); for a published build's asset,
 * `unheld` unless such a release seals the very page build it is asked
 * for and keeps it at a path of its type, as its manifest names them;
 * else `served`. Decided by `fileStatusOf`. A release's artifacts stay for
 * good, revoked or not, so this, not their presence, ends what a revoked
 * release served.
 */
export const fileStatusRead = (
  db: DrizzleD1Database,
  app: string,
  from: ServedFrom
) =>
  db
    .select({
      // Each named apart: a batch reads a row's columns by their names, and
      // a draft's file's two `1`s would be one.
      revoked: fileRevokedSql(app, from).as("revoked"),
      held: fileHeldSql(app, from).as("held"),
      current: (from.released === undefined
        ? sql<number>`1`
        : sql<number>`EXISTS (SELECT 1 FROM ${sdkArtifacts} AS stored
        WHERE stored.sha256 = ${from.released.sha256}
          AND stored.generation = ${from.released.generation})`
      ).as("current"),
    })
    .from(sql`(SELECT 1)`);

/** Where a file stands, from what `fileStatusRead` read. */
export const fileStatusOf = ([row]: readonly {
  revoked: number;
  held: number;
  current: number;
}[]): FileStatus => {
  if (row?.revoked !== 0) {
    return "revoked";
  }
  if (row.held !== 1) {
    return "unheld";
  }
  return row.current === 1 ? "served" : "moved";
};

/** Where a file of App `app` served as of `from` stands now (`fileStatusRead`), read alone. */
export const readFileStatus = async (
  env: Pick<Env, "DB">,
  app: string,
  from: ServedFrom
): Promise<FileStatus> =>
  fileStatusOf(await fileStatusRead(drizzle(env.DB), app, from));

/**
 * Whether any of `graphs`, the approved package graphs a build of a draft
 * or a preview, or a staged page module, bundles (its build's
 * `packageGraph`), is in force for nobody now: the test a release's
 * graphs are held to (`releaseRevocationSql`), in one statement. Nothing
 * of such a build is served, loaded or handed to a frame.
 */
export const bundlesRevoked = async (
  env: Pick<Env, "DB">,
  graphs: Iterable<string>
): Promise<boolean> => {
  const bundled = [...graphs];
  if (bundled.length === 0) {
    return false;
  }
  const [row] = await drizzle(env.DB)
    .select({
      revoked: sql<number>`EXISTS (SELECT 1 FROM json_each(${JSON.stringify(bundled)}) AS graph
        WHERE ${graphRevokedSql(sql`graph.value`)})`,
    })
    .from(sql`(SELECT 1)`);
  return row?.revoked === 1;
};

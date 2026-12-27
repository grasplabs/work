import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { runsWithReadableSources } from "../apps/provenance.ts";
import { appRoleSql } from "../apps/roles-sql.ts";
import { releaseRevocationSql } from "../apps/versions/release-in-force.ts";
import {
  appVersions,
  appWorkflowBindings,
  apps,
  sdkReleaseManifests,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { chunks, inList } from "../db/d1.ts";
import { workflowRoleSql } from "../workflows/roles.ts";
import { detailsRemoved } from "../workflows/run-retention.ts";

// Threat model: what a workflow run handed a person's own Brain store
// (brain/source-producers.ts) outlives the access that let them see it. The run's
// person loses the workflow (unshared, a team left, the workflow deleted,
// an admin demoted, a member removed), the App that started it for them
// (unshared, archived, its binding or contract changed, its release gone), or the
// App's or workflow's sources (a connection's audience or owner changed, a
// connection disconnected, a Brain team left: apps/provenance.ts
// `runsWithReadableSources`). Then the run page and the App page refuse them its
// result at once, but their own store still holds the copy: their recall,
// the source and its history, the Sources page, and every chat pin and
// run that rests on a version of it (chat/assistant/history-access.ts,
// resource-reads.ts) would keep serving it until the clock takes it out of use
// (brain/run-sources.ts), which can take hours for many revocations and
// never comes for a run an App started.
//
// So every read of a person's own store decides each run source it would
// serve by core's records now, as those pages do, and serves only those
// that pass (brain/access.ts `personalSourceAccess`): one statement for
// each `runsPerStatementMax` runs' roles, retention and sealed App
// bindings, then one walk of their sources, then that statement again for
// those whose sources passed.
// A copy whose retention ended is withheld even before the sweep erases it.
// What can't be decided (a run gone, a connection's owner connect can't
// tell now) is withheld, never served. The clock still takes what was
// lost out of use for good; this only makes the loss take effect at once.
// Nothing here widens what anyone reads: a run source is in its person's
// own store alone, and is served to no one else.

const liveWorkflowSql = (workflow: string | SQLiteColumn) =>
  sql`EXISTS (SELECT 1 FROM workflow_resources AS live
    WHERE live.id = ${workflow} AND live.deleted_at IS NULL)`;

/**
 * That `person` holds workflow `workflow` now, as the run page decides it
 * (`resourceRunFor`): the workflow is live and they have a role in it
 * (`workflowRoleSql`), read in the statement it stands in. Each an ID, or a
 * column holding one.
 */
export const holdsWorkflowSql = (
  env: Pick<Env, "SIGN_IN">,
  person: string | SQLiteColumn,
  workflow: string | SQLiteColumn
): SQL => sql`(${liveWorkflowSql(workflow)}
  AND ${workflowRoleSql(env, person, workflow)})`;

/**
 * That run `run` (an ID, or a column holding one) was started by an App
 * for its person, as SQL: its result shown on the App's page to whoever
 * uses the App, so the workflow's role decides nothing of it.
 */
export const appStartedSql = (run: string | SQLiteColumn): SQL =>
  sql`EXISTS (SELECT 1 FROM ${workflowStartReceipts}
    WHERE ${workflowStartReceipts.id} = ${run}
      AND ${workflowStartReceipts.invokerType} = 'app')`;

type RunReaderEnv = Pick<Env, "DB" | "SIGN_IN" | "CONNECT">;

/**
 * The canonical declaration under the live alias, including the bound
 * workflow ID and all its contract fields (definitionText). The seal pins
 * this immutable definition. Both releases must still be in force and
 * the declarations identical. Reading the definition here keeps loading
 * executable App artifacts out of personal searches.
 */
const sealedBinding = (version: SQLiteColumn): SQL => sql`(
  SELECT binding.value
  FROM ${appVersions} AS definition
  JOIN ${sdkReleaseManifests} AS seal
    ON seal.app_id = definition.app_id AND seal.version = definition.version
  JOIN json_each(definition.definition, '$.bindings.workflows') AS binding
    ON binding.key = ${appWorkflowBindings.alias}
  WHERE definition.app_id = ${apps.id} AND definition.version = ${version}
    AND CASE WHEN json_valid(seal.manifest) THEN
      json_extract(seal.manifest, '$.definitionHash') = definition.definition_hash END
    AND ${releaseRevocationSql(sql.raw("seal"))} IS NULL
    AND json_extract(binding.value, '$.workflow') = ${workflowResourceRuns.workflowResourceId}
)`;

/** The run's role at capture and on every read. An App may show a run to
 * someone with no workflow role, but never after the workflow is gone. */
export const holdsRunSql = (env: Pick<Env, "SIGN_IN">): SQL => {
  const runs = workflowResourceRuns;
  const receipts = workflowStartReceipts;
  const bindings = appWorkflowBindings;
  return sql`(${liveWorkflowSql(runs.workflowResourceId)}
    AND CASE WHEN ${receipts.invokerType} = 'app'
      THEN EXISTS (
        SELECT 1 FROM ${apps} JOIN ${bindings} ON ${bindings.appId} = ${apps.id}
        WHERE ${apps.id} = ${receipts.invokerId} AND ${apps.removedAt} IS NULL
          AND ${bindings.status} = 'active'
          AND ${bindings.workflowResourceId} = ${runs.workflowResourceId}
          AND ${appRoleSql(env, runs.principalId, receipts.invokerId)}
          AND ${sealedBinding(apps.currentVersion)} = ${sealedBinding(receipts.originAppVersion)})
      ELSE ${workflowRoleSql(env, runs.principalId, runs.workflowResourceId)} END)`;
};

/** Most runs one statement asks of: their IDs, as one value, stay well within D1's 2 MB. */
const runsPerStatementMax = 10_000;

/** The retained runs the person may still open. */
const candidatesFor = async (
  env: RunReaderEnv,
  person: string,
  ids: readonly string[]
) => {
  const runs = workflowResourceRuns;
  const receipts = workflowStartReceipts;
  const db = drizzle(env.DB);
  const heldAmong = async (some: readonly string[]) =>
    await db
      .select({
        id: runs.id,
        workflowId: runs.workflowResourceId,
        endedAt: runs.endedAt,
        detailsRemovedAt: receipts.detailsRemovedAt,
        app: sql<
          string | null
        >`CASE WHEN ${receipts.invokerType} = 'app' THEN ${receipts.invokerId} END`,
      })
      .from(runs)
      .innerJoin(receipts, eq(receipts.id, runs.id))
      .where(
        and(
          inList(runs.id, some),
          eq(runs.principalId, person),
          eq(receipts.principalId, person),
          isNotNull(runs.endedAt),
          holdsRunSql(env)
        )
      );
  const rows = await Promise.all(
    chunks(ids, runsPerStatementMax).map(heldAmong)
  );
  return rows.flat().filter((row) => !detailsRemoved(row));
};

/** Runs missing or no longer readable are withheld before the sweep. */
export const withheldRunsOf = async (
  env: RunReaderEnv,
  personId: string,
  runIds: readonly string[]
): Promise<Set<string>> => {
  const asked = new Set(runIds);
  if (asked.size === 0) {
    return asked;
  }
  const rows = await candidatesFor(env, personId, [...asked]);
  if (rows.length === 0) {
    return asked;
  }
  const readable = await runsWithReadableSources(env, personId, rows);
  if (readable.length === 0) {
    return asked;
  }
  // The walk of the sources waits on connect (its teams and audiences are
  // read beside it and again after it): a role or retention lost meanwhile
  // would otherwise pass. Their statement, again, decides last.
  const held = await candidatesFor(
    env,
    personId,
    readable.map(({ id }) => id)
  );
  for (const { id } of held) {
    asked.delete(id);
  }
  return asked;
};

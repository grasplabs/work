import { appIdSchema } from "@grasp-os/shared/ids";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { runsWithReadableSources } from "./app-provenance.ts";
import type { ReleaseReaderEnv } from "./app-releases.ts";
import { appRoleSql } from "./app-roles-sql.ts";
import {
  apps,
  appWorkflowBindings,
  workflowResourceRuns,
  workflowStartReceipts,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { workflowRoleSql } from "./workflow-roles.ts";
import {
  originReleases,
  runsWithFollowableOrigins,
} from "./workflow-run-origins.ts";
import { detailsRemoved } from "./workflows/run-retention.ts";

// Threat model: what a workflow run handed a person's own Brain store
// (brain-sources.ts) outlives the access that let them see it. The run's
// person loses the workflow (unshared, a team left, the workflow deleted,
// an admin demoted, a member removed), the App that started it for them
// (unshared, archived, its binding or contract changed, its release gone), or the
// App's or workflow's sources (a connection's audience or owner changed, a
// connection disconnected, a Brain team left: app-provenance.ts
// `runsWithReadableSources`). Then the run page and the App page refuse them its
// result at once, but their own store still holds the copy: their recall,
// the source and its history, the Sources page, and every chat pin and
// run that rests on a version of it (history-access.ts, resource-reads.ts)
// would keep serving it until the clock takes it out of use
// (brain-run-sources.ts), which can take hours for many revocations and
// never comes for a run an App started.
//
// So every read of a person's own store decides each run source it would
// serve by core's records now, as those pages do, and serves only those
// that pass (brain-next.ts `withheldOwnRuns`): one statement for the runs'
// roles and retention, one walk of their sources, and one load of each
// distinct App release. A copy whose retention ended is withheld even
// before the sweep erases it.
// What can't be decided (a run gone, a connection's owner connect can't
// tell now) is withheld, never served. The clock still takes what was
// lost out of use for good; this only makes the loss take effect at once.
// Nothing here widens what anyone reads: a run source is in its person's
// own store alone, and is served to no one else.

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
): SQL => sql`(EXISTS (SELECT 1 FROM workflow_resources AS live
    WHERE live.id = ${workflow} AND live.deleted_at IS NULL)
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

type RunReaderEnv = ReleaseReaderEnv & Pick<Env, "SIGN_IN" | "CONNECT">;

/** The live bindings through which the person's App runs could still be read. */
const candidatesFor = async (
  env: RunReaderEnv,
  person: string,
  ids: string[]
) => {
  const runs = workflowResourceRuns;
  const receipts = workflowStartReceipts;
  const bindings = appWorkflowBindings;
  const rows = await drizzle(env.DB)
    .select({
      id: runs.id,
      workflowId: runs.workflowResourceId,
      endedAt: runs.endedAt,
      detailsRemovedAt: receipts.detailsRemovedAt,
      app: apps.id,
      current: apps.currentVersion,
      alias: bindings.alias,
      originAppVersion: receipts.originAppVersion,
    })
    .from(runs)
    .innerJoin(receipts, eq(receipts.id, runs.id))
    .leftJoin(
      apps,
      and(eq(receipts.invokerType, "app"), eq(apps.id, receipts.invokerId))
    )
    .leftJoin(
      bindings,
      and(
        eq(bindings.appId, apps.id),
        eq(bindings.status, "active"),
        eq(bindings.workflowResourceId, runs.workflowResourceId)
      )
    )
    .where(
      and(
        inList(runs.id, ids),
        eq(runs.principalId, person),
        eq(receipts.principalId, person),
        isNotNull(runs.endedAt),
        isNull(apps.removedAt),
        sql`CASE WHEN ${receipts.invokerType} = 'app'
        THEN ${apps.currentVersion} IS NOT NULL AND ${bindings.alias} IS NOT NULL
          AND ${receipts.originAppVersion} IS NOT NULL
          AND ${appRoleSql(env, person, receipts.invokerId)}
        ELSE ${holdsWorkflowSql(env, person, runs.workflowResourceId)} END`
      )
    );
  return rows.filter((row) => !detailsRemoved(row));
};

type Candidate = Awaited<ReturnType<typeof candidatesFor>>[number];

/** As for a page's run list, an alias must still bind this workflow under
 * the starting contract. Any such alias lets the person follow the run. */
const visibleInApp = async (
  env: RunReaderEnv,
  id: string,
  runs: Candidate[]
): Promise<string[]> => {
  const app = appIdSchema.safeParse(id);
  const current = runs[0]?.current;
  if (!app.success || current === null || current === undefined) {
    return [];
  }
  const read = originReleases(env, app.data);
  const release = await read(current);
  if (release === null) {
    return [];
  }
  const shown = await Promise.all(
    [...Map.groupBy(runs, (row) => row.alias)].map(async ([alias, rows]) =>
      alias === null
        ? []
        : await runsWithFollowableOrigins(release, alias, rows, read)
    )
  );
  return shown.flat();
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
  const readable = await runsWithReadableSources(env, personId, rows);
  const shown = await Promise.all(
    [...Map.groupBy(readable, (row) => row.app)].map(async ([app, runs]) =>
      app === null
        ? runs.map(({ id }) => id)
        : await visibleInApp(env, app, runs)
    )
  );
  for (const id of shown.flat()) {
    asked.delete(id);
  }
  return asked;
};

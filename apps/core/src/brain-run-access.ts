import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { readableWorkflows } from "./app-provenance.ts";
import { appRoleSql } from "./app-roles-sql.ts";
import {
  workflowResourceRuns,
  workflowStartReceipts,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { workflowRoleSql } from "./workflow-roles.ts";

// Threat model: what a workflow run handed a person's own Brain store
// (brain-sources.ts) outlives the access that let them see it. The run's
// person loses the workflow (unshared, a team left, the workflow deleted,
// an admin demoted, a member removed), the App that started it for them
// (unshared, archived, its binding of the workflow removed), or the
// workflow's sources (a connection's audience or owner changed, a
// connection disconnected, a Brain team left: app-provenance.ts
// `readableWorkflows`). Then the run page and the App page refuse them its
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
// roles, and one walk of their workflows' sources, whatever their number.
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

/**
 * That `person` may still see the run in the statement on the page it
 * shows on, as SQL: a run an App started, on the App's page, while they
 * may use the App (`appRoleSql`) and it still binds the run's workflow
 * (page-workflows.ts `visibleRun`); any other, on the run page, while they
 * hold its workflow (`holdsWorkflowSql`).
 */
const seesRunSql = (env: Pick<Env, "SIGN_IN">, person: string): SQL => {
  const runs = workflowResourceRuns;
  const receipts = workflowStartReceipts;
  return sql`(CASE WHEN ${receipts.invokerType} = 'app'
    THEN ${appRoleSql(env, person, receipts.invokerId)}
      AND EXISTS (SELECT 1 FROM app_workflow_bindings AS bound
        WHERE bound.app_id = ${receipts.invokerId} AND bound.status = 'active'
          AND bound.workflow_resource_id = ${runs.workflowResourceId})
    ELSE ${holdsWorkflowSql(env, person, runs.workflowResourceId)} END)`;
};

/**
 * Of the runs `runIds`, whose sources are kept in `personId`'s own store,
 * those whose result they may not read now, as the page that shows each
 * decides it: their own run (`seesRunSql`), and the workflow's sources
 * readable to them (`readableWorkflows`). One statement for all the runs,
 * and one walk of their workflows' sources. A run not found, and a
 * workflow whose sources can't be checked now, are withheld.
 */
export const withheldRunsOf = async (
  env: Pick<Env, "DB" | "SIGN_IN" | "CONNECT">,
  personId: string,
  runIds: readonly string[]
): Promise<Set<string>> => {
  const asked = [...new Set(runIds)];
  if (asked.length === 0) {
    return new Set();
  }
  const runs = workflowResourceRuns;
  const seen = await drizzle(env.DB)
    .select({ id: runs.id, workflowId: runs.workflowResourceId })
    .from(runs)
    .leftJoin(workflowStartReceipts, eq(workflowStartReceipts.id, runs.id))
    .where(
      and(
        inList(runs.id, asked),
        eq(runs.principalId, personId),
        seesRunSql(env, personId)
      )
    );
  const readable =
    seen.length === 0
      ? new Map()
      : await readableWorkflows(
          env,
          seen.map(({ workflowId }) => workflowId),
          personId,
          // Withheld, never failing the read: what else it serves stays.
          new Set()
        );
  const shown = new Set(
    seen.flatMap(({ id, workflowId }) => (readable.has(workflowId) ? [id] : []))
  );
  return new Set(asked.filter((id) => !shown.has(id)));
};

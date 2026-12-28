import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import type { RunSource } from "@grasp-os/shared/workflows";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import type { Member } from "../auth/identity.ts";
import {
  triggerResources,
  workflowDecisions,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { resourceDecisionPending } from "../decisions/decisions.ts";
import type { RunRow } from "./resource-run-rows.ts";
import { listWorkflowResources } from "./resources.ts";

// The one view of runs the Workflows page, its Runs tab, its activity and
// Today read: the runs of independent
// workflows (`workflow_resource_runs`), as the columns they count and list
// by.
//
// Who sees which runs is the view's too (`RunScope`): of the independent
// workflows a person has a role in, every run for a builder (admins among
// them) and their own for a user, as the workflow's own page lists them
// (resource-runs.ts, `listResourceRuns`).

/** A list of values, as one bound JSON parameter (D1 binds at most 100). */
export const listOf = (values: readonly string[]): SQL =>
  sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`;

/**
 * What started each of the runs `runIds`, by its ID, from the receipt it
 * was admitted with: looked up by ID, so it reads as many as it is asked.
 */
export const sourcesOf = async (
  db: DrizzleD1Database,
  runIds: readonly string[]
): Promise<Map<string, RunSource>> => {
  if (runIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({
      id: workflowStartReceipts.id,
      invoker: workflowStartReceipts.invokerType,
      trigger: triggerResources.kind,
    })
    .from(workflowStartReceipts)
    .leftJoin(
      triggerResources,
      and(
        eq(workflowStartReceipts.invokerType, "trigger"),
        eq(triggerResources.id, workflowStartReceipts.invokerId),
        isNull(triggerResources.deletedAt)
      )
    )
    .where(sql`${workflowStartReceipts.id} IN ${listOf(runIds)}`);
  return new Map(
    rows.map(({ id, invoker, trigger }) => [id, trigger ?? invoker])
  );
};

/** Whose runs the view shows. */
export interface RunScope {
  /** Independent workflows every run of which it shows. */
  workflows: readonly string[];
  /** Independent workflows of which it shows `principal`'s runs alone. */
  ownWorkflows: readonly string[];
  /** Whose runs `ownWorkflows` shows. */
  principal: string;
}

/** What a person sees: the workflows, and the scope of their runs. */
export interface Visible {
  /** The independent workflows they have a role in, by name. */
  workflows: WorkflowResource[];
  scope: RunScope;
}

/**
 * The runs `by` sees of the independent workflows `workflows`, each with
 * their role in it: every run of those they build, their own of those
 * they use.
 */
export const scopeOf = (
  by: Pick<Member, "userId">,
  workflows: readonly Pick<WorkflowResource, "id" | "role">[]
): RunScope => ({
  workflows: workflows.flatMap(({ id, role }) =>
    role === "builder" ? [id] : []
  ),
  ownWorkflows: workflows.flatMap(({ id, role }) =>
    role === "builder" ? [] : [id]
  ),
  principal: by.userId,
});

/**
 * Every run of `workflows`, whoever it acts for: the company's own counts
 * (core's staff/summary.ts), never a person's view.
 */
export const everyRun = (workflows: readonly string[]): RunScope => ({
  workflows,
  ownWorkflows: [],
  // Read only with `ownWorkflows`, which holds none.
  principal: "",
});

/**
 * The independent workflows `by` has a role in (`listWorkflowResources`),
 * and the runs of them they see.
 */
export const visibleToMember = async (
  env: Env,
  by: Member
): Promise<Visible> => {
  const workflows = await listWorkflowResources(env, by);
  return { workflows, scope: scopeOf(by, workflows) };
};

/** The run's columns, under the view's names, for what narrows it. */
export interface RunColumns {
  status: SQL;
  createdAt: SQL;
  endedAt: SQL;
}

/** What narrows the view: a condition on its columns, or nothing. */
export type RunWhere = (run: RunColumns) => SQL | undefined;

const columnsOf: RunColumns = {
  status: sql`${workflowResourceRuns.status}`,
  createdAt: sql`${workflowResourceRuns.createdAt}`,
  endedAt: sql`${workflowResourceRuns.endedAt}`,
};

/**
 * That a run waits at `now` for a decision someone can still answer
 * (`resourceDecisionPending`). One past its deadline that the run hasn't
 * timed out yet doesn't count: nobody can answer it, and the run goes on
 * by itself once it times it out. Nor does one of a run that ended, or
 * whose cancel was admitted.
 *
 * Asked of one run at a time (`run`, its ID), so its own decisions are read
 * by the index named: without statistics, SQLite would as soon read every
 * open decision there is for each run.
 */
export const waitsForDecision = (
  now: Date,
  run: SQLWrapper = workflowResourceRuns.id
): SQL => sql`EXISTS (
  SELECT 1 FROM ${workflowDecisions}
    INDEXED BY workflow_decisions_resource_run_step_idx
  WHERE ${workflowDecisions.resourceRunId} = ${run}
    AND ${resourceDecisionPending(now)}
)`;

/**
 * The runs of `scope`: every run of `workflows`, `principal`'s alone of
 * `ownWorkflows`. Undefined when it holds none.
 */
const runsSeen = (scope: RunScope, workflow: SQL): SQL | undefined => {
  const every =
    scope.workflows.length === 0
      ? undefined
      : sql`${workflow} IN ${listOf(scope.workflows)}`;
  const own =
    scope.ownWorkflows.length === 0
      ? undefined
      : and(
          sql`${workflow} IN ${listOf(scope.ownWorkflows)}`,
          eq(workflowResourceRuns.principalId, scope.principal)
        );
  return every === undefined || own === undefined
    ? (every ?? own)
    : or(every, own);
};

/**
 * Check visibility on each run found through open decisions or an ordered
 * run index. Unary + keeps SQLite from looking up runs by workflow instead.
 * Returns undefined for an empty scope.
 */
export const seenBy = (scope: RunScope): SQL | undefined =>
  runsSeen(scope, sql`+${workflowResourceRuns.workflowResourceId}`);

/** The select of the view, narrowed by `where`: see `runView`. */
const selectOf = (
  db: DrizzleD1Database,
  scope: RunScope,
  where: RunWhere | undefined,
  ordered: boolean
) => {
  // `+column` is never looked up by an index (overview.ts says more).
  const workflow = sql`${workflowResourceRuns.workflowResourceId}`;
  const seen = runsSeen(scope, ordered ? sql`+${workflow}` : workflow);
  return seen === undefined
    ? undefined
    : db
        .select({
          workflow: sql<string>`${workflow}`.as("view_workflow"),
          status: sql<RunRow["status"]>`${columnsOf.status}`.as("view_status"),
          createdAt: sql<number>`${columnsOf.createdAt}`.as("view_created_at"),
        })
        .from(workflowResourceRuns)
        .where(and(seen, where?.(columnsOf)))
        .$dynamic();
};

/**
 * The runs `scope` sees, narrowed by `where`, as one subquery named `run`,
 * with their workflow, status and start time for grouped counts.
 * Undefined when the scope holds no workflow.
 *
 * It finds the runs of its workflows by their own index
 * (`workflow_resource_runs_newest_idx`), unless `ordered`: then which
 * workflow a run is of is checked, never looked up, so the read takes the
 * index its condition wants.
 */
export const runView = (
  db: DrizzleD1Database,
  scope: RunScope,
  where?: RunWhere,
  ordered = false
) => selectOf(db, scope, where, ordered)?.as("run");

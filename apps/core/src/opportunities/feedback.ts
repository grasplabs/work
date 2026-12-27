import type { Identity } from "@grasp-os/shared/rpc";
import { and, count, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  opportunityRunAssessments as assessments,
  opportunityWorkflows as links,
  workflowResourceRuns as runs,
  workflowResources as workflows,
} from "../db/core/schema.ts";
import { companyAdmin } from "../organization/admin.ts";

/** A run of a version tracked, started once it was: the one linked, or the improved one. */
export const tracked = or(
  and(eq(runs.version, links.version), gte(runs.createdAt, links.linkedAt)),
  and(
    eq(runs.version, links.improvedVersion),
    gte(runs.createdAt, links.improvedAt)
  )
);

/** What an admin may assess: a run that ended, failures included. */
export const finished = inArray(runs.status, ["completed", "failed"]);

/**
 * Ordering can disclose adoption just as the outcome panel can. Only a
 * current company admin sees its effect. Start at links, including those
 * without assessments, and look up only assessed runs. An improvement
 * starts with no verdict of its own. Never count execution as a vote.
 *
 * Admins build every live workflow and see all its runs (rolesIn and
 * listResourceRuns), so no role on the workflow is checked; a deleted one
 * must disclose nothing.
 */
export const workflowFeedback = async (env: Env, by: Identity) => {
  if (by.staff) {
    return [];
  }
  return await drizzle(env.DB)
    .select({
      routine: links.routine,
      drawingSource: links.drawingSource,
      assessed: count(runs.id),
      useful: sql<number>`count(${runs.id}) filter (where ${assessments.useful})`,
    })
    .from(links)
    .innerJoin(
      workflows,
      and(eq(workflows.id, links.workflowId), isNull(workflows.deletedAt))
    )
    .leftJoin(assessments, eq(assessments.linkId, links.id))
    .leftJoin(
      runs,
      and(
        eq(runs.id, assessments.runId),
        eq(runs.workflowResourceId, links.workflowId),
        finished,
        tracked,
        eq(
          runs.version,
          sql`coalesce(${links.improvedVersion}, ${links.version})`
        )
      )
    )
    .where(companyAdmin(by))
    .groupBy(links.id);
};

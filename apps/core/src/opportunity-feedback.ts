import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, count, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { memberMayAct } from "./auth/membership-sql.ts";
import {
  opportunityRunAssessments as assessments,
  opportunityWorkflows as links,
  workflowResourceRuns as runs,
  workflowResources as workflows,
} from "./db/core/schema.ts";

// A staff sign-in also has the admin role. Neither that role nor a cached
// session after demotion suffices: check membership in the statement too.
// Admins build every live workflow and see all its runs (rolesIn and
// listResourceRuns). A deleted workflow must disclose nothing.
export const companyAdmin = (by: Identity) => {
  requireAdmin(by);
  if (by.staff) {
    throw roleErrors.create("role.forbidden");
  }
  return memberMayAct(by.userId, ["admin"]);
};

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

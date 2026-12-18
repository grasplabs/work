import { actorOf } from "@grasp-os/shared/audit";
import { requestErrors } from "@grasp-os/shared/errors";
import { opportunityErrors } from "@grasp-os/shared/opportunities";
import type {
  OpportunityLink,
  WorkflowOutcome,
  WorkflowProposal,
} from "@grasp-os/shared/opportunities";
import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import {
  and,
  count,
  eq,
  exists,
  gte,
  isNotNull,
  isNull,
  notExists,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { memberMayAct } from "./auth/membership-sql.ts";
import {
  opportunityDismissals as dismissals,
  opportunityProposals as proposals,
  opportunityWorkflows as links,
  workflowDecisions as decisions,
  workflowResourceRuns as runs,
  workflowResources as workflows,
  workflowResourceVersions as versions,
} from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";
import { listOpportunities } from "./opportunities.ts";

// A staff sign-in also has the admin role. Neither that role nor a cached
// session after demotion suffices: check membership in the statement too.
// Admins build every live workflow and see all its runs (rolesIn and
// listResourceRuns). A deleted workflow must disclose nothing.
const companyAdmin = (by: Identity) => {
  requireAdmin(by);
  if (by.staff) {
    throw roleErrors.create("role.forbidden");
  }
  return memberMayAct(by.userId, ["admin"]);
};

const proposed = ({ routine, drawingSource }: WorkflowProposal) =>
  and(
    eq(proposals.routine, routine),
    eq(proposals.evidence, drawingSource),
    sql`json_extract(${proposals.proposal}, '$.form') = 'workflow'`
  );

/** The card is a reference, never a source of figures or authority. */
export const linkWorkflow = async (
  env: Env,
  by: Identity,
  link: OpportunityLink
): Promise<void> => {
  const allowed = companyAdmin(by);
  const { routine, drawingSource, evidence, workflowId, version } = link;
  const listed = await listOpportunities(env, by);
  const card = listed.find(
    (each) =>
      each.routine === routine &&
      each.drawingSource === drawingSource &&
      each.evidence === evidence
  );
  if (card === undefined) {
    throw opportunityErrors.create("opportunity.changed");
  }
  const db = drizzle(env.DB);
  const live = db
    .select({ id: workflows.id })
    .from(workflows)
    .innerJoin(
      versions,
      and(
        eq(versions.workflowResourceId, workflows.id),
        eq(versions.version, workflows.currentVersion)
      )
    )
    .where(
      and(
        eq(workflows.id, workflowId),
        eq(workflows.currentVersion, version),
        isNotNull(versions.label),
        isNull(workflows.deletedAt)
      )
    );
  const id = crypto.randomUUID();
  const [inserted] = await auditedBatch(env, db, [
    insertWhere(
      db,
      links,
      {
        id,
        routine,
        drawingSource,
        evidence,
        workflowId,
        version,
        baseline: {
          casesPerWeek: card.casesPerWeek,
          casesRange: card.casesRange ?? null,
          hoursPerWeek: card.hoursPerWeek,
        },
        linkedAt: sql`CAST(unixepoch('subsec') * 1000 AS INTEGER)`,
      },
      and(
        allowed,
        exists(live),
        notExists(
          db
            .select({ routine: dismissals.routine })
            .from(dismissals)
            .where(
              and(
                eq(dismissals.routine, routine),
                eq(dismissals.evidence, evidence)
              )
            )
        ),
        exists(
          db
            .select({ routine: proposals.routine })
            .from(proposals)
            .where(proposed(link))
        )
      )
    )
      .onConflictDoNothing()
      .returning({ id: links.id }),
    // Staff can read the audit log. Only the link's opaque ID goes in it,
    // so the event identifies neither side and erasure breaks the tie.
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "opportunity.workflow_linked",
      target: { type: "opportunity_link", id },
    }),
  ]);
  if (inserted.length === 0) {
    throw opportunityErrors.create("opportunity.changed");
  }
};

/**
 * Only on opening a proposal. Count from the version and start time we
 * froze, including runs beyond the first page. Several answers in one run
 * are one intervention. A mere request or timeout isn't a human review.
 */
export const workflowOutcome = async (
  env: Env,
  by: Identity,
  proposal: WorkflowProposal
): Promise<WorkflowOutcome | null> => {
  const allowed = companyAdmin(by);
  const drawing = await onboardingStore(env).drawingToHand(
    proposal.drawingSource
  );
  if (drawing?.workflow !== proposal.routine) {
    throw requestErrors.create("request.not_found");
  }
  const row = await drizzle(env.DB)
    .select({
      linkedAt: links.linkedAt,
      evidence: links.evidence,
      baseline: links.baseline,
      version: links.version,
      label: versions.label,
      name: sql<string | null>`coalesce(${workflows.title}, ${workflows.name})`,
      runs: count(runs.id),
      completed: sql<number>`count(*) filter (where ${runs.status} = 'completed')`,
      failed: sql<number>`count(*) filter (where ${runs.status} = 'failed')`,
      reviewed: sql<number>`count(*) filter (where exists (
        select 1 from ${decisions} where ${decisions.resourceRunId} = ${runs.id}
        and ${decisions.status} in ('approved', 'rejected') and ${decisions.decidedBy} is not null
      ))`,
    })
    .from(proposals)
    .leftJoin(
      links,
      and(
        eq(links.routine, proposals.routine),
        eq(links.drawingSource, proposals.evidence)
      )
    )
    .leftJoin(
      workflows,
      and(eq(workflows.id, links.workflowId), isNull(workflows.deletedAt))
    )
    .leftJoin(
      versions,
      and(
        eq(versions.workflowResourceId, workflows.id),
        eq(versions.version, links.version)
      )
    )
    .leftJoin(
      runs,
      and(
        eq(runs.workflowResourceId, workflows.id),
        eq(runs.version, links.version),
        gte(runs.createdAt, links.linkedAt)
      )
    )
    .where(and(allowed, proposed(proposal)))
    .groupBy(proposals.routine, proposals.evidence)
    .get();
  if (row === undefined) {
    throw requestErrors.create("request.not_found");
  }
  const { linkedAt, evidence, version, name, baseline } = row;
  if (
    linkedAt === null ||
    evidence === null ||
    version === null ||
    baseline === null
  ) {
    return null;
  }
  if (name === null) {
    throw workflowResourceErrors.create("workflow.resource_unavailable");
  }
  return {
    ...row,
    linkedAt: linkedAt.toISOString(),
    evidence,
    version,
    name,
    baseline,
  };
};

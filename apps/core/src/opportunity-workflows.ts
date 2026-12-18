import { actorOf } from "@grasp-os/shared/audit";
import { brainErrors } from "@grasp-os/shared/brain";
import { requestErrors } from "@grasp-os/shared/errors";
import type {
  AssessableRuns,
  AssessableRunsPage,
  AssessmentWithdrawal,
  OpportunityLink,
  RunAssessment,
  VersionOutcome,
  VersionTracking,
  WorkflowOutcome,
  WorkflowProposal,
} from "@grasp-os/shared/opportunities";
import { requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import {
  and,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { memberMayAct } from "./auth/membership-sql.ts";
import {
  opportunityDismissals as dismissals,
  opportunityProposals as proposals,
  opportunityRunAssessments as assessments,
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

/** That `version` of the workflow is the one published and live now. */
const published = (
  db: DrizzleD1Database,
  workflowId: string | SQLiteColumn,
  version: number
) =>
  db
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

/** A run of a version tracked, started once it was: the one linked, or the improved one. */
const tracked = or(
  and(eq(runs.version, links.version), gte(runs.createdAt, links.linkedAt)),
  and(
    eq(runs.version, links.improvedVersion),
    gte(runs.createdAt, links.improvedAt)
  )
);

/** What an admin may assess: a run that ended, failures included. */
const finished = inArray(runs.status, ["completed", "failed"]);

const ofProposal = ({ routine, drawingSource }: WorkflowProposal) =>
  and(eq(links.routine, routine), eq(links.drawingSource, drawingSource));

/** A withdrawn interview drops its proposal before erasure removes it. */
const standing = async (env: Env, proposal: WorkflowProposal) => {
  const drawing = await onboardingStore(env).drawingToHand(
    proposal.drawingSource
  );
  if (drawing?.workflow !== proposal.routine) {
    throw requestErrors.create("request.not_found");
  }
};

const now = sql`CAST(unixepoch('subsec') * 1000 AS INTEGER)`;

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
    throw brainErrors.create("brain.opportunity_changed");
  }
  const db = drizzle(env.DB);
  const id = crypto.randomUUID();
  const [inserted] = await auditedBatch(env, db, [
    insertWhere(
      db,
      links,
      {
        id,
        routine,
        drawingSource,
        workflowId,
        version,
        baseline: {
          casesPerWeek: card.casesPerWeek,
          casesRange: card.casesRange ?? null,
          hoursPerWeek: card.hoursPerWeek,
        },
        linkedAt: now,
        improvedVersion: null,
        improvedAt: null,
      },
      and(
        allowed,
        exists(published(db, workflowId, version)),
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
    throw brainErrors.create("brain.opportunity_changed");
  }
};

const reviewed = sql<number>`count(*) filter (where exists (
  select 1 from ${decisions} where ${decisions.resourceRunId} = ${runs.id}
  and ${decisions.status} in ('approved', 'rejected') and ${decisions.decidedBy} is not null
))`;

const improvedVersions = alias(versions, "improved_versions");
const currentVersions = alias(versions, "current_versions");

/**
 * Only on opening a proposal. Count from the versions and start times we
 * froze, including runs beyond the first page. Several answers in one run
 * are one intervention. A mere request or timeout isn't a human review.
 * Minutes are what admins reported, summed only where they gave both:
 * never a run's own duration, and never scaled to a week.
 */
export const workflowOutcome = async (
  env: Env,
  by: Identity,
  proposal: WorkflowProposal
): Promise<WorkflowOutcome | null> => {
  const allowed = companyAdmin(by);
  await standing(env, proposal);
  const db = drizzle(env.DB);
  // Apart, not in one batch: D1's batch reads rows by column name, and
  // three versions' labels share one.
  const [row, counted] = await Promise.all([
    db
      .select({
        linkedAt: links.linkedAt,
        baseline: links.baseline,
        version: links.version,
        label: versions.label,
        improvedVersion: links.improvedVersion,
        improvedAt: links.improvedAt,
        improvedLabel: improvedVersions.label,
        current: workflows.currentVersion,
        currentLabel: currentVersions.label,
        workflowId: workflows.id,
        name: workflows.name,
        title: workflows.title,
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
        improvedVersions,
        and(
          eq(improvedVersions.workflowResourceId, workflows.id),
          eq(improvedVersions.version, links.improvedVersion)
        )
      )
      .leftJoin(
        currentVersions,
        and(
          eq(currentVersions.workflowResourceId, workflows.id),
          eq(currentVersions.version, workflows.currentVersion)
        )
      )
      .where(and(allowed, proposed(proposal)))
      .get(),
    db
      .select({
        version: runs.version,
        runs: count(runs.id),
        completed: sql<number>`count(*) filter (where ${runs.status} = 'completed')`,
        failed: sql<number>`count(*) filter (where ${runs.status} = 'failed')`,
        reviewed,
        assessed: count(assessments.runId),
        useful: sql<number>`count(*) filter (where ${assessments.useful})`,
        timed: count(assessments.manualMinutes),
        savedMinutes: sql<
          number | null
        >`sum(${assessments.manualMinutes} - ${assessments.actualMinutes})`,
      })
      .from(links)
      .innerJoin(
        workflows,
        and(eq(workflows.id, links.workflowId), isNull(workflows.deletedAt))
      )
      .innerJoin(
        runs,
        and(eq(runs.workflowResourceId, links.workflowId), tracked)
      )
      .leftJoin(
        assessments,
        and(eq(assessments.linkId, links.id), eq(assessments.runId, runs.id))
      )
      .where(and(allowed, ofProposal(proposal)))
      .groupBy(runs.version)
      .all(),
  ]);
  if (row === undefined) {
    throw requestErrors.create("request.not_found");
  }
  const { linkedAt, version, baseline, workflowId, name } = row;
  if (linkedAt === null || version === null || baseline === null) {
    return null;
  }
  if (workflowId === null || name === null) {
    throw workflowResourceErrors.create("workflow.resource_unavailable");
  }
  const outcomeOf = (
    of: number,
    label: string | null,
    since: Date
  ): VersionOutcome => {
    const figures = counted.find((each) => each.version === of);
    return {
      version: of,
      label,
      since: since.toISOString(),
      runs: figures?.runs ?? 0,
      completed: figures?.completed ?? 0,
      failed: figures?.failed ?? 0,
      reviewed: figures?.reviewed ?? 0,
      assessed: figures?.assessed ?? 0,
      useful: figures?.useful ?? 0,
      timed: figures?.timed ?? 0,
      savedMinutes: figures?.savedMinutes ?? null,
    };
  };
  const { improvedVersion, improvedAt, current, currentLabel } = row;
  const improved =
    improvedVersion === null || improvedAt === null
      ? null
      : outcomeOf(improvedVersion, row.improvedLabel, improvedAt);
  return {
    workflowId,
    name,
    title: row.title,
    linkedAt: linkedAt.toISOString(),
    baseline,
    linked: outcomeOf(version, row.label, linkedAt),
    improved,
    trackable:
      improved === null &&
      current !== null &&
      current > version &&
      currentLabel !== null
        ? { version: current, label: currentLabel }
        : null,
  };
};

const pageSize = 20;

/**
 * Finished runs of the versions tracked, the newest first, each with what
 * admins reported of it. Status and times only: never what a run read or
 * wrote, nor who started it.
 */
export const assessableRuns = async (
  env: Env,
  by: Identity,
  { after, ...proposal }: AssessableRunsPage
): Promise<AssessableRuns> => {
  const allowed = companyAdmin(by);
  await standing(env, proposal);
  const cursor = alias(runs, "cursor_runs");
  const rows = await drizzle(env.DB)
    .select({
      id: runs.id,
      version: runs.version,
      status: runs.status,
      startedAt: runs.createdAt,
      revision: assessments.revision,
      useful: assessments.useful,
      manual: assessments.manualMinutes,
      actual: assessments.actualMinutes,
    })
    .from(links)
    .innerJoin(
      workflows,
      and(eq(workflows.id, links.workflowId), isNull(workflows.deletedAt))
    )
    .innerJoin(
      runs,
      and(eq(runs.workflowResourceId, links.workflowId), finished, tracked)
    )
    .leftJoin(
      assessments,
      and(eq(assessments.linkId, links.id), eq(assessments.runId, runs.id))
    )
    .where(
      and(
        allowed,
        ofProposal(proposal),
        after === null
          ? undefined
          : sql`(${runs.createdAt}, ${runs.id}) < (
              select ${cursor.createdAt}, ${cursor.id} from ${runs} as ${cursor}
              where ${cursor.id} = ${after}
              and ${cursor.workflowResourceId} = ${links.workflowId}
            )`
      )
    )
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(pageSize + 1);
  const page = rows.slice(0, pageSize);
  return {
    runs: page.flatMap(({ id, version, status, startedAt, ...judged }) =>
      status === "completed" || status === "failed"
        ? [
            {
              id,
              version,
              status,
              startedAt: startedAt.toISOString(),
              assessment:
                judged.revision === null || judged.useful === null
                  ? null
                  : {
                      revision: judged.revision,
                      useful: judged.useful,
                      minutes:
                        judged.manual === null || judged.actual === null
                          ? null
                          : { manual: judged.manual, actual: judged.actual },
                    },
            },
          ]
        : []
    ),
    next: rows.length > pageSize ? (page.at(-1)?.id ?? null) : null,
  };
};

/** The link's opaque ID, the audit target: no write without one. */
const linkIdOf = async (env: Env, proposal: WorkflowProposal) => {
  await standing(env, proposal);
  const row = await drizzle(env.DB)
    .select({ id: links.id })
    .from(links)
    .where(ofProposal(proposal))
    .get();
  if (row === undefined) {
    throw brainErrors.create("brain.outcome_changed");
  }
  return row.id;
};

/**
 * Writes `write` with its audit event in one batch: the event names only
 * the link's opaque ID, never the run, nor what was reported. A write
 * whose guard no longer held changed nothing and is refused.
 */
const audited = async <W extends BatchItem<"sqlite">>(
  env: Env,
  by: Identity,
  linkId: string,
  action: string,
  write: W
) => {
  const db = drizzle(env.DB);
  const [written] = await auditedBatch(env, db, [
    write,
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action,
      target: { type: "opportunity_link", id: linkId },
    }),
  ]);
  return written;
};

/** That `runId` is a finished run of a version the link tracks, of a live workflow. */
const assessable = (db: DrizzleD1Database, linkId: string, runId: string) =>
  db
    .select({ id: runs.id })
    .from(runs)
    .innerJoin(links, eq(links.id, linkId))
    .innerJoin(
      workflows,
      and(eq(workflows.id, links.workflowId), isNull(workflows.deletedAt))
    )
    .where(
      and(
        eq(runs.id, runId),
        eq(runs.workflowResourceId, links.workflowId),
        finished,
        tracked
      )
    );

const refusedUnless = (changed: readonly unknown[]) => {
  if (changed.length === 0) {
    throw brainErrors.create("brain.outcome_changed");
  }
};

/**
 * Records, or corrects at the revision read, an admin's judgment of one
 * run: a second admin's at once, or one over a newer revision, changes
 * nothing. Membership and the run's eligibility hold in the statement.
 */
export const assessRun = async (
  env: Env,
  by: Identity,
  { runId, revision, useful, minutes, ...proposal }: RunAssessment
): Promise<void> => {
  const allowed = companyAdmin(by);
  const linkId = await linkIdOf(env, proposal);
  const db = drizzle(env.DB);
  const guard = and(allowed, exists(assessable(db, linkId, runId)));
  const judged = {
    useful,
    manualMinutes: minutes?.manual ?? null,
    actualMinutes: minutes?.actual ?? null,
    assessedAt: now,
    revision: crypto.randomUUID(),
  };
  const key = and(eq(assessments.linkId, linkId), eq(assessments.runId, runId));
  refusedUnless(
    revision === null
      ? await audited(
          env,
          by,
          linkId,
          "opportunity.run_assessed",
          insertWhere(db, assessments, { linkId, runId, ...judged }, guard)
            .onConflictDoNothing()
            .returning({ runId: assessments.runId })
        )
      : await audited(
          env,
          by,
          linkId,
          "opportunity.assessment_corrected",
          db
            .update(assessments)
            .set(judged)
            .where(and(key, eq(assessments.revision, revision), guard))
            .returning({ runId: assessments.runId })
        )
  );
};

/** Withdraws an assessment at the revision read, as `assessRun` guards it. */
export const withdrawAssessment = async (
  env: Env,
  by: Identity,
  { runId, revision, ...proposal }: AssessmentWithdrawal
): Promise<void> => {
  const allowed = companyAdmin(by);
  const linkId = await linkIdOf(env, proposal);
  const db = drizzle(env.DB);
  refusedUnless(
    await audited(
      env,
      by,
      linkId,
      "opportunity.assessment_withdrawn",
      db
        .delete(assessments)
        .where(
          and(
            eq(assessments.linkId, linkId),
            eq(assessments.runId, runId),
            eq(assessments.revision, revision),
            allowed,
            exists(assessable(db, linkId, runId))
          )
        )
        .returning({ runId: assessments.runId })
    )
  );
};

/**
 * Tracks the version live now apart from the one linked, after an
 * improvement: once, and only a later one. The baseline, the version
 * linked and its runs' figures stay as they were.
 */
export const trackVersion = async (
  env: Env,
  by: Identity,
  { version, ...proposal }: VersionTracking
): Promise<void> => {
  const allowed = companyAdmin(by);
  const linkId = await linkIdOf(env, proposal);
  const db = drizzle(env.DB);
  refusedUnless(
    await audited(
      env,
      by,
      linkId,
      "opportunity.version_tracked",
      db
        .update(links)
        .set({ improvedVersion: version, improvedAt: now })
        .where(
          and(
            eq(links.id, linkId),
            isNull(links.improvedVersion),
            lt(links.version, version),
            allowed,
            exists(published(db, links.workflowId, version))
          )
        )
        .returning({ id: links.id })
    )
  );
};

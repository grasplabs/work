import { actorOf } from "@grasp-os/shared/audit";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { workflowResourceLifecycles } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import {
  getWorkflowResource,
  nextGeneration,
  previousChanged,
  requireStillBuilds,
  requireWorkflowRole,
} from "./workflow-resources.ts";
import { stillBuildsWorkflow } from "./workflow-roles.ts";

// Whether an independent workflow is paused (GRA-512), as its
// `WorkflowResource.paused` says: as an App is archived. Which version runs
// is the workflow's live one, made live by a publish
// (workflow-publish.ts); a pause stops new runs of whichever it is.
//
// Threat model, and how each is closed:
//
// - A paused workflow still starting runs. A pause moves the workflow's
//   policy generation on in its batch, so a start decided before it and
//   admitted after is refused (workflow-starts.ts), and one decided after
//   it sees the pause (`workflow.paused`). Runs already going go on: a
//   builder stops one by terminating it. Test runs of the draft never run
//   anything, and still start.
// - Two writers at once (one pausing while another resumes). Each write
//   lands only while the workflow is still as it read it (paused or not),
//   so of two opposite writes made from one read the second changes
//   nothing; pausing a paused workflow, or resuming a running one, is no
//   change either.
//
// Every change is audited in its own batch, only if it landed.

/** Whether workflow `id` is paused now. */
export const isPaused = async (env: Env, id: string): Promise<boolean> => {
  const row = await drizzle(env.DB)
    .select({ pausedAt: workflowResourceLifecycles.pausedAt })
    .from(workflowResourceLifecycles)
    .where(eq(workflowResourceLifecycles.workflowResourceId, id))
    .get();
  return row?.pausedAt !== null && row?.pausedAt !== undefined;
};

/**
 * Pauses (`paused`) or resumes workflow `id`, for its builders: only
 * while it is still the other, so a pause of a paused workflow changes
 * nothing. A pause moves its policy generation on with
 * it. Audited as `workflow.paused` or `workflow.resumed`. Answers the
 * workflow as it is then.
 */
const setPaused = async (
  env: Env,
  by: Acting,
  id: unknown,
  paused: boolean
): Promise<WorkflowResource> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const db = drizzle(env.DB);
  const updatedAt = new Date();
  const moved = {
    revision: sql`${workflowResourceLifecycles.revision} + 1`,
    updatedAt,
  };
  const stillBuilds = stillBuildsWorkflow(env, by.userId, workflow.id);
  const change = paused
    ? insertWhere(
        db,
        workflowResourceLifecycles,
        {
          workflowResourceId: workflow.id,
          revision: 1,
          updatedAt,
          pausedAt: updatedAt,
          pausedBy: by.userId,
        },
        stillBuilds
      ).onConflictDoUpdate({
        target: workflowResourceLifecycles.workflowResourceId,
        set: { ...moved, pausedAt: updatedAt, pausedBy: by.userId },
        setWhere: isNull(workflowResourceLifecycles.pausedAt),
      })
    : db
        .update(workflowResourceLifecycles)
        .set({ ...moved, pausedAt: null, pausedBy: null })
        .where(
          and(
            eq(workflowResourceLifecycles.workflowResourceId, workflow.id),
            isNotNull(workflowResourceLifecycles.pausedAt),
            stillBuilds
          )
        );
  const [written] = await auditedBatch(env, db, [
    change,
    ...(paused ? [nextGeneration(db, workflow.id, previousChanged)] : []),
    outboxedIfChanged(db, {
      actor: by.actor ?? actorOf(by),
      action: paused ? "workflow.paused" : "workflow.resumed",
      target: { type: "workflow_resource", id: workflow.id },
      detail: {},
    }),
  ]);
  if (written.meta.changes === 0) {
    await requireStillBuilds(env, by, workflow.id);
  }
  return await getWorkflowResource(env, by, workflow.id);
};

/** Pauses workflow `id`: it starts no runs until resumed (`setPaused`). */
export const pauseWorkflow = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowResource> => await setPaused(env, by, id, true);

/** Resumes workflow `id`: it starts runs again (`setPaused`). */
export const resumeWorkflow = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowResource> => await setPaused(env, by, id, false);

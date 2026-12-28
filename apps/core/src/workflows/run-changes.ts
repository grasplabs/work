import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  workflowDecisions,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { appObject } from "../platform/durable-objects.ts";

// Run status, live, on an App's pages: each time a run an App started
// starts, waits for a decision, has it answered or closed, or ends, core
// tells the App's object, whose live queries of that workflow read again
// (`tellQueryFollowers`). A push says only that something changed: the
// page's query reads it again, as its person, with what they may see of
// it. Reading again, rather than taking a status from the push, also means
// pushes that overtake each other can't leave a page showing an older
// status than the one it read last.

/**
 * Tells the live queries of the App that started independent run `id`, if
 * an App did, that its person's runs of the App's workflow references
 * changed: admitted, a new status, ended. Each connection of that person
 * that follows a workflow query of the App (`workflows.<alias>.queries.*`,
 * reference-queries.ts) reads it again, through the gate, the
 * coalescing and the live-read budget a write to a table it read goes
 * through (apps/pages/query-subscriptions.ts). The signal names no run and
 * carries nothing: what a read answers is what the person may see now. Best
 * effort, after the change is written: it never fails what changed the
 * run, and a page not told keeps what it shows until it follows again.
 */
export const tellQueryFollowers = async (
  env: Env,
  id: string
): Promise<void> => {
  try {
    const run = await drizzle(env.DB)
      .select({
        invokerType: workflowStartReceipts.invokerType,
        invokerId: workflowStartReceipts.invokerId,
        principal: workflowResourceRuns.principalId,
        // A decision it still holds open: one the App's reviewers may
        // list, which its run's change can take out of their inboxes.
        asking: sql<number>`EXISTS (SELECT 1 FROM ${workflowDecisions}
          WHERE ${and(
            eq(workflowDecisions.resourceRunId, workflowResourceRuns.id),
            eq(workflowDecisions.status, "open")
          )})`,
      })
      .from(workflowResourceRuns)
      .innerJoin(
        workflowStartReceipts,
        eq(workflowStartReceipts.id, workflowResourceRuns.id)
      )
      .where(eq(workflowResourceRuns.id, id))
      .get();
    // Only an App's runs are what its workflow queries answer.
    if (run?.invokerType !== "app") {
      return;
    }
    const object = appObject(env, appIdSchema.parse(run.invokerId));
    await object.workflowRunsChanged(run.principal);
    if (run.asking === 1) {
      await object.workflowDecisionsChanged();
    }
  } catch (error) {
    log.warn("workflow.query_followers_not_told", {
      runId: id,
      ...errorFields(error),
    });
  }
};

/**
 * Tells the live queries of the App that started independent run `id`, if
 * an App did, that one of the run's decisions opened, closed or was
 * answered: every connection following the App's decision queries
 * (`workflows.<alias>.queries.decisions` and `.decision`) reads them
 * again, as its person, since whom a decision asks isn't whom it started
 * for. The signal names no run nor decision and carries nothing: each
 * read answers only what its person may answer now. Best effort, after
 * the change is written, as `tellQueryFollowers` is.
 */
export const tellDecisionFollowers = async (
  env: Env,
  id: string
): Promise<void> => {
  try {
    const receipt = await drizzle(env.DB)
      .select({
        invokerType: workflowStartReceipts.invokerType,
        invokerId: workflowStartReceipts.invokerId,
      })
      .from(workflowStartReceipts)
      .where(eq(workflowStartReceipts.id, id))
      .get();
    if (receipt?.invokerType !== "app") {
      return;
    }
    await appObject(
      env,
      appIdSchema.parse(receipt.invokerId)
    ).workflowDecisionsChanged();
  } catch (error) {
    log.warn("workflow.decision_followers_not_told", {
      runId: id,
      ...errorFields(error),
    });
  }
};

import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxed, outboxedIfChanged } from "../audit/outbox.ts";
import type { Acting } from "../auth/identity.ts";
import {
  workflowResourceRunControls,
  workflowResourceRunTerminations,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import {
  markResourceRunStopped,
  runEngine,
  tellRunFollowersOf,
} from "./engine.ts";
import {
  settleCancels,
  applyResourceControl,
} from "./resource-run-controls.ts";
import type { RunRow } from "./resource-run-rows.ts";
import {
  runOf,
  runEntry,
  repairAfterMs,
  maxStartBackoffMs,
  owedTermination,
} from "./resource-run-rows.ts";
import { projectResourceRun, resourceRunFor } from "./resource-runs.ts";
import { requireWorkflowRole } from "./resources.ts";
import { tellQueryFollowers } from "./run-changes.ts";
import { unended } from "./runs.ts";

// Ending a run: by whoever may, for an App or a person that is going, and
// again while the engine hasn't confirmed it (threat model in
// resource-runs.ts).

/**
 * Cancels run `row` while it is still `starting`, the engine yet to
 * confirm it, so core's to end: its row first, audited with it, before
 * anything is asked of the engine. Whether it was still starting.
 */
const cancelStarting = async (
  env: Env,
  actor: AuditActor,
  row: RunRow,
  audited: boolean
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const now = new Date();
  const entry = runEntry(row, "workflow.run.terminated");
  const [cancelled] = await auditedBatch(env, db, [
    db
      .update(workflowResourceRuns)
      .set({
        status: "cancelled",
        endedAt: now,
        summaryRevision: sql`${workflowResourceRuns.summaryRevision} + 1`,
      })
      .where(
        and(
          eq(workflowResourceRuns.id, row.id),
          eq(workflowResourceRuns.status, "starting")
        )
      )
      .returning({ id: workflowResourceRuns.id }),
    ...(audited
      ? [
          outboxedIfChanged(db, {
            ...entry,
            actor,
            detail: { ...entry.detail, status: "cancelled" },
          }),
        ]
      : []),
    owedTermination(db, row.id, "cancelled", now),
  ]);
  if (cancelled.length > 0) {
    // A page's cancel of it settled, and audited, by how it ended.
    const ended = await runOf(env, row.id);
    if (ended !== undefined) {
      await settleCancels(env, ended);
    }
    await tellQueryFollowers(env, row.id);
    await tellRunFollowersOf(env, row.id);
  }
  return cancelled.length > 0;
};

/**
 * Tells the engine to terminate run `runId`, which core cancelled while it
 * was starting, and settles what it owed: once the engine confirms (it
 * terminates an instance it has, and has nothing to do for one it hasn't
 * or that has ended), the termination is no longer kept. Throws as the
 * engine refuses, the termination kept for the repair.
 */
const sendTermination = async (env: Env, runId: string): Promise<void> => {
  await runEngine(env).terminate(runId);
  await drizzle(env.DB)
    .delete(workflowResourceRunTerminations)
    .where(eq(workflowResourceRunTerminations.runId, runId));
};

/**
 * Stops run `row`, which hasn't ended, as `actor` asks, audited under
 * them: whoever asks has been decided already (`terminateResourceRun`, a
 * builder's; a page's cancel, apps/pages/workflows.ts, the run's person's; a
 * lookup's, teammates/lookup.ts, of the run it started itself).
 * See `terminateResourceRun` for how a run still starting is ended.
 */
export const stopResourceRun = async (
  env: Env,
  actor: AuditActor,
  row: RunRow,
  /**
   * Whether this stop audits itself: a page's cancel is audited once, as
   * its receipt settles (`settleCancels`), however often it is applied.
   */
  audited = true
): Promise<void> => {
  if (
    row.status === "starting" &&
    (await cancelStarting(env, actor, row, audited))
  ) {
    try {
      await sendTermination(env, row.id);
    } catch (error) {
      // Cancelled all the same: the repair tells the engine.
      log.error("workflow.resource_run_terminate_failed", {
        runId: row.id,
        ...errorFields(error),
      });
    }
    return;
  }
  // Audited as asked, under whoever asked, before the engine hears of it:
  // whatever fails from here on, the log says who stopped the run. The end
  // is audited as it is projected (`workflow.run.cancelled`). A page's
  // cancel is audited as its receipt settles.
  if (audited) {
    const db = drizzle(env.DB);
    await auditedBatch(env, db, [
      outboxed(db, {
        ...runEntry(row, "workflow.run.stop_requested"),
        actor,
      }),
    ]);
  }
  // First, in the run's object, the stop's record (run-object.ts,
  // `markStopped`): from then on no attempt of the run holds, so none of
  // its calls is taken, and should the engine refuse the terminate below,
  // or this request die, the object terminates the run itself on its next
  // alarm, seconds on, with no repair to wait for.
  const marked = await markResourceRunStopped(env, row.id);
  try {
    await runEngine(env).terminate(row.id);
  } catch (error) {
    // Unmarked (the engine has no journal of it), nothing will stop it:
    // the caller hears so.
    if (marked !== "marked") {
      throw error;
    }
    log.error("workflow.resource_run_terminate_failed", {
      runId: row.id,
      ...errorFields(error),
    });
    return;
  }
  // The engine took the terminate: the row is left to the end's
  // notification if this lookup can't be read.
  let live: Awaited<ReturnType<ReturnType<typeof runEngine>["status"]>>;
  try {
    live = await runEngine(env).status(row.id);
  } catch (error) {
    log.error("workflow.resource_run_status_failed", {
      runId: row.id,
      ...errorFields(error),
    });
  }
  if (live?.status === "terminated") {
    // The end the engine confirms in answer to this, at once (no
    // sequence): an ended run never changes again, so no later
    // notification can be newer. A run that ended on its own first is
    // left to its end's notification, which carries when it ended: the
    // status doesn't, and taken now its row would say this call's time.
    await projectResourceRun(env, row.id, {
      status: live.status,
      at: Date.now(),
    });
  }
};

/**
 * How long a stop an archive asked for is left to the engine before a
 * later pass asks again: a crash between asking and sending never leaves
 * the run unstopped.
 */
export const stopRetryMs = 5 * 60 * 1000;

/**
 * That run's stop is due, as SQL: still not ended, and never asked, or
 * asked longer than `stopRetryMs` ago.
 */
const stopDue = (): SQL | undefined =>
  and(
    inArray(workflowResourceRuns.status, unended),
    or(
      isNull(workflowResourceRuns.stopRequestedAt),
      lte(
        workflowResourceRuns.stopRequestedAt,
        new Date(Date.now() - stopRetryMs)
      )
    )
  );

/**
 * Claims run `id`'s stop, if it is due, for the pass that asks: a later
 * pass, or another's, never asks it again meanwhile. When it was claimed,
 * or `undefined` when there is nothing to stop.
 */
const claimStop = async (env: Env, id: string): Promise<Date | undefined> => {
  const claimedAt = new Date();
  const [claimed] = await drizzle(env.DB)
    .update(workflowResourceRuns)
    .set({ stopRequestedAt: claimedAt })
    .where(and(eq(workflowResourceRuns.id, id), stopDue()))
    .returning({ id: workflowResourceRuns.id });
  return claimed === undefined ? undefined : claimedAt;
};

/**
 * Lets go of the stop of run `id` claimed at `claimedAt`, which failed, so
 * the next pass asks it: never of a later pass's that took the run since,
 * nor of a run that ended meanwhile, which takes no more writes.
 */
const releaseStop = async (
  env: Env,
  id: string,
  claimedAt: Date
): Promise<void> => {
  await drizzle(env.DB)
    .update(workflowResourceRuns)
    .set({ stopRequestedAt: null })
    .where(
      and(
        eq(workflowResourceRuns.id, id),
        inArray(workflowResourceRuns.status, unended),
        eq(workflowResourceRuns.stopRequestedAt, claimedAt)
      )
    );
};

/**
 * Stops the unfinished runs of independent workflows that App `app`'s
 * pages or code started (their start receipt names the App as invoker),
 * created by `before`, while the App is archived (apps/status.ts): at most
 * `limit`, oldest first, each as a builder's stop is, audited under
 * `actor`. A stop that fails is logged and left to the next pass. Answers
 * how many it asked to stop, and how many of those failed.
 */
export const stopRunsStartedBy = async (
  env: Env,
  actor: AuditActor,
  app: string,
  before: Date,
  limit: number
): Promise<{ asked: number; failed: string[] }> => {
  if (limit <= 0) {
    return { asked: 0, failed: [] };
  }
  const rows = await drizzle(env.DB)
    .select({ run: workflowResourceRuns })
    .from(workflowResourceRuns)
    .innerJoin(
      workflowStartReceipts,
      eq(workflowStartReceipts.id, workflowResourceRuns.id)
    )
    .where(
      and(
        eq(workflowStartReceipts.invokerType, "app"),
        eq(workflowStartReceipts.invokerId, app),
        stopDue(),
        lte(workflowResourceRuns.createdAt, before),
        sql`EXISTS (SELECT 1 FROM apps WHERE apps.id = ${app} AND apps.archived_at IS NOT NULL)`
      )
    )
    .orderBy(asc(workflowResourceRuns.createdAt), asc(workflowResourceRuns.id))
    .limit(limit);
  const failed = await Promise.all(
    rows.map(async ({ run }): Promise<boolean> => {
      const claimedAt = await claimStop(env, run.id);
      if (claimedAt === undefined) {
        return false;
      }
      try {
        await stopResourceRun(env, actor, run);
        return false;
      } catch (error) {
        log.error("workflow.archive_stop_failed", {
          runId: run.id,
          appId: app,
          ...errorFields(error),
        });
        await releaseStop(env, run.id, claimedAt);
        return true;
      }
    })
  );
  return {
    asked: rows.length,
    failed: rows.flatMap(({ run }, at) =>
      failed[at] === true ? [run.id] : []
    ),
  };
};

/**
 * Stops the unfinished runs of independent workflows that ran for
 * `personId` (their principal), as an admin erased them (core's
 * organization/erasure/person-erasure.ts): each as a builder's stop is,
 * audited under `actor`, claimed first so no pass asks it twice. A stop that
 * fails is logged and left to the next pass. Answers how many it asked to
 * stop, and how many unfinished runs of theirs no stop was taken for yet
 * (`stopTakenAt`): never asked, or claimed by a pass that may have died
 * before sending it, which a pass asks again once the claim is old
 * (`stopDue`).
 */
export const stopRunsFor = async (
  env: Env,
  actor: AuditActor,
  personId: string
): Promise<{ asked: number; unasked: number }> => {
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(workflowResourceRuns)
    .where(and(eq(workflowResourceRuns.principalId, personId), stopDue()))
    .orderBy(asc(workflowResourceRuns.createdAt), asc(workflowResourceRuns.id));
  let asked = 0;
  for (const run of rows) {
    // oxlint-disable-next-line no-await-in-loop -- one run at a time
    const claimedAt = await claimStop(env, run.id);
    if (claimedAt === undefined) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one run at a time
      await stopResourceRun(env, actor, run);
      // Only on a run still going: one that ended needs no stop.
      // oxlint-disable-next-line no-await-in-loop -- one run at a time
      await db
        .update(workflowResourceRuns)
        .set({ stopTakenAt: new Date() })
        .where(
          and(
            eq(workflowResourceRuns.id, run.id),
            inArray(workflowResourceRuns.status, unended)
          )
        );
      asked += 1;
    } catch (error) {
      log.error("workflow.erasure_stop_failed", {
        runId: run.id,
        ...errorFields(error),
      });
      // oxlint-disable-next-line no-await-in-loop -- one run at a time
      await releaseStop(env, run.id, claimedAt);
    }
  }
  const [left] = await db
    .select({ count: sql<number>`count(*)` })
    .from(workflowResourceRuns)
    .where(
      and(
        eq(workflowResourceRuns.principalId, personId),
        inArray(workflowResourceRuns.status, unended),
        isNull(workflowResourceRuns.stopTakenAt)
      )
    );
  return { asked, unasked: left?.count ?? 0 };
};

/**
 * That an independent run App `app` started still has a stop claimed for
 * it that hasn't ended it (`stopRunsStartedBy`): one in flight, or one
 * whose sender died between the claim and the send. Read by the statement
 * it is part of, so a write can wait for these where it lands
 * (apps/removal.ts).
 */
export const stopsUnsettledSql = (app: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${workflowResourceRuns} INNER JOIN ${workflowStartReceipts} ON ${workflowStartReceipts.id} = ${workflowResourceRuns.id} WHERE ${and(
    eq(workflowStartReceipts.invokerType, "app"),
    eq(workflowStartReceipts.invokerId, app),
    inArray(workflowResourceRuns.status, unended),
    isNotNull(workflowResourceRuns.stopRequestedAt)
  )})`;

/**
 * Whether App `app` has a stop unsettled (`stopsUnsettledSql`). A restore
 * waits for these (apps/status.ts).
 */
export const stopsUnsettled = async (
  env: Env,
  app: string
): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ unsettled: number }>(
    sql`SELECT ${stopsUnsettledSql(app)} AS unsettled`
  );
  return row?.unsettled === 1;
};

/**
 * Asks the engine to stop run `runId` for cancel receipt `receiptId` (a
 * page's, apps/pages/workflows.ts), as `actor`, unless it ended already,
 * then settles the receipt once the run has ended (`settleCancels`); one
 * whose end isn't told yet stays admitted until it is. Stopping is
 * idempotent, so a cancel whose answer was lost, or whose stop failed, is
 * applied again.
 */
export const applyCancel = async (
  env: Env,
  receipt: {
    readonly id: string;
    readonly appId: string;
    readonly principalId: string;
  },
  runId: string
): Promise<void> => {
  const before = await runOf(env, runId);
  if (before !== undefined && unended.includes(before.status)) {
    const actor: AuditActor = {
      type: "app",
      appId: appIdSchema.parse(receipt.appId),
      part: "page",
    };
    // Noted as asked before the engine is, so the run's end, which the
    // engine may tell before this call goes on, finds the receipt asked
    // and settles it applied (`settleCancels`), audited then, once.
    const asked = new Date();
    const db = drizzle(env.DB);
    await db
      .update(workflowResourceRunControls)
      .set({ stopRequestedAt: asked })
      .where(
        and(
          eq(workflowResourceRunControls.id, receipt.id),
          eq(workflowResourceRunControls.state, "admitted"),
          isNull(workflowResourceRunControls.stopRequestedAt)
        )
      );
    await stopResourceRun(env, actor, before, false);
  }
  const after = await runOf(env, runId);
  // Still running (the engine took the stop, its end not yet told): left
  // admitted, settled as the run's end is projected (`settleCancels`).
  if (after === undefined || unended.includes(after.status)) {
    return;
  }
  await settleCancels(env, after);
};

/**
 * How long a page's cancel stays admitted before the repair first applies
 * it (its `next_at` as written, apps/pages/workflows.ts): the request that
 * admitted it applies it at once, unless its stop failed.
 */
export const cancelRepairAfterMs = 60_000;

/** Most admitted controls one repair applies. */
const controlsPerRepair = 20;

/**
 * Applies again the page controls left admitted (a cancel whose stop
 * failed, a pause or resume the engine hasn't confirmed, or whose request
 * ended first), those due first, as the App asked them:
 * each claimed by its count and backing off on its own as its stop keeps
 * failing, so one the engine always refuses never crowds out newer ones.
 * Never given up, as an owed termination isn't: its run is left to end.
 */
const repairAdmittedControls = async (env: Env, now: Date): Promise<void> => {
  const db = drizzle(env.DB);
  const due = await db
    .select()
    .from(workflowResourceRunControls)
    .where(
      and(
        eq(workflowResourceRunControls.state, "admitted"),
        lte(workflowResourceRunControls.nextAt, now)
      )
    )
    .orderBy(asc(workflowResourceRunControls.nextAt))
    .limit(controlsPerRepair);
  for (const control of due) {
    const { id, runId, appId, principalId, attempts } = control;
    const backoff = Math.min(repairAfterMs * 2 ** attempts, maxStartBackoffMs);
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    const claimed = await db
      .update(workflowResourceRunControls)
      .set({
        attempts: attempts + 1,
        nextAt: new Date(now.getTime() + backoff),
      })
      .where(
        and(
          eq(workflowResourceRunControls.id, id),
          eq(workflowResourceRunControls.state, "admitted"),
          eq(workflowResourceRunControls.attempts, attempts)
        )
      )
      .returning({ id: workflowResourceRunControls.id });
    if (claimed.length === 0) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await (control.kind === "cancel"
        ? applyCancel(env, { id, appId, principalId }, runId)
        : applyResourceControl(env, control));
    } catch (error) {
      log.error("workflow.resource_run_control_failed", {
        runId,
        kind: control.kind,
        ...errorFields(error),
      });
    }
  }
};

/** Most owed terminations one repair sends. */
const terminationsPerRepair = 50;

/**
 * Applies the page controls left admitted (`repairAdmittedControls`), then
 * sends again the terminations core still owes the engine, those due
 * first, each backing off on its own as the engine refuses it (claimed by
 * its count, so two repairs never send one at once). Never given up: an
 * instance made before its cancel would otherwise keep its lease, or
 * sleep on to its alarm. From the clock, at `now`.
 */
export const repairResourceTerminations = async (
  env: Env,
  now: Date = new Date()
): Promise<void> => {
  await repairAdmittedControls(env, now);
  const db = drizzle(env.DB);
  const owed = await db
    .select()
    .from(workflowResourceRunTerminations)
    .where(lte(workflowResourceRunTerminations.nextAt, now))
    .orderBy(asc(workflowResourceRunTerminations.nextAt))
    .limit(terminationsPerRepair);
  for (const { runId, attempts } of owed) {
    const backoff = Math.min(repairAfterMs * 2 ** attempts, maxStartBackoffMs);
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    const claimed = await db
      .update(workflowResourceRunTerminations)
      .set({
        attempts: attempts + 1,
        nextAt: new Date(now.getTime() + backoff),
      })
      .where(
        and(
          eq(workflowResourceRunTerminations.runId, runId),
          eq(workflowResourceRunTerminations.attempts, attempts)
        )
      )
      .returning({ runId: workflowResourceRunTerminations.runId });
    if (claimed.length === 0) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await sendTermination(env, runId);
    } catch (error) {
      log.error("workflow.resource_run_terminate_failed", {
        runId,
        ...errorFields(error),
      });
    }
  }
};

/**
 * Stops run `runId` of workflow `id` for `by`, a builder of it (an admin
 * builds every workflow), audited under `by`. The way to end a run that
 * waits long, or never started, before the workflow can be deleted.
 * `workflow.run_ended` for a run that has ended already.
 *
 * A run still starting is core's to end: its row ends cancelled first,
 * and only then is the engine told, so a start sent before the cancel
 * that makes an instance since is terminated, and one that makes it later
 * still runs nothing: each activation reads the row first (`loadedRun`).
 * The engine told first, a start between its answer and the row's write
 * would run on behind a row about to say cancelled. The termination the
 * engine is told is kept with the cancel until it confirms, the repair
 * sending it again (`repairResourceTerminations`), so an instance made
 * before the cancel never keeps its lease or alarm. A run the engine has
 * is the engine's to end: it terminates it, and the row takes the end the
 * engine confirms. Its stop is marked in its object first
 * (`stopResourceRun`): its calls are refused from then on, and should the
 * engine refuse the terminate, the object terminates it within seconds,
 * so the stop is answered and never lost.
 */
export const terminateResourceRun = async (
  env: Env,
  by: Acting,
  id: unknown,
  runId: unknown
): Promise<WorkflowResourceRun> => {
  const workflow = await requireWorkflowRole(env, by, id, "builder");
  const row = typeof runId === "string" ? await runOf(env, runId) : undefined;
  if (row?.workflowResourceId !== workflow.id) {
    throw workflowResourceErrors.create("workflow.run_unavailable");
  }
  if (!unended.includes(row.status)) {
    throw workflowResourceErrors.create("workflow.run_ended");
  }
  await stopResourceRun(env, actorOf(by), row);
  return await resourceRunFor(env, by, workflow.id, row.id);
};

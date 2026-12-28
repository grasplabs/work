import { appIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, asc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { mayDispatchForMember } from "../apps/access.ts";
import { mayReadWorkflowData, sourceWalkDepth } from "../apps/provenance.ts";
import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { memberMayAct } from "../auth/membership-sql.ts";
import {
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { rowsPerAlarm, runDue } from "./clock-batch.ts";
import { runEngine, tellRunFollowersOf } from "./engine.ts";
import { settleCancels } from "./resource-run-controls.ts";
import type { RunRow } from "./resource-run-rows.ts";
import {
  runOf,
  receiptOf,
  runEntry,
  repairAfterMs,
  maxStartBackoffMs,
  owedTermination,
} from "./resource-run-rows.ts";
import { tellQueryFollowers } from "./run-changes.ts";

// Sending a run's start to the engine, and sending it again while the
// engine hasn't confirmed it (threat model in resource-runs.ts).

/** A receipt can outlive the access its person had at admission. */
const startSourcesReadable = async (env: Env, row: RunRow): Promise<boolean> =>
  await mayReadWorkflowData(env, row.workflowResourceId, row.principalId);

/** Sends `row`'s start to the engine; throws when the engine didn't take it. */
const sendStart = async (
  env: Env,
  row: RunRow,
  input: string | null | undefined
): Promise<void> => {
  if (input === null || input === undefined) {
    // Nothing to start it with: the repair marks it failed.
    throw new Error(`Run ${row.id}'s receipt holds no input`);
  }
  await runEngine(env).createResource({
    id: row.id,
    pinned: {
      workflow: workflowResourceIdSchema.parse(row.workflowResourceId),
      version: row.version,
      manifest: row.manifestHash,
    },
    input: z.json().parse(JSON.parse(input)),
  });
};

/**
 * Sends the start of the run receipt `id` admitted to the engine, while
 * its row says it is still starting: the engine takes a start once, so
 * sending it again is safe. Answers the run's ID, which every admitted
 * start has. A start the engine didn't take is left to the repair
 * (`repairResourceStarts`).
 */
export const startResourceRun = async (
  env: Env,
  id: string
): Promise<string> => {
  // One read per start, fetching the input only while it can be sent.
  const admitted = await drizzle(env.DB)
    .select({ row: workflowResourceRuns, input: workflowStartReceipts.input })
    .from(workflowResourceRuns)
    .leftJoin(
      workflowStartReceipts,
      and(
        eq(workflowStartReceipts.id, workflowResourceRuns.id),
        eq(workflowResourceRuns.status, "starting")
      )
    )
    .where(eq(workflowResourceRuns.id, id))
    .get();
  if (admitted === undefined) {
    throw new Error(`Start ${id} admitted no run`);
  }
  const { row, input } = admitted;
  if (row.status === "starting") {
    try {
      // A repeated request may find an instance whose first notification
      // is still in flight. Only repair can abandon it, after asking the
      // engine.
      if (await startSourcesReadable(env, row)) {
        await sendStart(env, row, input);
      }
    } catch (error) {
      log.error("workflow.resource_run_start_failed", {
        runId: row.id,
        ...errorFields(error),
      });
    }
  }
  return row.id;
};

/** The most times the repair sends one run's start. */
const maxStartAttempts = 8;
/**
 * How long a run may say `starting` before it is marked failed: well under
 * the shortest run retention a deployment may set (a day), so the engine
 * still holds the record or tombstone of any instance a start created, and
 * a start sent again can't make a second one.
 */
const maxStartingMs = 6 * 3_600_000;

/**
 * Marks a run that never started failed, from `now`, once: it holds its
 * workflow's deletion no more, and its receipt's input goes with run
 * retention like any ended run's. The engine is owed a termination with
 * it: a start sent again just after the repair asked the engine may have
 * made an instance since, which reads the row before this commits.
 */
const startAbandoned = async (
  env: Env,
  row: RunRow,
  now: Date
): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(workflowResourceRuns)
      .set({
        status: "failed",
        endedAt: now,
        failureCode: "workflow.start_unconfirmed",
        summaryRevision: sql`${workflowResourceRuns.summaryRevision} + 1`,
      })
      .where(
        and(
          eq(workflowResourceRuns.id, row.id),
          eq(workflowResourceRuns.status, "starting")
        )
      ),
    outboxedIfChanged(db, {
      ...runEntry(row, "workflow.run.failed"),
      detail: {
        ...runEntry(row, "workflow.run.failed").detail,
        reason: "workflow.start_unconfirmed",
        attempts: row.startAttempts,
      },
    }),
    owedTermination(db, row.id, "failed", now),
  ]);
  // A page's pause, resume or cancel of it, superseded by the failed end
  // now, as any end settles them (`settleCancels`): none stays admitted
  // behind a run that never started until the next repair.
  const ended = await runOf(env, row.id);
  if (ended !== undefined) {
    await settleCancels(env, ended);
  }
  await tellQueryFollowers(env, row.id);
  await tellRunFollowersOf(env, row.id);
};

/**
 * Whether run `runId`'s start may no longer be sent for the App its
 * receipt names, as a start would be decided now: the App archived, or
 * its person no longer able to use it, their membership, role, teams
 * and access to the App's sources checked now. A start no App made passes.
 */
const appRefusesStart = async (env: Env, runId: string): Promise<boolean> => {
  const db = drizzle(env.DB);
  const receipt = await db
    .select({
      app: workflowStartReceipts.invokerId,
      principal: workflowStartReceipts.principalId,
      member: sql<number>`${memberMayAct(workflowStartReceipts.principalId)}`,
    })
    .from(workflowStartReceipts)
    .where(
      and(
        eq(workflowStartReceipts.id, runId),
        eq(workflowStartReceipts.invokerType, "app")
      )
    )
    .get();
  if (receipt === undefined) {
    return false;
  }
  // Repair requires an organization member, even for a staff account.
  return (
    receipt.member !== 1 ||
    !(await mayDispatchForMember(
      env,
      receipt.principal,
      appIdSchema.parse(receipt.app)
    ))
  );
};

/**
 * One repair of run `row`, still starting: the engine asked first. A run
 * it has is the engine's from then on: its row moves off `starting`, and
 * nothing more. Even one the engine says has ended waits for that end's
 * notification, which carries when it ended (the status doesn't): ended
 * now, its row would say the repair's time, and never change again.
 * Otherwise resend only with current access. Lost access, or reaching
 * {@link maxStartAttempts} tries or {@link maxStartingMs}, ends it failed.
 */
const repairStart = async (env: Env, row: RunRow, now: Date): Promise<void> => {
  const backoff = Math.min(
    repairAfterMs * 2 ** row.startAttempts,
    maxStartBackoffMs
  );
  const pastStarting = now.getTime() - row.createdAt.getTime() > maxStartingMs;
  let live: Awaited<ReturnType<ReturnType<typeof runEngine>["status"]>>;
  let abandon = pastStarting || row.startAttempts >= maxStartAttempts;
  try {
    live = await runEngine(env).status(row.id);
    // A lookup outage backs off without spending a send attempt. Only
    // check access for a start the engine hasn't already taken.
    if (live === undefined && !abandon) {
      abandon =
        (await appRefusesStart(env, row.id)) ||
        !(await startSourcesReadable(env, row));
    }
  } catch (error) {
    // Past its time to start, the run is abandoned all the same: the
    // termination that owes the engine (`startAbandoned`) ends any instance
    // it had, so an engine whose lookup keeps failing never keeps a run
    // starting, or its workflow undeletable, for good.
    if (pastStarting) {
      await startAbandoned(env, row, now);
      throw error;
    }
    // A lookup failed. The start is neither sent nor counted, but yields
    // its place in the queue until its backoff is over.
    await drizzle(env.DB)
      .update(workflowResourceRuns)
      .set({ nextStartAt: new Date(now.getTime() + backoff) })
      .where(
        and(
          eq(workflowResourceRuns.id, row.id),
          eq(workflowResourceRuns.status, "starting"),
          eq(workflowResourceRuns.startAttempts, row.startAttempts)
        )
      );
    throw error;
  }
  if (live !== undefined) {
    await drizzle(env.DB)
      .update(workflowResourceRuns)
      .set({
        status: "running",
        summaryRevision: sql`${workflowResourceRuns.summaryRevision} + 1`,
      })
      .where(
        and(
          eq(workflowResourceRuns.id, row.id),
          eq(workflowResourceRuns.status, "starting")
        )
      );
    await tellQueryFollowers(env, row.id);
    // Its object wrote the run before core took it as running.
    await tellRunFollowersOf(env, row.id);
    return;
  }
  if (abandon) {
    await startAbandoned(env, row, now);
    return;
  }
  // Claimed by its count, so two repairs never send it at once.
  const claimed = await drizzle(env.DB)
    .update(workflowResourceRuns)
    .set({
      startAttempts: row.startAttempts + 1,
      nextStartAt: new Date(now.getTime() + backoff),
    })
    .where(
      and(
        eq(workflowResourceRuns.id, row.id),
        eq(workflowResourceRuns.status, "starting"),
        eq(workflowResourceRuns.startAttempts, row.startAttempts)
      )
    )
    .returning({ id: workflowResourceRuns.id });
  if (claimed.length > 0) {
    const receipt = await receiptOf(env, row.id);
    await sendStart(env, row, receipt?.input);
  }
};

/**
 * Repairs runs still `starting` a minute after their receipt (core
 * stopped between the receipt and the engine, or the engine refused),
 * those due first: each backs off on its own, so runs that can't start
 * don't keep newer ones from their turn, and end failed (`repairStart`).
 * From the clock, at `now`.
 */
export const repairResourceStarts = async (
  env: Env,
  now: Date = new Date()
): Promise<Date | undefined> => {
  const stale = await drizzle(env.DB)
    .select()
    .from(workflowResourceRuns)
    .where(
      and(
        eq(workflowResourceRuns.status, "starting"),
        lt(
          workflowResourceRuns.createdAt,
          new Date(now.getTime() - repairAfterMs)
        ),
        or(
          isNull(workflowResourceRuns.nextStartAt),
          lte(workflowResourceRuns.nextStartAt, now)
        )
      )
    )
    .orderBy(
      asc(
        sql`coalesce(${workflowResourceRuns.nextStartAt}, ${workflowResourceRuns.createdAt})`
      )
    )
    .limit(rowsPerAlarm + 1);
  return await runDue(
    env,
    now,
    "resource_starts",
    stale,
    (row) =>
      row.nextStartAt ?? new Date(row.createdAt.getTime() + repairAfterMs),
    async (counted, row) => {
      try {
        await repairStart(counted, row, now);
        return true;
      } catch (error) {
        log.error("workflow.resource_run_repair_failed", {
          runId: row.id,
          ...errorFields(error),
        });
      }
      return false;
    },
    // A repair reuses the frozen receipt. Even abandonment settles only
    // a cancel and one pending pause or resume, including their drains.
    // A missing instance can require a full walk for both the App and
    // the workflow before it can be resent, one query per level.
    { queriesPerRow: 64 + 2 * sourceWalkDepth }
  );
};

import { errorFields, log } from "@grasp-os/shared/log";
import { asc, eq, lte } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { keepAuditEvent } from "../audit-outbox.ts";
import { workflowRunWakes } from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { rowsPerAlarm, runDue } from "./clock-batch.ts";
import { runEngine } from "./engine.ts";

// The wakes core owes runs that wait: on an answer to one of their
// decisions (src/decisions/), or on a model's answer (ai-waits.ts). A wake
// is an engine event that carries nothing: it only tells the run to look
// again, so whatever sends it, nothing it carries is taken. Threat model:
//
// - A lost wake must never be a lost decision. A wake is owed from the
//   moment the decision is recorded: its row is written in the same D1
//   batch as a decision's answer, so no answer stands without it; a wake
//   that finds nothing decided costs the run steps of its own, outside its
//   allowance, only on a decision's wait (step-waits.ts, `uncountedWaits`).
// - A wake the engine will never take (the run's inbox full, say) is
//   given up at once, and one that can't get through at all after a
//   bounded number of tries: both logged as errors, the run's timed
//   checks and the decision's deadline being the backstop.
// - Each row is sent at once, and again by the per-minute repair
//   (`repairWakes`) until the engine takes it: a crash, a deploy or an
//   engine that can't be reached delays a wake, never loses it.
// - A wake taken twice is one event: the row's ID is the engine's
//   delivery key, and the engine takes a key once (`duplicate`).
// - A run that has ended, or that the engine has no record of, takes no
//   wake, which settles it: a wake can't revive a cancelled run, and the
//   engine refuses its effects after its end anyway.
// - A forged or stray event of a wake's type wakes a run for nothing: the
//   run finds nothing decided, and waits again for the time it had left
//   (`RunHost.waitForDecision`).

/** A wake a run is owed. */
export interface Wake {
  /** The delivery's key: the engine takes it once. */
  id: string;
  /** The run, as the engine knows it. */
  runId: string;
  /** The event type the run's wait waits for. */
  type: string;
}

/** How long a wake is left to the request that owed it. */
const repairAfterMs = 30_000;

/** The longest the repair waits before sending a wake again. */
const maxRepairMs = 60 * 60 * 1000;

/**
 * How often the repair sends a wake before giving it up: some 15 hours of
 * an engine that can't be reached, at its backoff.
 */
const maxRetries = 20;

/**
 * The statement that owes `wake`, if `when` holds as it runs; for a batch
 * with what the wake is for. Owed once: the same wake owed again is the
 * row that stands.
 */
export const oweWake = (
  db: DrizzleD1Database,
  wake: Wake,
  when: SQL,
  { now = Date.now() }: { now?: number } = {}
) =>
  insertWhere(
    db,
    workflowRunWakes,
    {
      id: wake.id,
      resourceRunId: wake.runId,
      type: wake.type,
      createdAt: new Date(now),
      retryAt: new Date(now + repairAfterMs),
      retries: 0,
    },
    when
  ).onConflictDoNothing();

/** Settles the wake `id`: nothing is owed by it any more. */
const settle = async (db: DrizzleD1Database, id: string): Promise<void> => {
  await db.delete(workflowRunWakes).where(eq(workflowRunWakes.id, id));
};

/**
 * Sends the wake `id`, if it is still owed, and settles it once the
 * engine took it (or its run takes none). One the engine refuses for good (its run's inbox full, say) is given up
 * at once, and logged as an error: the run's own timed checks, or the
 * decision's deadline, are left to find what it would have told. Never
 * throws: a failure, of the engine or of the database, is logged, and the
 * row stays for the repair, so the request that owed it answers as what
 * it recorded. Answers whether the engine took it.
 */
export const sendWake = async (env: Env, id: string): Promise<boolean> => {
  try {
    const db = drizzle(env.DB);
    const wake = await db
      .select()
      .from(workflowRunWakes)
      .where(eq(workflowRunWakes.id, id))
      .get();
    if (wake === undefined) {
      return false;
    }
    const runId = wake.resourceRunId;
    const sent = await runEngine(env).sendEvent(runId, wake.type, wake.id);
    if (sent === "refused") {
      log.error("workflow.wake_refused", { runId, wake: wake.id });
      await settle(db, wake.id);
      return false;
    }
    await settle(db, wake.id);
    return true;
  } catch (error) {
    log.warn("workflow.wake_failed", { wake: id, ...errorFields(error) });
    return false;
  }
};

/**
 * Sends every wake that is due again, oldest due first: one the request
 * that owed it didn't get through (a crash, an engine that couldn't be
 * reached). Each is put off before it is sent, further each time, so one
 * the engine keeps refusing falls behind newer ones; one that still hasn't
 * got through after {@link maxRetries} sends is given up, logged as an
 * error. From the per-minute cron, for the minute `at` it runs for.
 */
export const repairWakes = async (
  env: Env,
  at = new Date()
): Promise<Date | undefined> => {
  const now = at.getTime();
  const due = await drizzle(env.DB)
    .select()
    .from(workflowRunWakes)
    .where(lte(workflowRunWakes.retryAt, new Date(now)))
    .orderBy(asc(workflowRunWakes.retryAt), asc(workflowRunWakes.id))
    .limit(rowsPerAlarm + 1);
  return await runDue(
    env,
    at,
    "wakes",
    due,
    (wake) => wake.retryAt,
    async (counted, wake) => {
      const db = drizzle(counted.DB);
      try {
        if (wake.retries >= maxRetries) {
          log.error("workflow.wake_given_up", {
            runId: wake.resourceRunId,
            wake: wake.id,
            retries: wake.retries,
          });
          await settle(db, wake.id);
          return true;
        }
        await db
          .update(workflowRunWakes)
          .set({
            retries: wake.retries + 1,
            retryAt: new Date(
              now + Math.min(repairAfterMs * 2 ** wake.retries, maxRepairMs)
            ),
          })
          .where(eq(workflowRunWakes.id, wake.id));
        // A run the repair woke is on the record: the request that owed
        // the wake didn't get it through, so this is the platform acting
        // on the run, after the fact.
        if (await sendWake(counted, wake.id)) {
          await keepAuditEvent(counted, db, {
            actor: { type: "system" },
            action: "workflow.wake.repaired",
            target: { type: "workflow_run", id: wake.resourceRunId },
            detail: { wake: wake.id, retries: wake.retries + 1 },
          });
        }
      } catch (error) {
        log.error("workflow.wake_repair_failed", {
          runId: wake.resourceRunId,
          wake: wake.id,
          ...errorFields(error),
        });
        return false;
      }
      return true;
    },
    // Retry, read, settle, audit and its three drain queries.
    { queriesPerRow: 7, concurrency: 4 }
  );
};

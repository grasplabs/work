import { errorFields, log } from "@grasp-os/shared/log";

import { teammateObject } from "../platform/durable-objects.ts";

interface Pending {
  teammate_id: string;
  kind: string;
  lookup: string;
  operation_id: string;
  attempts: number;
}
const handoff = async (env: Env, job: Pending, now: number) => {
  const {
    teammate_id: id,
    kind,
    lookup,
    operation_id: operation,
    attempts,
  } = job;
  let delay = 0;
  let done = false;
  const timeout = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => {
    timeout.reject(new Error("Cleanup timed out"));
  }, 2000);
  try {
    done = await Promise.race([
      teammateObject(env, id).cleanup(job),
      timeout.promise,
    ]);
  } catch (error) {
    delay = [5000, 15_000, 45_000][attempts] ?? 60_000;
    if (attempts >= 4) {
      log.error("teammate.cleanup_failed", {
        teammateId: id,
        ...errorFields(error),
      });
    }
  } finally {
    clearTimeout(timer);
  }
  await env.DB.prepare(
    "update teammate_erasures set phase=?,completed_at=?,next_at=?,attempts=? where teammate_id=? and kind=? and lookup=? and operation_id=? and phase='pending'"
  )
    .bind(
      done ? "done" : "pending",
      done ? now : null,
      done ? null : now + delay,
      delay ? attempts + 1 : 0,
      id,
      kind,
      lookup,
      operation
    )
    .run();
};
/**
 * Hands each teammate what it must erase of a person or an address, those due
 * first. Answers how many handoffs last failed and are still owed, those a
 * run doesn't reach for their back-off included: a run with nothing due must
 * not read as if all went well.
 */
export const cleanupTeammates = async (env: Env, at: Date): Promise<number> => {
  const now = at.getTime();
  const { results } = await env.DB.prepare(
    "select teammate_id,kind,lookup,operation_id,attempts from teammate_erasures where phase='pending' and next_at<=? order by next_at,teammate_id limit 20"
  )
    .bind(now)
    .all<Pending>();
  const worker = async () => {
    for (let job = results.shift(); job !== undefined; job = results.shift()) {
      // oxlint-disable-next-line no-await-in-loop -- four independent handoff lanes
      await handoff(env, job, now);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const failing = await env.DB.prepare(
    "select count(*) as count from teammate_erasures where phase='pending' and attempts>0"
  ).first<number>("count");
  return failing ?? 0;
};

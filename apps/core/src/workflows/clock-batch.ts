import { errorFields, log } from "@grasp-os/shared/log";
import { formatLimits } from "@grasp-os/workflow-schema/format";

import { drainQueries, isDrainQuery, isOutboxWrite } from "../audit-outbox.ts";
import { countingQueries, queriesPerInvocationMax } from "../db/d1.ts";

/** Charge background drains in full even when they finish after the task. */
export const countedWork = (env: Env) => {
  const counting = countingQueries(env.DB, (query) => !isDrainQuery(query));
  const drains = countingQueries(counting.db, isOutboxWrite);
  const counted = new Proxy(env, {
    get: (target, key): unknown =>
      key === "DB" ? drains.db : Reflect.get(target, key),
  });
  const spent = () => counting.queries() + drains.queries() * drainQueries;
  return { counted, spent };
};

/** Read one more than this to tell a full page from a backlog. */
export const rowsPerAlarm = 50;

// A connector event binding needs its approval, catalog contract, grant
// and approved listener. Other kinds need fewer. Allow another 64 for
// the fixed work (admission, engine handoff, failure and audit drains).
export const triggerStartQueries = 4 * formatLimits.bindings + 64;

/**
 * Reserve each row's full cost before starting it. Charge actual work
 * between groups. A failed page waits for the regular slot instead of
 * spinning on the same rows every five seconds.
 */
export const runDue = async <Row>(
  env: Env,
  at: Date,
  task: string,
  rows: readonly Row[],
  dueAt: (row: Row) => Date,
  run: (counted: Env, row: Row) => Promise<boolean>,
  {
    queriesPerRow,
    concurrency = 1,
  }: { queriesPerRow: number; concurrency?: number }
): Promise<Date | undefined> => {
  const [first] = rows;
  if (first === undefined) {
    return undefined;
  }
  const { counted, spent } = countedWork(env);
  // Include the page read.
  const queries = () => 1 + spent();
  const page = rows.slice(0, rowsPerAlarm);
  const started = Date.now();
  let processed = 0;
  let progressed = 0;
  while (processed < page.length) {
    const room = Math.floor(
      (queriesPerInvocationMax - queries()) / queriesPerRow
    );
    if (room < 1) {
      break;
    }
    const group = page.slice(
      processed,
      processed + Math.min(room, concurrency)
    );
    // oxlint-disable-next-line no-await-in-loop -- charge each group before starting the next
    const results = await Promise.all(
      group.map(async (row) => {
        try {
          return await run(counted, row);
        } catch (error) {
          log.error("workflow.clock_row_failed", {
            task,
            ...errorFields(error),
          });
          return false;
        }
      })
    );
    progressed += results.filter(Boolean).length;
    processed += group.length;
  }
  const deferred = rows.length - processed;
  log.info("workflow.clock_batch", {
    task,
    queries: queries(),
    processed,
    progressed,
    deferred,
    oldestDueMs: at.getTime() - dueAt(first).getTime(),
    elapsedMs: Date.now() - started,
  });
  return deferred > 0 && progressed > 0
    ? new Date(at.getTime() + 5000)
    : undefined;
};

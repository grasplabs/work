import { log } from "@grasp-os/shared/log";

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

/**
 * One oldest-first page in its own alarm. Check between small groups so
 * even the last group can finish its writes (300 queries left for at most
 * four starts, about 20 each). Unvisited rows stay due, unclaimed. The
 * clock persists the earlier return time and still owns the crash lease.
 */
export const runDue = async <Row>(
  env: Env,
  at: Date,
  task: string,
  rows: readonly Row[],
  dueAt: (row: Row) => Date,
  run: (counted: Env, row: Row) => Promise<void>,
  concurrency = 4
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
  while (processed < page.length && queries() < queriesPerInvocationMax * 0.7) {
    const group = page.slice(processed, processed + concurrency);
    // oxlint-disable-next-line no-await-in-loop -- charge each group before starting the next
    await Promise.all(
      group.map(async (row) => {
        await run(counted, row);
      })
    );
    processed += group.length;
  }
  const deferred = rows.length - processed;
  log.info("workflow.clock_batch", {
    task,
    queries: queries(),
    processed,
    deferred,
    oldestDueMs: at.getTime() - dueAt(first).getTime(),
    elapsedMs: Date.now() - started,
  });
  return deferred > 0 ? new Date(at.getTime() + 5000) : undefined;
};

import { env } from "cloudflare:workers";
import { vi } from "vite-plus/test";

import { runClockTasks } from "../../../packages/workerflow/test/clock-tasks.ts";
import type { WebhookPaceStore } from "../src/apps/webhooks.ts";
import { maintenanceTasks } from "../src/clock/clock.ts";
import { report } from "../src/clock/start.ts";
import { workflowTasks } from "../src/clock/workflow-clock.ts";

/** In-memory webhook pace store for ad-hoc clock task runs outside `Clock`. */
const testWebhookPace = (): WebhookPaceStore => {
  const stored = new Map<string, unknown>();
  return {
    get: (key) => stored.get(key),
    put: (key, value) => {
      stored.set(key, value);
    },
    delete: (key) => stored.delete(key),
  };
};

/** All tasks for the test harness, across the independent clocks. */
export const clockTasks = [
  ...maintenanceTasks(testWebhookPace()),
  ...workflowTasks,
];

/**
 * Runs the clock's every-minute tasks once, as its alarm does, on an env
 * with `changes`, for the minute `at` (now by default).
 */
export const runMinuteTasks = async (
  changes: Partial<Env> = {},
  at = new Date()
): Promise<void> => {
  await runClockTasks(
    { ...env, ...changes },
    clockTasks,
    "minute",
    at.getTime(),
    report
  );
};

/**
 * Runs the clock's quarter-hour tasks once, as its alarm does, on an env
 * with `changes`, for the time `at` (now by default).
 */
export const runQuarterHourTasks = async (
  changes: Partial<Env> = {},
  at = new Date()
): Promise<void> => {
  await runClockTasks(
    { ...env, ...changes },
    clockTasks,
    "quarterHour",
    at.getTime(),
    report
  );
};

/**
 * Runs the clock's daily cleanups once, as its alarm does, on an env with
 * `changes`, for the time `at` (now by default).
 */
export const runDailyTasks = async (
  changes: Partial<Env> = {},
  at = new Date()
): Promise<void> => {
  await runClockTasks(
    { ...env, ...changes },
    clockTasks,
    "day",
    at.getTime(),
    report
  );
};

/**
 * Runs the one clock task `name` for its slot at `at`, as its alarm does,
 * on an env with `changes`: its failure fails the caller, where the clock
 * would only report it.
 */
export const runClockTask = async (
  name: string,
  changes: Partial<Env> = {},
  at = new Date()
): Promise<void> => {
  const tasks = clockTasks.filter((task) => task.name === name);
  const [task] = tasks;
  if (task === undefined) {
    throw new Error(`No clock task ${name}`);
  }
  const failures: unknown[] = [];
  await runClockTasks(
    { ...env, ...changes },
    tasks,
    task.period,
    at.getTime(),
    (_event, _task, error) => {
      failures.push(error);
    }
  );
  if (failures.length > 0) {
    throw failures[0];
  }
};

/**
 * How many events of `action` on target `targetId` wait in `database`'s
 * audit outbox.
 */
export const waitingInOutbox = async (
  database: D1Database,
  action: string,
  targetId: string
): Promise<number> => {
  const row = await database
    .prepare(
      "SELECT count(*) AS waiting FROM audit_outbox WHERE json_extract(event, '$.action') = ? AND json_extract(event, '$.target.id') = ?"
    )
    .bind(action, targetId)
    .first<{ waiting: number }>();
  return row?.waiting ?? 0;
};

/**
 * Runs `run` while the audit log can't be reached, as when it's down: what
 * `run` audits waits in the outbox until a drain reaches the log.
 */
export const whileLogDown = async <T>(run: () => Promise<T>): Promise<T> => {
  const down = vi.spyOn(env.AUDIT_LOG, "getByName").mockImplementation(() => {
    throw new Error("Audit log unavailable");
  });
  try {
    return await run();
  } finally {
    down.mockRestore();
  }
};

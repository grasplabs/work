import type { ClockPeriod, ClockReport, ClockTask } from "../src/clock.ts";

/**
 * Runs every task of `period` once on `env` for time `at`, outside any
 * clock, and waits for them all: how the tests of core and connect see a
 * period's tasks do their work on an env of their own. A task's
 * failure goes to `report`, as the clock's alarm reports it, and stops no
 * other.
 */
export const runClockTasks = async <E>(
  env: E,
  tasks: readonly ClockTask<E>[],
  period: ClockPeriod,
  at: number,
  report: ClockReport
): Promise<void> => {
  await Promise.all(
    tasks
      .filter((task) => task.period === period)
      .map(async (task) => {
        try {
          await task.run(env, new Date(at));
        } catch (error) {
          report("clock.task_failed", task.name, error);
        }
      })
  );
};

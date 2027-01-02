// A clock with daily tasks only, as a Worker's clock is once no task of
// it polls each minute (src/clock.ts): what each run of its tasks does is
// the test's to say (`dailyRuns`).
import { ClockObject } from "../src/clock.ts";
import type { ClockPeriod, ClockReport, ClockTask } from "../src/clock.ts";

/**
 * What the next run of each task does, by its name, told whether it is the
 * task's `runSooner`; one with none ends at once, saying nothing.
 */
export const dailyRuns = new Map<string, (sooner: boolean) => unknown>();

/**
 * Each task's period where it isn't a day, by its name: what the next
 * activation of a clock takes, as a release would give it.
 */
export const dailyPeriods = new Map<string, ClockPeriod>();

/** What the clock reported, as `event: task`. */
export const dailyReports: string[] = [];

/** What the next run of task `name` does, once. */
const next = async (name: string, sooner: boolean): Promise<unknown> => {
  const run = dailyRuns.get(name);
  dailyRuns.delete(name);
  return await run?.(sooner);
};

/** A daily task whose runs `dailyRuns` decides, each once. */
const scripted = (name: string): ClockTask<Cloudflare.Env> => ({
  name,
  period: dailyPeriods.get(name) ?? "day",
  run: async () => await next(name, false),
  runSooner: async () => await next(name, true),
});

export class DailyClock extends ClockObject<Cloudflare.Env> {
  protected readonly clockTasks = [scripted("first"), scripted("second")];

  // oxlint-disable-next-line class-methods-use-this -- what it reports goes to the tests
  protected report: ClockReport = (event, task) => {
    dailyReports.push(`${event}: ${task}`);
  };
}

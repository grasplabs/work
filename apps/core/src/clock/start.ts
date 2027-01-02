import { errorFields, log } from "@grasp-os/shared/log";
import { clockStarter as starter } from "@grasp-os/workerflow/clock";
import type { ClockReport } from "@grasp-os/workerflow/clock";
import { waitUntil } from "cloudflare:workers";

import { inJurisdiction } from "../platform/durable-objects.ts";
import type { Clock } from "./clock.ts";

// Keep the stub separate from clock.ts so the first request in an
// isolate, inbound mail and the provisioning probe can arm the clock
// without loading its tasks.

/** The client's maintenance clock. */
export const clock = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectStub<Clock> =>
  inJurisdiction(env, env.CLOCK).getByName("clock");

/** How core logs a clock it couldn't arm. */
const ensureFailed = (error: unknown): void => {
  log.error("clock.ensure_failed", errorFields(error));
};

/**
 * Has the clock run maintenance task `name` in a moment, or as soon as its
 * last run lets it, for work just committed for it. In the background, and
 * never failing: who noted the work neither waits for it nor fails with it,
 * and the task's next slot finds the work all the same.
 */
export const runSoon = (env: Env, name: string): void => {
  const ask = async (): Promise<void> => {
    try {
      await clock(env).runSoon(name);
    } catch (error) {
      log.warn("clock.run_soon_failed", { task: name, ...errorFields(error) });
    }
  };
  waitUntil(ask());
};

/** An isolate's starter of the clock, which the first request it serves runs. */
export const clockStarter = () => starter<Env>(clock, ensureFailed);

/** This isolate's starter. */
export const ensureClockOnce = clockStarter();

/** How core logs a task that failed: its name and the error, nothing it worked on. */
export const report: ClockReport = (event, task, error) => {
  log.error(event, { task, ...errorFields(error) });
};

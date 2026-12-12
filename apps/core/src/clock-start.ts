import { errorFields, log } from "@grasp-os/shared/log";
import { clockStarter as starter } from "@grasp-os/workerflow/clock";
import type { ClockReport } from "@grasp-os/workerflow/clock";

import type { Clock } from "./clock.ts";
import { inJurisdiction } from "./durable-objects.ts";

// The client's maintenance clock, as a request reaches it: apart from its class
// (clock.ts), which imports every task it runs, so what only arms it
// (each copy's first request, isolate-start.ts; the provision probe)
// loads none of them.

/** The client's maintenance clock. */
export const clock = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectStub<Clock> =>
  inJurisdiction(env, env.CLOCK).getByName("clock");

/** How core logs a clock it couldn't arm. */
const ensureFailed = (error: unknown): void => {
  log.error("clock.ensure_failed", errorFields(error));
};

/** An isolate's starter of the clock, which the first request it serves runs. */
export const clockStarter = () => starter<Env>(clock, ensureFailed);

/** This isolate's starter. */
export const ensureClockOnce = clockStarter();

/** How core logs a task that failed: its name and the error, nothing it worked on. */
export const report: ClockReport = (event, task, error) => {
  log.error(event, { task, ...errorFields(error) });
};

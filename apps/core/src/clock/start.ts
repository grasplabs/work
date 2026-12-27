import { errorFields, log } from "@grasp-os/shared/log";
import { clockStarter as starter } from "@grasp-os/workerflow/clock";
import type { ClockReport } from "@grasp-os/workerflow/clock";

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

/** An isolate's starter of the clock, which the first request it serves runs. */
export const clockStarter = () => starter<Env>(clock, ensureFailed);

/** This isolate's starter. */
export const ensureClockOnce = clockStarter();

/** How core logs a task that failed: its name and the error, nothing it worked on. */
export const report: ClockReport = (event, task, error) => {
  log.error(event, { task, ...errorFields(error) });
};

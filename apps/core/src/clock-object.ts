import { errorFields, log } from "@grasp-os/shared/log";

import { callObject, inJurisdiction } from "./durable-objects.ts";

// The client's one clock (clock.ts) as the rest of core reaches it: apart
// from the clock's task list, so the code that writes a task's work can
// wake the task without importing every task's module.

/** The client's one clock. */
export const clock = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
) => inJurisdiction(env, env.CLOCK).getByName("clock");

/**
 * Tells the clock that its task `task` has work due at `at`, once the
 * write that stored it has committed (@grasp-os/workerflow/clock `wake`).
 * A call a restart broke is made again (`callObject`). A wake that still
 * fails is logged and never fails the caller, whose write stands: the
 * task's own period picks the work up, as it does for a caller that died
 * between its write and its wake.
 */
export const wakeClock = async (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">,
  task: string,
  at: Date
): Promise<void> => {
  try {
    await callObject(async () => {
      await clock(env).wake(task, at);
    });
  } catch (error) {
    log.error("clock.wake_failed", { task, ...errorFields(error) });
  }
};

import { inJurisdiction } from "./durable-objects.ts";

// The client's one clock (clock.ts) as the rest of core reaches it: apart
// from the clock's task list, so the code that writes a task's work can
// wake the task without importing every task's module.

/** The client's one clock. */
export const clock = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
) => inJurisdiction(env, env.CLOCK).getByName("clock");

/**
 * Tells the clock that its task `task` has work due at `at`, before the
 * write that makes it is begun (@grasp-os/workerflow/clock `wake`): the
 * task runs then, or once that write has surely landed if that is later.
 * A wake that fails fails the caller before anything is written; one
 * that never comes (the caller died first, or wrote without one) delays
 * the work by at most the task's period.
 */
export const wakeClock = async (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">,
  task: string,
  at: Date
): Promise<void> => {
  await clock(env).wake(task, at);
};

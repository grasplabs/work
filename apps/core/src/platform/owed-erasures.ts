import { log } from "@grasp-os/shared/log";
import type { LogFields } from "@grasp-os/shared/log";

/** How long an erasure may stay owed before it is logged as an error. */
const erasureOverdueMs = 24 * 60 * 60 * 1000;

/** Whether an erasure owed since `since` is overdue. */
export const erasureOverdue = (since: Date): boolean =>
  Date.now() - since.getTime() > erasureOverdueMs;

/**
 * Logs as `event` that the clock's try of an erasure owed since `since`
 * failed: a warning, as the next run tries again, and an error once it is
 * overdue, so one that never lands doesn't go unseen.
 */
export const logErasureOwed = (
  event: string,
  since: Date,
  fields: LogFields
): void => {
  if (erasureOverdue(since)) {
    log.error(event, fields);
  } else {
    log.warn(event, fields);
  }
};

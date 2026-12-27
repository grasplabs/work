import { log } from "@grasp-os/shared/log";
import { clockPeriods } from "@grasp-os/workerflow/clock";

// What one run of Brain sync may spend, and how long it holds its work.

/**
 * How long a run holds a source: the clock's own lease on a task, past
 * which it may start the task again (@grasp-os/workerflow/clock), so a
 * run that outlives it finds its source claimed and stops.
 */
export { clockLeaseMs as leaseMs } from "@grasp-os/workerflow/clock";

/** The period of the clock's runs. */
export const pollMs = clockPeriods.minute;

/** A page of keys erased at once after a disconnect, or at a listing's end. */
export const erasedPerPage = 100;

/**
 * What one run may still spend: subrequests, each charged before it is
 * made, and none once `until` has passed, where it says.
 */
export interface Budget {
  left: number;
  until?: number;
}

/**
 * Why a run stopped a page part-way: its budget was spent (`budget`, the
 * rest waits for the next run), or it no longer holds its source
 * (`lost`: another run claimed it, or a disconnect closed it).
 */
export class SyncStoppedError extends Error {
  readonly why: "budget" | "lost";

  constructor(why: "budget" | "lost") {
    super(
      why === "budget"
        ? "This run's budget for the sync is spent"
        : "The sync run no longer holds its source"
    );
    this.name = "SyncStoppedError";
    this.why = why;
  }
}

/** Whether `error` stopped a page for `why`. */
export const stoppedFor = (
  error: unknown,
  why: SyncStoppedError["why"]
): boolean => error instanceof SyncStoppedError && error.why === why;

/** Takes `calls` from `budget`, or throws when it hasn't that many left, or its time is up. */
export const spend = (budget: Budget, calls: number): void => {
  if (
    budget.left < calls ||
    (budget.until !== undefined && Date.now() >= budget.until)
  ) {
    budget.left = 0;
    throw new SyncStoppedError("budget");
  }
  budget.left -= calls;
};

/**
 * Runs `work`, whose own budget may run out: what it leaves waits for the
 * next run, and this one goes on.
 */
export const asFarAsItGoes = async (
  work: () => Promise<void>
): Promise<void> => {
  try {
    await work();
  } catch (error) {
    if (!stoppedFor(error, "budget")) {
      throw error;
    }
    // The next run resumes unfinished work from the last committed page.
    log.info("brain.sync.budget_spent", {});
  }
};

/** How many erasures a run owed and couldn't finish, for what it answers. */
export interface FailedErasures {
  failed: number;
}

import { nextSlotAfter } from "@grasp-os/workerflow/clock";
import type { ClockTask } from "@grasp-os/workerflow/clock";

// Core's daily cleanups (clock.ts): what is kept past its time, cleared
// by the clock once a day, a second past midnight UTC. Each one clears a
// bounded amount a run (a page, a batch, a few seconds), so a run that
// stopped at its bound says so, and the clock runs it again at the next
// minute until it has caught up; one that did nothing there is never run
// again before the next day, whatever it read, so a batch that keeps
// failing to go (each failure logged where it happens) can't keep it
// running every minute.

/** What one run of a cleanup did. */
export interface Swept {
  /**
   * How much it cleared: rows or objects it deleted or emptied, or, for
   * one that walks a listing a page a run, the entries it moved past.
   */
  done: number;
  /** Whether it stopped at its bound rather than at the end of what it found. */
  full: boolean;
}

/** A run that found nothing to clear. */
export const sweptNothing: Swept = { done: 0, full: false };

/** Whether a run, or a part of one, should go on soon: full, having cleared something. */
const goesOn = ({ done, full }: Swept): boolean => full && done > 0;

/**
 * Two parts of one run, as one: full when a part goes on, so a part that
 * is full but cleared nothing never borrows another's progress.
 */
export const sweptBoth = (first: Swept, second: Swept): Swept => ({
  done: first.done + second.done,
  full: goesOn(first) || goesOn(second),
});

/**
 * A daily cleanup on the clock: due at the next midnight UTC after a
 * run, or at the next minute when that run stopped at its bound having
 * cleared something.
 */
export const cleanup = (
  name: string,
  clear: (env: Env, at: Date) => Promise<Swept>
): ClockTask<Env> => ({
  name,
  period: "day",
  run: async (env, at) =>
    goesOn(await clear(env, at))
      ? new Date(nextSlotAfter("minute", at.getTime()))
      : undefined,
});

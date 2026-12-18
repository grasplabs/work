import type { Dated } from "@grasp-os/shared/brain";
import { inHistoryOrder } from "@grasp-os/shared/brain";

/**
 * What counts now: the newest value. On the same day, the one added last; in a week a member reads
 * only by its Monday (`week`), the one that came in last.
 */
export const latest = <T extends Dated>(history: T[]): T | undefined =>
  inHistoryOrder(history).at(-1);

/** Oldest first, each with the value it replaced, for a timeline of changes. */
export const changes = <T extends Dated>(
  history: T[]
): { value: T; previous?: T }[] => {
  const ordered = inHistoryOrder(history);
  return ordered.map((value, index) => ({
    value,
    previous: ordered[index - 1],
  }));
};

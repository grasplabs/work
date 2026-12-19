import type { Dated } from "@grasp-os/shared/brain";
import { inHistoryOrder } from "@grasp-os/shared/brain";

/**
 * What counts now: the newest value. On the same day, the one added last; in a week a member reads
 * only by its Monday (`week`), the one that came in last.
 */
export const latest = <T extends Dated>(history: T[]): T | undefined =>
  inHistoryOrder(history).at(-1);

/**
 * Oldest first, each with the value it replaced and the day it sorts on among a note's other
 * events: the latest day of it and every value before it, so one a member reads only by its week's
 * Monday (`week`) never reads before what came in ahead of it. Where the history goes by day, its
 * own.
 */
export const changes = <T extends Dated>(
  history: T[]
): { value: T; previous?: T; sortedOn: string }[] => {
  const ordered = inHistoryOrder(history);
  let sortedOn = "";
  return ordered.map((value, index) => {
    sortedOn = value.date > sortedOn ? value.date : sortedOn;
    return { value, previous: ordered[index - 1], sortedOn };
  });
};

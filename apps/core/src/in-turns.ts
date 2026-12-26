import { mapConcurrently } from "@grasp-os/shared/map-concurrently";

/** How many reads of one kind run at once. */
export const fewAtATime = 4;

/** `each` of `items`, `fewAtATime` at once, in order. */
export const inTurns = async <T, R>(
  items: readonly T[],
  each: (item: T) => Promise<R>
): Promise<R[]> => await mapConcurrently(items, fewAtATime, each);

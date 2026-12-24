/** How many reads of one kind run at once. */
export const fewAtATime = 4;

/** `each` of `items`, `fewAtATime` at once, in order. */
export const inTurns = async <T, R>(
  items: readonly T[],
  each: (item: T) => Promise<R>
): Promise<R[]> => {
  const done: R[] = [];
  for (let at = 0; at < items.length; at += fewAtATime) {
    done.push(
      // oxlint-disable-next-line no-await-in-loop -- a few at a time, by design
      ...(await Promise.all(items.slice(at, at + fewAtATime).map(each)))
    );
  }
  return done;
};

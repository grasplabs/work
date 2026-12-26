/**
 * Runs `task` on each of `items`, at most `limit` at a time, and returns
 * the results in the order of `items`. The first failure stops it taking
 * more (the tasks already running finish) and is what it throws.
 */
export const mapConcurrently = async <T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = [];
  // One iterator shared by every worker: each takes the next item.
  const entries = items.entries();
  let failed = false;
  const work = async (): Promise<void> => {
    for (const [index, item] of entries) {
      if (failed) {
        return;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- each worker runs one task at a time
        results[index] = await task(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, work)
  );
  return results;
};

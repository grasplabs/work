/**
 * Keeps `value` under `key` in `cache` as its newest entry, and drops the
 * oldest one past `max`. A reader that keeps an entry again each time it
 * finds it has the least recently used one dropped instead.
 */
export const keepRecent = <Value>(
  cache: Map<string, Value>,
  max: number,
  key: string,
  value: Value
): void => {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > max) {
    const [oldest] = cache.keys();
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
};

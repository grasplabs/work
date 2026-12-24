// A cache of the most recently used, as an isolate keeps what is costly to
// read or check again.

/** What `cache` keeps under `key`, now its most recently used. */
export const recall = <Value>(
  cache: Map<string, Value>,
  key: string
): Value | undefined => {
  const value = cache.get(key);
  if (value !== undefined) {
    cache.delete(key);
    cache.set(key, value);
  }
  return value;
};

/**
 * Keeps `value` under `key` in `cache` as the most recently used, the
 * least recently used dropped past `max`.
 */
export const remember = <Value>(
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

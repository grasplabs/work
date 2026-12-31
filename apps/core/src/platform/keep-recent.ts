/**
 * Keeps `value` under `key` in `cache` as its newest entry, and drops the
 * oldest one past `max`.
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

/**
 * What `cache` keeps under `key`, now its newest entry: read only this way,
 * it has the least recently used one dropped.
 */
export const readRecent = <Value>(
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

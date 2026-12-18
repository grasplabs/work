/**
 * The most bytes a string bound to one of Durable Object SQLite's
 * statements may hold: 2 MB, its limit on a string, BLOB or row
 * (developers.cloudflare.com/durable-objects/platform/limits/).
 */
export const sqliteStringMaxBytes = 2_000_000;

/**
 * `values` as JSON lists of at most `perList` each, for statements that
 * bind a list of any length a slice at a time: none for no values.
 */
export const jsonSlices = (
  values: readonly string[],
  perList: number
): string[] => {
  const slices: string[] = [];
  for (let start = 0; start < values.length; start += perList) {
    slices.push(JSON.stringify(values.slice(start, start + perList)));
  }
  return slices;
};

/**
 * The pause before try `tries` of something that failed that many times
 * in a row: `firstMs` after the first, doubling each time, never past
 * `mostMs`.
 */
export const doublingMs = (
  firstMs: number,
  tries: number,
  mostMs: number
): number => Math.min(firstMs * 2 ** (tries - 1), mostMs);

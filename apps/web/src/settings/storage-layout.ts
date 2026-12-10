import type { StorageCategoryId } from "@grasp-os/shared/org-storage";

// Where each part of the organization's storage stands on Settings ›
// Storage's dot matrix (storage-paint.ts): a run of whole columns each,
// in the parts' order, from the left, then the room still free. A part's
// columns are its share of what the matrix stands for (the plan's
// storage, or all that is stored once that is more); a part that holds
// anything takes a few columns at least, so the smallest is still seen
// and can be pointed at, while every number the page says stays exact.

/** A part's columns on the matrix: from `start` up to `end`, which is past its last. */
export interface MatrixBlock {
  id: StorageCategoryId;
  start: number;
  end: number;
}

/** The fewest columns a part that holds anything takes: 16 CSS pixels of cells, enough to see and point at. */
export const leastColumns = 16;

/** `values` added up. */
const sumOf = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0);

/**
 * The columns of each of `parts` on a matrix `columns` wide that stands
 * for `capacity` bytes, in their order, an empty part a block of no
 * columns where it would stand. The used columns come to the parts'
 * share, rounded; each part takes its share rounded down, then those
 * closest to their next column take one more until the shares are met
 * (largest remainder). A part's share under `least` is raised to it, and
 * where that runs past the matrix, the widest give a column each until it
 * fits.
 */
export const matrixBlocks = (
  parts: readonly { id: StorageCategoryId; bytes: number }[],
  capacity: number,
  columns: number,
  least: number = leastColumns
): MatrixBlock[] => {
  const room = Math.max(capacity, sumOf(parts.map(({ bytes }) => bytes)), 1);
  const shares = parts.map(({ bytes }) => (bytes / room) * columns);
  const widths = parts.map(({ bytes }, at) =>
    bytes > 0 ? Math.max(least, Math.floor(shares[at] ?? 0)) : 0
  );
  const held = widths.filter((width) => width > 0).length;
  const target = Math.min(
    columns,
    Math.max(Math.round(sumOf(shares)), held * least)
  );
  // Short of the shares: a column more each to those closest to it.
  const closest = parts
    .map((_, at) => at)
    .filter((at) => (widths[at] ?? 0) > 0)
    .toSorted(
      (a, b) =>
        (shares[b] ?? 0) -
        Math.floor(shares[b] ?? 0) -
        ((shares[a] ?? 0) - Math.floor(shares[a] ?? 0))
    );
  for (const at of closest) {
    if (sumOf(widths) >= target) {
      break;
    }
    if ((widths[at] ?? 0) < Math.ceil(shares[at] ?? 0)) {
      widths[at] = (widths[at] ?? 0) + 1;
    }
  }
  // Past the matrix (the least widths of many small parts): the widest give way.
  while (sumOf(widths) > target) {
    const widest = widths.indexOf(Math.max(...widths));
    if ((widths[widest] ?? 0) <= least) {
      break;
    }
    widths[widest] = (widths[widest] ?? 0) - 1;
  }
  let start = 0;
  return parts.map(({ id }, at) => {
    const end = start + (widths[at] ?? 0);
    const block = { id, start, end };
    start = end;
    return block;
  });
};

/** The block at `column` (a column's middle, say), if a part stands there. */
export const blockAt = (
  blocks: readonly MatrixBlock[],
  column: number
): MatrixBlock | undefined =>
  blocks.find(({ start, end }) => column >= start && column < end);

/** Blocks `from` on their way to `to` (the same parts, in order), `progress` of the way. */
export const blocksBetween = (
  from: readonly MatrixBlock[],
  to: readonly MatrixBlock[],
  progress: number
): MatrixBlock[] =>
  to.map((block, at) => {
    const was = from[at] ?? block;
    return {
      id: block.id,
      start: was.start + (block.start - was.start) * progress,
      end: was.end + (block.end - was.end) * progress,
    };
  });

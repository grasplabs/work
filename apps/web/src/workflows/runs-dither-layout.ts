// Where the Workflows page's week of runs stands on its dither
// (runs-dither-paint.ts): a column a day, each a run of whole cells
// across the middle of its day's slot, as tall as its runs against the
// week's busiest day. A column's runs that didn't fail stand from the
// bottom; its failures are a cap on top, one cell clear of them. A day
// with any run is a few cells tall at least, and its failures a couple,
// so the smallest is still seen, while every number the page says stays
// exact. Everything here is in cells, whole screen pixels each, so every
// edge lands on one.

/** A day's runs, as the column counts them. */
export interface DayRuns {
  /** Every run started that day, however it ended. */
  runs: number;
  /** Those that failed. */
  failed: number;
}

/** A column's rows, from the bottom: what didn't fail, a clear row, then the failures. */
export interface DayStack {
  body: number;
  gap: number;
  cap: number;
}

/** A column's cells across: from `start` up to `end`, which is past its last. */
export interface DaySpan {
  start: number;
  end: number;
}

/** The fewest rows a day with any run stands: enough to see. */
export const leastRows = 4;
/** The fewest rows a day's failures take: a cap, never a speck. */
export const leastCap = 2;
/** The clear row between a day's runs that didn't fail and its failures. */
const capGap = 1;

const none: DayStack = { body: 0, gap: 0, cap: 0 };

/** The index of the day with the most runs (the first of them), or undefined in a week without one. */
export const peakOf = (days: readonly DayRuns[]): number | undefined => {
  let peak: number | undefined;
  for (const [at, day] of days.entries()) {
    if (
      day.runs > 0 &&
      (peak === undefined || day.runs > (days[peak]?.runs ?? 0))
    ) {
      peak = at;
    }
  }
  return peak;
};

/**
 * How `day` stands in a column `tallest` rows high at most, against a
 * week whose busiest day ran `most`: its runs as a share of those rows,
 * rounded, `leastRows` at least; its failures that share of its own
 * rows, `leastCap` at least, over a clear row, with a row at least left
 * for the rest. A day whose every run failed is all cap.
 */
export const stackOf = (
  day: DayRuns,
  most: number,
  tallest: number
): DayStack => {
  if (day.runs <= 0 || most <= 0 || tallest <= 0) {
    return none;
  }
  const total = Math.min(
    tallest,
    Math.max(
      Math.min(leastRows, tallest),
      Math.round((day.runs / most) * tallest)
    )
  );
  const failed = Math.min(Math.max(day.failed, 0), day.runs);
  if (failed === 0) {
    return { body: total, gap: 0, cap: 0 };
  }
  if (failed === day.runs) {
    return { body: 0, gap: 0, cap: total };
  }
  const cap = Math.min(
    total - capGap - 1,
    Math.max(leastCap, Math.round((failed / day.runs) * total))
  );
  // Too short to part: the failures take it, as they are what needs saying.
  if (cap < 1) {
    return { body: 0, gap: 0, cap: total };
  }
  return { body: total - capGap - cap, gap: capGap, cap };
};

/** A stack's rows, all told. */
export const rowsOf = ({ body, gap, cap }: DayStack): number =>
  body + gap + cap;

/**
 * The columns of `count` days across `across` cells (a fraction where the
 * canvas ends inside a cell): each its slot's middle, `share` of the slot
 * wide, rounded, between `least` and `most` cells.
 */
export const spansOf = (
  count: number,
  across: number,
  { share, least, most }: { share: number; least: number; most: number }
): DaySpan[] => {
  if (count <= 0 || across <= 0) {
    return [];
  }
  const slot = across / count;
  const width = Math.max(
    1,
    Math.min(Math.floor(slot), most, Math.max(least, Math.round(slot * share)))
  );
  return Array.from({ length: count }, (_, at) => {
    const start = Math.round(slot * (at + 0.5) - width / 2);
    return { start, end: start + width };
  });
};

/** The slot of `count` across `width` that `x` falls in, from 0; none outside them. */
export const slotAt = (
  x: number,
  width: number,
  count: number
): number | undefined =>
  count <= 0 || width <= 0 || x < 0 || x >= width
    ? undefined
    : Math.min(count - 1, Math.floor((x / width) * count));

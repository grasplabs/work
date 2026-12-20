type WordRun = Int32Array | readonly string[];

/**
 * Knuth–Morris–Pratt's failure table of `run`: for each place, how long a
 * start of `run` also ends there. Counts its comparisons in `count`.
 */
export const failureOf = (
  run: WordRun,
  count: { steps: number }
): Int32Array => {
  const failure = new Int32Array(run.length);
  let matched = 0;
  for (let at = 1; at < run.length; at += 1) {
    while (matched > 0 && run[at] !== run[matched]) {
      count.steps += 1;
      matched = failure[matched - 1] ?? 0;
    }
    count.steps += 1;
    if (run[at] === run[matched]) {
      matched += 1;
    }
    failure[at] = matched;
  }
  return failure;
};

/**
 * The first index where `words[from, to)` holds `run`, or -1, by Knuth–Morris–Pratt with its
 * failure table: at most twice `to - from` comparisons.
 */
export const runStart = (
  words: WordRun,
  { from, to }: { from: number; to: number },
  run: WordRun,
  failure: Int32Array,
  count: { steps: number },
  accepts?: (start: number) => boolean
): number => {
  let matched = 0;
  for (let at = from; at < to; at += 1) {
    while (matched > 0 && words[at] !== run[matched]) {
      count.steps += 1;
      matched = failure[matched - 1] ?? 0;
    }
    count.steps += 1;
    if (words[at] === run[matched]) {
      matched += 1;
      if (matched === run.length) {
        const start = at + 1 - matched;
        if (!accepts || accepts(start)) {
          return start;
        }
        matched = failure[matched - 1] ?? 0;
      }
    }
  }
  return -1;
};

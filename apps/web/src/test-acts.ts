import { act } from "react";

// React's act for a test file, one at a time. A test past its timeout is
// not stopped: its act runs on, and React counts act scopes across the
// file, so an act begun meanwhile (cleanup's, the next test's) would
// overlap it and hold every later render in React's queue, failing each
// test after. So each act waits for the one before it, an act asked for
// by a test that is over never begins (even one queued behind an act that
// outlived it), and cleanup waits for the last. Each test file loads this
// module afresh.

/** The test running now, by its number; undefined between tests. */
let current: number | undefined;
/** How many tests have begun. */
let begun = 0;
/** The latest act, once it has settled: the next one and cleanup wait for it. */
let acting: Promise<unknown> = Promise.resolve();

/** Runs `work` in React's act, after the act before it, while the test that asked for it runs. */
export const acted = async (work: () => Promise<void>): Promise<void> => {
  const test = current;
  const before = acting;
  const running = (async () => {
    await before;
    if (test === undefined || test !== current) {
      throw new Error("The test is over: it begins no act.");
    }
    // React's act answers one `then`: awaited here alone.
    await act(work);
  })();
  // Settled whatever it threw: the test that asked for it is told, and the next act runs anyway.
  acting = Promise.allSettled([running]);
  await running;
};

/** A test begins, and may act: for `beforeEach`. */
export const actsBegin = (): void => {
  begun += 1;
  current = begun;
};

/**
 * The test is over: it begins no act, and its last act has settled, first
 * in `afterEach`. An act that never settles keeps React's act scope open
 * for good: cleanup then waits, and fails at the hook's timeout, naming
 * the stuck test rather than every test after it.
 */
export const actsEnded = async (): Promise<void> => {
  current = undefined;
  await acting;
};

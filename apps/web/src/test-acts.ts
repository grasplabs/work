import { act } from "react";

// React's act for a test file, one at a time, as
// workflows/workflow-set-up.test.tsx keeps it. A test past its timeout is
// not stopped: its act runs on, and React counts act scopes across the
// file, so an act begun meanwhile (cleanup's, the next test's) would
// overlap it and hold every later render in React's queue, failing each
// test after. Cleanup waits for the test's last act, and a test that is
// over begins none. Each test file loads this module afresh.

/** The test's latest act, once it has settled: what cleanup waits for. */
let acting: Promise<unknown> = Promise.resolve();
/** Whether the test is over, past its timeout too, and begins no act. */
let ended = false;

/** Runs `work` in React's act, as the test's one act at a time. */
export const acted = async (work: () => Promise<void>): Promise<void> => {
  if (ended) {
    throw new Error("The test is over: it begins no act.");
  }
  const running = (async () => {
    // React's act answers one `then`: awaited here alone.
    await act(work);
  })();
  acting = Promise.allSettled([running]);
  await running;
};

/** A test begins, and may act: for `beforeEach`. */
export const actsBegin = (): void => {
  ended = false;
};

/**
 * The test is over: it begins no act, and its last act has settled, first
 * in `afterEach`. An act that never settles keeps React's act scope open
 * for good: cleanup then waits, and fails at the hook's timeout, naming
 * the stuck test rather than every test after it.
 */
export const actsEnded = async (): Promise<void> => {
  ended = true;
  const last = acting;
  acting = Promise.resolve();
  await last;
};

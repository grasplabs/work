// How much one caller's call of an App function may run, as core's function
// host counts it (apps/functions/budgets.ts, data-stores/reader.ts), in a
// module of its own so the on-prem sandbox host bounds a session by the same
// numbers.

/**
 * The most functions one call may run nested in its own, at any depth:
 * past it, `function.call_limit`. With `callMaxDepth`, it keeps one
 * action call from fanning out into thousands of invocations.
 */
export const callMaxNested = 64;

/**
 * How deep functions may call each other within one call: the caller's
 * own function and three nested in it (`function.depth_exceeded` past it).
 */
export const callMaxDepth = 3;

/**
 * The most permission requests one call may make, at any depth: past it,
 * `function.call_limit`.
 */
export const callMaxResourceRequests = 32;

/** How many times a query runs again before it gives up. */
export const queryMaxReruns = 3;

/**
 * The most runs of App code one call makes in its sandbox session: the
 * function the caller named and every function it may nest, each run
 * once and then again as many times as a run with stale reads is (a
 * query's reruns, a mutation's next attempts).
 */
export const sessionMaxRuns = (1 + callMaxNested) * (1 + queryMaxReruns);

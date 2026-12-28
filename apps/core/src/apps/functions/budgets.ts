import {
  invocationMaxReads,
  stagedReadMaxBytes,
} from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";

import {
  callMaxNested,
  callMaxResourceRequests,
} from "../../sandbox/call-limits.ts";
import type { ReadBudget, Run, CallBudget } from "./invocation.ts";

// What one call has left of the reads, calls and requests it may make
// (host.ts), counted across every function nested in it.

/** A new run's read budget. */
const readBudget = (): ReadBudget => ({ reads: 0, shipped: 0 });

/**
 * Spends one read of `budget`, sending `staged` bytes of staged writes
 * with it: `function.read_limit` past `invocationMaxReads` reads or
 * `stagedReadMaxBytes` sent, so one call can't make the store apply its
 * staged writes without end. The budget is the whole call's, its nested
 * functions' reads with the one it named (`runReads`): each invocation
 * alone is held to its host calls first (channel.ts).
 */
export const spendRead = (budget: ReadBudget, staged: number): void => {
  budget.reads += 1;
  budget.shipped += staged;
  if (
    budget.reads > invocationMaxReads ||
    budget.shipped > stagedReadMaxBytes
  ) {
    throw functionErrors.create("function.read_limit", {
      maxReads: invocationMaxReads,
      maxStagedBytes: stagedReadMaxBytes,
    });
  }
};

/**
 * The read budget of a run of `run`'s function: a fresh one, shared by
 * what it calls, when it is the call's own function; the run it is nested
 * in's otherwise, so nested calls never multiply what one run reads.
 */
export const runReads = (run: Run): ReadBudget => {
  if (run.depth === 0) {
    run.budget.reads = readBudget();
  }
  return run.budget.reads;
};

/** A new call's budget. */
export const callBudget = (): CallBudget => ({
  nested: 0,
  requests: 0,
  reads: readBudget(),
});

/** Spends one nested call, or one resource request, of `budget`. */
export const spendCall = (
  budget: CallBudget,
  what: "nested" | "requests"
): void => {
  budget[what] += 1;
  if (
    budget.nested > callMaxNested ||
    budget.requests > callMaxResourceRequests
  ) {
    throw functionErrors.create("function.call_limit", {
      maxNested: callMaxNested,
      maxResourceRequests: callMaxResourceRequests,
    });
  }
};

import { appTestTimeoutMs } from "@grasp-os/runtime/testing";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { loweredLimit } from "@grasp-os/shared/lowered-limit";

import { sandbox } from "../../sandbox/isolate-settings.ts";

// How long an App's tests may take and what they may use, for their runner
// (tests.ts) and the host they call (test-host.ts).

/** How an App's tests run: as App code, with more CPU than one call. */
export const testSandbox = {
  ...sandbox,
  limits: { cpuMs: 30_000 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/** How long a test, a suite and a version's whole test run may take. */
export interface TestLimits {
  testMs: number;
  suiteMs: number;
  runMs: number;
  /** How long a suite's cleanup may take: discarding its stores. */
  cleanupMs: number;
  /** The CPU time a suite's isolate may use. */
  cpuMs: number;
}

/**
 * The limits on an App's tests: one test the SDK's `appTestTimeoutMs`,
 * one suite 2 minutes, and all of a version's suites 10 minutes, checked
 * before each suite starts; after each suite, discarding its stores 10
 * seconds, so at most 20 suites add 200 s to the run; a suite's isolate
 * its sandbox's CPU time. `APP_TEST_LIMITS_MS` (tests only) lowers them.
 */
export const defaultLimits: TestLimits = {
  testMs: appTestTimeoutMs,
  suiteMs: 120_000,
  runMs: 10 * 60_000,
  cleanupMs: 10_000,
  cpuMs: testSandbox.limits.cpuMs,
};

/** The limits in force: the defaults, or lower ones where tests set them. */
export const limitsOf = (env: Pick<Env, "APP_TEST_LIMITS_MS">): TestLimits => {
  const [testMs, suiteMs, runMs, cleanupMs, cpuMs] = (
    env.APP_TEST_LIMITS_MS ?? ""
  )
    .split("/")
    .map(Number);
  return {
    testMs: loweredLimit(testMs, defaultLimits.testMs),
    suiteMs: loweredLimit(suiteMs, defaultLimits.suiteMs),
    runMs: loweredLimit(runMs, defaultLimits.runMs),
    cleanupMs: loweredLimit(cleanupMs, defaultLimits.cleanupMs),
    cpuMs: loweredLimit(cpuMs, defaultLimits.cpuMs),
  };
};

/**
 * What `work` answers, or a rejection once `ms` have passed, saying
 * `overran` (by default that it didn't finish within them).
 */
export const within = async <T>(
  work: Promise<T>,
  ms: number,
  overran = `didn't finish within ${ms / 1000} seconds`
): Promise<T> => {
  const limit = deadline(ms);
  try {
    return await Promise.race([work, whenAborted(limit.signal)]);
  } catch (error) {
    if (limit.stopped() === "timeout") {
      throw new Error(overran, { cause: error });
    }
    throw error;
  } finally {
    limit.clear();
  }
};

/**
 * Runs before each test file. Files share a runtime, one per Vitest worker
 * (`isolate: false` in vite.config.ts), so each starts from empty storage,
 * the env as configured, real timers, no spies, the package builder as it
 * is (package-builder.ts), the databases at the
 * committed migrations, and the files of the model core ships in
 * `MODEL_FILES`, as a deployment's deploy put them there. Module state in
 * core's isolate carries over, as it does between requests in
 * production: caches keyed by IDs a reset never
 * reuses, and once-per-isolate state, such as the built-ins' install,
 * which the first file's setup runs and waits for (builtins-first.ts), and
 * the missing-table warning (platform-updates.test.ts), which only that
 * file may trip.
 */
import { shippedModel } from "@grasp-os/embed/model-files";
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, afterEach, aroundEach, inject, vi } from "vite-plus/test";
import { z } from "zod";

import {
  isTestModel,
  putTestModel,
} from "../../../packages/embed/test/test-models.ts";
import {
  backgroundCallsQuiet,
  countBackgroundCalls,
  quietHookMs,
} from "./background-calls.ts";
import { brainWorkForgotten } from "./brain-worked.ts";
import { installBuiltinsFirst } from "./builtins-first.ts";
import { restoreConfiguredEnv } from "./configured-env.ts";
import { traceD1Calls } from "./d1-calls.ts";
import { stopModelProviders } from "./model-provider.ts";
import { loadEachImportItself } from "./module-loads.ts";
import { endTest, waitingOnNow } from "./open-sockets.ts";
import { resetBuilder } from "./package-builder.ts";
import { clearAlarms, resetStorage, watchAlarms } from "./reset-storage.ts";
import { inAttempt } from "./test-attempts.ts";
import { connectDb, testBinding } from "./test-env.ts";

// Each import loads for itself, never waiting on another object's or
// request's (module-loads.ts); then every module core loads on first use
// rather than at startup (each `import("…")` under src, found by
// lazy-imports.ts), loaded here up front, for two reasons.
//
// Transform time: Vite transforms a module the first time a test imports
// it, seconds for some, which would land in the middle of a test's timing.
// On a laptop the agent loop took 1.6 s at a chat's first turn and the
// channels' door 0.3 s at their first message; on loaded CI runners,
// together, long enough that a streamed answer's first words missed their
// 15 s (channels-stream.test.ts).
//
// Evaluations cut off: a module evaluates once, and every import of it
// waits on its first evaluation. One that starts inside a Durable Object
// the next reset aborts (reset-storage.ts) never ends, and each later
// import of the module waited until its test timed out. Loaded here, in
// the runner's own context and before any object runs, they are already
// evaluated when one asks.
loadEachImportItself();
await Promise.all(
  inject("lazyImports").map(async (specifier) => {
    await import(specifier);
  })
);
// The classes core's test Worker loads on first use in place of core's own
// (core-worker.ts), for the same reasons.
await import("./held-objects.ts");

/** Migrations, read by vite.config.ts into bindings. */
const migrationsSchema = z.array(
  z.object({ name: z.string(), queries: z.array(z.string()) })
);

/** Empty storage, the env as configured, the databases migrated and the model's files in place. */
const startEmpty = async (): Promise<void> => {
  // Real timers first: a file that faked them and stopped mid-test would
  // otherwise hold the reset's own timers (reset-storage.ts).
  vi.useRealTimers();
  // The env as configured, before the reset, which looks core's namespaces
  // up in it.
  restoreConfiguredEnv();
  // Every Durable Object's storage, and with it every D1 database, R2 bucket
  // and workflow, connect's included: they are all Durable Objects locally.
  // Objects that went quiet are woken first, or the reset misses them
  // (reset-storage.ts).
  await resetStorage();
  // What the last file left of the Brain's work: its stores, emptied by
  // the reset, disarmed and forgotten, and the time its ticks reached
  // (brain-worked.ts).
  await brainWorkForgotten();

  vi.restoreAllMocks();
  // The package builder as it is: nothing a file before set or counted.
  await resetBuilder();

  await applyD1Migrations(
    env.DB,
    migrationsSchema.parse(testBinding("CORE_MIGRATIONS"))
  );

  // Connect's database too: core's tests call the real connect Worker, which
  // reads its connection registry there.
  await applyD1Migrations(
    connectDb(),
    migrationsSchema.parse(testBinding("CONNECT_MIGRATIONS"))
  );

  // The model core runs in tests is the embed package's test model
  // (`coreProject` in vite.config.ts), whose files are put here; the
  // evaluation's own model comes from its release directory instead
  // (vite.brain-eval.config.ts).
  if (isTestModel(shippedModel)) {
    await putTestModel(env.MODEL_FILES, shippedModel);
  }
};

countBackgroundCalls();
traceD1Calls();
await watchAlarms();
await startEmpty();
// The built-ins' install, once per runtime, then empty storage again.
if (await installBuiltinsFirst()) {
  await startEmpty();
}

// Each attempt of a test in a context of its own, which ends with it: the
// work a test cut off at its timeout stops at its next ask of shared state
// (test-attempts.ts), never touching the next test's.
aroundEach(async (runTest, { signal }) => {
  await inAttempt(runTest, signal);
});

/** Vitest's own words for a test it timed out (@vitest/runner). */
const timedOutMessage = /\bTest timed out in \d+ms/u;

afterEach(({ task }) => {
  // What a test that timed out was still waiting on, before its sockets
  // close: the log otherwise says only that it timed out.
  const timedOut = (task.result?.errors ?? []).some(({ message }) =>
    timedOutMessage.test(message)
  );
  if (timedOut) {
    const waiting = waitingOnNow();
    const lines =
      waiting.length === 0
        ? ["no request it sent through the router, and no socket it opened"]
        : waiting;
    console.error(
      `"${task.name}" timed out. Still going:\n- ${lines.join("\n- ")}`
    );
  }
  endTest();
});

// The model providers a file's tests answer for stop looking for requests
// once its tests are done (model-provider.ts).
afterAll(stopModelProviders);

// Setup files' afterAll hooks run last, last registered first (Vitest
// LIFO): quiet -> clearAlarms -> quiet. Waiting before `clearAlarms` lets
// background work settle (including any alarm it re-arms); waiting again
// after catches any work waking an evicted object starts (such as an
// `ObjectOutbox` drain calling AuditLog).
afterAll(backgroundCallsQuiet, quietHookMs);

afterAll(async () => {
  restoreConfiguredEnv();
  await clearAlarms();
});

afterAll(backgroundCallsQuiet, quietHookMs);

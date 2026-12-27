/**
 * An App's functions on the on-prem sandbox, on plain workerd: a stand-in
 * core (apps/core/test/workerd/functions-worker.ts) runs a release's
 * functions with the same runner core does, with `SANDBOX_HOST` bound to
 * the supervisor (src/supervisor.ts), so each call runs in a session.
 * Here, functions that spin until their CPU time is spent; the rest are
 * functions.test.ts.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { platformLimits } from "@grasp-os/shared/platform-limits";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { serveStandIn } from "../../../scripts/workerd/workerd-stand-in.ts";
import { cleanUp } from "../../../scripts/workerd/workerd-test-server.ts";
import { nativeWorkerd } from "../src/host-files.ts";
import { startSandboxSupervisor } from "../src/supervisor.ts";
import type { SandboxSupervisor } from "../src/supervisor.ts";

/**
 * How long core may take to answer another request meanwhile: well short
 * of the 10 s the loop spins, however loaded the machine.
 */
const ANSWER_MS = 2000;
/** The pause between such requests. */
const ASK_EVERY_MS = 100;

/**
 * A call's wall-clock cap: its deadline unless a test gives it another, a
 * server invocation's minute, as core gives it.
 */
const WALL_CAP_MS = platformLimits.serverInvocationWallMs;

/**
 * A call ended by its CPU time (`serverInvocationCpuMs`, 10 s) takes as
 * long in wall-clock time as its process needs to be given that much CPU:
 * about 10 s on an idle machine, over 15 s on a loaded CI runner sharing
 * its cores with the shard's other tests. So such a test says it ended
 * before its wall-clock cap by its code (a call ended at its cap is
 * `function.deadline_exceeded`), and waits past that cap so a call held to
 * it fails on that, not on the test's own timeout.
 */
const CPU_TEST_TIMEOUT_MS = WALL_CAP_MS + 15_000;

const outcomeSchema = z.union([
  z.object({
    ok: z.literal(true),
    value: z.unknown(),
    logged: z.array(z.unknown()),
  }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    }),
    logged: z.array(z.unknown()),
  }),
]);

/** What a failed call's caller gets, or `ok` for one that succeeded. */
const failure = (outcome: z.infer<typeof outcomeSchema>) =>
  outcome.ok ? { code: "ok", retryable: false } : outcome.error;

describe("an App's function on the on-prem sandbox", () => {
  let supervisor: SandboxSupervisor;
  let coreUrl: string;
  /** Processes the supervisor started: one more for each session it ran. */
  let processesStarted = 0;

  beforeAll(async () => {
    supervisor = await startSandboxSupervisor({
      workerd: nativeWorkerd,
      processes: 2,
      log: (event) => {
        if (event.event === "sandbox.process_started") {
          processesStarted += 1;
        }
      },
    });
    coreUrl = await serveStandIn("functions-worker.ts", supervisor.socket);
  }, 120_000);

  afterAll(async () => {
    await supervisor.stop();
    cleanUp();
  });

  const call = async (
    path: string,
    {
      within = WALL_CAP_MS,
      owner = "app-stand-in",
      endLost = false,
      slowNested = false,
      settle = 0,
    } = {}
  ) => {
    const response = await fetch(
      `${coreUrl}run?path=${path}&within=${within}&owner=${owner}&endLost=${endLost ? 1 : 0}&slowNested=${slowNested ? 1 : 0}&settle=${settle}`
    );
    return outcomeSchema.parse(await response.json());
  };

  /** How many calls run on the sandbox host now. */
  const running = (): number => supervisor.stats().inFlight;

  /** Fails unless core answers a request that runs no App code in time. */
  const coreAnswers = async (): Promise<void> => {
    const response = await fetch(coreUrl, {
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    await response.text();
  };

  it(
    "ends the call as cpu_exceeded when a function it nests loops",
    async () => {
      const outcome = await call("callsBusy");
      expect(failure(outcome)).toMatchObject({ code: "function.cpu_exceeded" });
    },
    CPU_TEST_TIMEOUT_MS
  );

  it(
    "ends a busy-looping function on its CPU-time budget while core keeps answering",
    async () => {
      await expect.poll(running, { timeout: 5000 }).toBe(0);
      const busy = call("busy");
      await expect.poll(running, { timeout: 5000 }).toBe(1);
      // Asked until the call is over, so some requests fall within the loop.
      while (running() > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one after another, during the loop
        await coreAnswers();
        // oxlint-disable-next-line no-await-in-loop -- spread over the loop
        await sleep(ASK_EVERY_MS);
      }
      const outcome = await busy;
      expect(failure(outcome)).toMatchObject({
        code: "function.cpu_exceeded",
        retryable: false,
      });
    },
    CPU_TEST_TIMEOUT_MS
  );
});

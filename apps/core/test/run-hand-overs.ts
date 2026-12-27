import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { readSourceVersionAs, workBrain } from "../src/brain/index.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { clock } from "../src/clock/start.ts";

// What the Brain keeps of a workflow run that ended (brain/source-producers.ts
// `runsOfIds`), for the tests that read it back.

/** Hands over what changed, as core's clock does: drain, relay, a tick. */
export const handedOver = async (): Promise<void> => {
  await drainAuditOutboxes(env);
  await relayHandOvers(env);
  await workBrain(env, new Date(Date.now() + 60_000), producersOf(env));
};

/** What the Brain keeps in `personId`'s own store of run `runId`: its text. */
export const keptOf = async (
  personId: string,
  runId: string
): Promise<string | undefined> => {
  const kept = await readSourceVersionAs(env, personId, {
    source: { producer: "run", id: runId },
    version: 1,
  });
  return kept?.text;
};

/**
 * Core's clock stopped: its alarm cleared, so it starts none of its tasks
 * again, and none it started still running, the Brain's hand-overs
 * among them, which hold what they work on while they run. Read from the
 * clock's own record of its tasks, as its tests settle it.
 */
const clockStopped = async (): Promise<void> => {
  await vi.waitFor(
    async () => {
      await runInDurableObject(clock(env), async (_, state) => {
        await state.storage.deleteAlarm();
      });
      const tasks = await clock(env).tasks();
      expect(
        tasks.filter(({ runningSince }) => runningSince !== null)
      ).toStrictEqual([]);
    },
    { timeout: 30_000, interval: 50 }
  );
};

/**
 * What the Brain keeps of run `runId` for `personId`, once handed over
 * with core's clock stopped: a request (a delivered mail among them)
 * arms the clock, whose own hand-over would otherwise hold the run's
 * while it runs.
 */
export const keptOnceHandedOver = async (
  personId: string,
  runId: string
): Promise<string | undefined> => {
  await clockStopped();
  await handedOver();
  return await keptOf(personId, runId);
};

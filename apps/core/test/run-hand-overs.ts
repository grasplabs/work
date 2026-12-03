import { env } from "cloudflare:workers";
import { vi } from "vite-plus/test";

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { readSourceVersionAs, workBrain } from "../src/brain-next.ts";
import { producersOf, relayHandOvers } from "../src/brain-sources.ts";

// What the Brain keeps of a workflow run that ended (brain-sources.ts
// `runOfId`), for the tests that read it back.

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
 * What the Brain keeps of run `runId` for `personId`, once its hand-over
 * landed: core's clock, which a delivered mail arms, runs the same drain
 * and hand-over beside the test's, and holds the hand-over while its own
 * attempt runs.
 */
export const keptOnceHandedOver = async (
  personId: string,
  runId: string
): Promise<string> =>
  await vi.waitFor(
    async () => {
      await handedOver();
      const kept = await keptOf(personId, runId);
      if (kept === undefined) {
        throw new Error(`Run ${runId} is not handed over yet`);
      }
      return kept;
    },
    { timeout: 30_000, interval: 100 }
  );

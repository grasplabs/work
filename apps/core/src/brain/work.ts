import { storeBytesMax, storeKindOf } from "@grasp-os/brain/contract";
import type {
  AskModel,
  Embedders,
  SourceId,
  WorkOverview,
} from "@grasp-os/brain/contract";
import { storeNearLimit } from "@grasp-os/shared/brain-report";
import { log } from "@grasp-os/shared/log";

import { handOversOf } from "./handovers.ts";
import type { Producers } from "./handovers.ts";
import { askModel, contextTokensOf, embeddersOf } from "./model.ts";
import { sourceKeyOf, sourceRefSchema } from "./source-keys.ts";
import type { SourceRef } from "./source-keys.ts";
import { brain, forgetOwnStoreHealth, keepOwnStoreHealth } from "./stores.ts";
import type { OwnStoreHealth } from "./stores.ts";
import { checked } from "./validation.ts";

/**
 * One tick of the Brain's background work at `at`, the time core's clock
 * runs it: the store sweeps what adds that never finished left, repacks a
 * few blocks of vector codes, keeps its vectors to core's embedding model,
 * then runs what is due in its queue, its model calls through core's
 * gateway, its passages through core's bulk embedders and its hand-overs
 * through `producers`: core's (brain/source-producers.ts `producersOf`), which the
 * clock gives. Required, so no tick of the shared store forgets them; a
 * tick that hands nothing over says so with producers that read nothing.
 * Harmless late or twice.
 */
export const workBrain = async (
  env: Env,
  at: Date,
  producers: Producers
): Promise<void> => {
  await brain(env).work({
    ask: askModel(env),
    at,
    embedders: await embeddersOf(env),
    handOvers: handOversOf(env, producers),
    contextTokens: await contextTokensOf(env),
  });
};

/**
 * What a person's own store tells core of itself as its tick ends, done or
 * `failed` (brain/stores.ts): numbers and flags, from its overview, field by
 * field. Nothing that names anything: no item's kind, key, error or
 * words, and no size, only whether it is near its limit.
 */
const healthOf = (
  overview: WorkOverview,
  failed: boolean,
  at: Date
): OwnStoreHealth => {
  let waiting = 0;
  let oldest: number | null = null;
  for (const { count, oldestAddedAt } of overview.waiting) {
    waiting += count;
    const added = oldestAddedAt.getTime();
    oldest = oldest === null ? added : Math.min(oldest, added);
  }
  return {
    reportedAt: at,
    waiting,
    oldestWaitingAt: oldest === null ? null : new Date(oldest),
    parked: overview.parkedCount,
    failing:
      failed ||
      overview.paused !== null ||
      overview.ledgerReplay !== "through" ||
      Object.values(overview.stepsFailed).some((failure) => failure !== null),
    notRebuilt:
      overview.embedding.model !== null && !overview.embedding.rebuilt,
    nearLimit: storeNearLimit({
      bytes: overview.storeBytes,
      limitBytes: storeBytesMax,
    }),
  };
};

/**
 * What the store named `name` works with on its own alarm (core's
 * BrainStore, brain/store.ts), when it is a person's own: core's model
 * gateway and embedders, as the clock gives the shared store's tick
 * (`workBrain`), and its health row kept for staff's totals. No
 * hand-overs: a person's own store never queues one. Only the store
 * itself asks, inside its own object, by its own name: so it works for
 * no one but its person, and its row is its own.
 */
export const alarmHostOf = async (
  env: Env,
  name: string | undefined,
  proposalRuns: (person: string, subject: string) => Promise<SourceRef[]>
): Promise<{
  ask: AskModel;
  embedders: Embedders;
  contextTokens: number | null;
  proposalSources: (subject: string) => Promise<SourceId[]>;
  report: (overview: WorkOverview, failed: boolean) => Promise<void>;
}> => {
  const kind = storeKindOf(name);
  if (kind.kind !== "person") {
    throw new Error("Only a person's own store works on its own alarm");
  }
  return {
    ask: askModel(env),
    // Which runs a skill's draft is drawn from, as core picks them for its
    // person as it runs (skills/proposals.ts): the queue names none.
    proposalSources: async (subject) => {
      const runs = await proposalRuns(kind.person, subject);
      return runs.map((source) =>
        sourceKeyOf(checked(sourceRefSchema, source))
      );
    },
    embedders: await embeddersOf(env),
    // What extraction cuts the person's own sources to, as the shared
    // store's tick does (`workBrain`).
    contextTokens: await contextTokensOf(env),
    report: async (overview, failed) => {
      const at = new Date();
      try {
        // A store that holds nothing any more (erasures took it all) has
        // no row: staff's count is of stores that hold anything. One
        // whose ledger isn't read through shows nothing of what it holds,
        // so it keeps its row, as failing.
        await (overview.ledgerReplay === "through" && !overview.holding
          ? forgetOwnStoreHealth(env, kind.person, at)
          : keepOwnStoreHealth(
              env,
              kind.person,
              healthOf(overview, failed, at)
            ));
      } catch {
        // Stale until the next tick: logged by a fixed name alone.
        log.warn("brain.own_store_health_unkept", {});
      }
    },
  };
};

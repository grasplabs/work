// A host with nothing to do, for the tests that need a tick of a store
// and no answer of its host's: no model, no embeddings, no hand-overs.
import type {
  AskModel,
  Embedders,
  HandOvers,
  WorkRequest,
} from "@grasp-os/brain/contract";

import type { BrainStore } from "../src/store.ts";

/** A model that answers nothing. */
export const quietAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "answer", text: "", model: "test/model" };
};

/** A model that refuses all it is asked. */
export const refusingAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "refused" };
};

/** The host's embedders while no model runs. */
export const noEmbedders: Embedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" };
  },
};

/** A host that hands nothing over. */
export const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

/**
 * What a tick now is given by a host with nothing to do, but for what
 * `host` sets.
 */
export const workRequest = (host: Partial<WorkRequest> = {}): WorkRequest => ({
  ask: quietAsk,
  at: new Date(),
  embedders: noEmbedders,
  handOvers: noHandOvers,
  contextTokens: null,
  ...host,
});

/** One tick of `store` (`workRequest`). */
export const tick = async (
  store: Pick<DurableObjectStub<BrainStore>, "work">,
  host?: Partial<WorkRequest>
): Promise<void> => {
  await store.work(workRequest(host));
};

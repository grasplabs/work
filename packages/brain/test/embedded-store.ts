// A store with passages in it, embedded through the store's own work by
// embedders the test gives: the host's side, and the outside system, faked.
import type {
  Access,
  AskModel,
  EmbedModel,
  Embedders,
  HandOvers,
} from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";

import type { BrainStore } from "../src/store.ts";

/** A model that answers nothing: no work here asks one. */
const quietAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "answer", text: "", model: "test/model" };
};

/** No side of hand-overs: a person's own store queues none. */
const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

/** A model that places every passage alike. */
const placingModel: EmbedModel = { name: "placing", build: "1" };

/** The host's embedders, running `placingModel`. */
export const placing: Embedders = {
  model: placingModel,
  embed: async ({ texts }) => {
    await Promise.resolve();
    return {
      kind: "vectors",
      model: placingModel,
      results: texts.map(() => [1, 0]),
    };
  },
};

/** How many sources an add call waits on at once. */
const addingAtOnce = 50;

/** Adds `count` memories, twenty an add, on the first of `addPassages`. */
export const addMemories = async (
  store: DurableObjectStub<BrainStore>,
  count: number,
  access: Access
): Promise<void> => {
  for (let at = 0; at < count; at += 20) {
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await store.addMemories({
      change: crypto.randomUUID(),
      access,
      entities: [{ key: "b", kind: "customer", names: ["Bilby"] }],
      memories: Array.from({ length: 20 }, (_, index) => ({
        about: "b",
        type: "fact",
        statement: `Bilby fact ${at + index}`,
        speaker: { kind: "system" },
        basis: {
          kind: "source",
          source: "test:passages/0",
          version: 1,
          quote: "Numbat note 0",
        },
      })),
    });
  }
};

/** Most ticks a store is given to embed what it was given. */
const ticksMax = 200;

/** Adds `count` one-passage sources, a few at a time, all in `group` if given. */
export const addPassages = async (
  store: DurableObjectStub<BrainStore>,
  count: number,
  access: Access,
  group?: string
): Promise<void> => {
  for (let at = 0; at < count; at += addingAtOnce) {
    // oxlint-disable-next-line no-await-in-loop -- a few at a time
    await Promise.all(
      Array.from(
        { length: Math.min(addingAtOnce, count - at) },
        async (_, index) =>
          await store.addSource({
            source: `${group ?? "test:passages"}/${at + index}`,
            change: "1",
            group,
            text: `Numbat note ${at + index}`,
            access,
          })
      )
    );
  }
};

/** Ticks `store` until its `table` holds `rows` rows. */
export const tickUntilIn = async (
  store: DurableObjectStub<BrainStore>,
  table: "unembeddable" | "vector_codes" | "memory_vector_codes",
  rows: number,
  embedders: Embedders
): Promise<void> => {
  const kept = async () =>
    await runInDurableObject(
      store,
      (_instance, state) =>
        state.storage.sql
          .exec<{ kept: number }>(`SELECT count(*) AS kept FROM ${table}`)
          .one().kept
    );
  for (let tick = 0; ; tick += 1) {
    // oxlint-disable-next-line no-await-in-loop -- read after each tick
    if ((await kept()) >= rows) {
      return;
    }
    if (tick >= ticksMax) {
      throw new Error(
        `The store didn't take its passages in ${ticksMax} ticks`
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    await store.work({
      ask: quietAsk,
      at: new Date(),
      embedders,
      handOvers: noHandOvers,
      contextTokens: null,
    });
  }
};

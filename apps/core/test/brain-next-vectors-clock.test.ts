import type { Access, ChunkRef } from "@grasp-os/brain-next/contract";
import {
  defineWork,
  enqueueWork,
  repackPerTick,
} from "@grasp-os/brain-next/work";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { brainWorkOverview, workBrain } from "../src/brain-next.ts";
import { noProducers } from "./no-producers.ts";

// The repack of vector codes as core's clock ticks the Brain's store
// (GRA-1766): each tick repacks at most `repackPerTick` marked blocks, the
// rest the next, and runs the queue whatever its repack did. In a file of
// their own, so a tick works only what these tests put: a tick also embeds
// every chunk lacking the host's model (embedding.ts), with the real
// embedder, and, once its walk is over, drops the codes of the oldest
// model that isn't the host's, a few blocks a tick (`dropStep`). The
// store the other vector tests fill would make the first tick here embed
// all of theirs.
//
// One block of chunks serves many models: the same 1,024 chunks, one
// source of a single chunk and another of the rest, are put under models
// of one dimension each, a block of each model's own. A new version of
// the single chunk's source marks one block in each. Two older models
// have no blocks, so neither tick can clear a mark by dropping a model.

/** Chunks in a block. */
const block = 1024;

/** Most vectors a put takes. */
const perPut = 256;

/**
 * A paragraph long enough to be a chunk of its own (chunks.ts), the same
 * in every chunk: the embedder embeds one text once (embedding.ts), and
 * nothing here is about what the chunks say.
 */
const paragraph = "Lorem ipsum dolor sit amet. ".repeat(25);

/** The one store, which core's clock ticks. */
const store = () => env.BRAIN_STORE.getByName("brain");

/** `count` paragraphs, each with `suffix`. */
const textOf = (count: number, suffix = ""): string =>
  Array.from({ length: count }, () => paragraph + suffix).join("\n\n");

/** A source of `count` chunks that `access` may read, as version 1. */
const sourceOf = async (access: Access, count: number): Promise<ChunkRef[]> => {
  const source = `test:${crypto.randomUUID()}`;
  const { version } = await store().addSource({
    source,
    change: crypto.randomUUID(),
    text: textOf(count),
    access,
  });
  return Array.from({ length: count }, (_, position) => ({
    source,
    version,
    position,
  }));
};

/** A model of its own, of one dimension, with a centre of zero. */
const newModel = () => ({
  name: `model-${crypto.randomUUID()}@build-1`,
  centre: [0],
});

/** Puts `chunks` for `model`, as many puts as it takes. */
const put = async (
  model: ReturnType<typeof newModel>,
  chunks: readonly ChunkRef[]
): Promise<void> => {
  for (let start = 0; start < chunks.length; start += perPut) {
    // oxlint-disable-next-line no-await-in-loop -- one put at a time
    await store().putVectors({
      model,
      vectors: chunks
        .slice(start, start + perPut)
        .map((chunk) => ({ chunk, vector: [1] })),
    });
  }
};

/**
 * One block's chunks, a person alone reads: the first a source of its
 * own, which a new version replaces, the other 1,023 another's.
 */
const blockOfChunks = async () => {
  const access: Access = {
    kind: "audience",
    group: `alone:person-${crypto.randomUUID()}`,
  };
  const gone = await sourceOf(access, 1);
  const kept = await sourceOf(access, block - 1);
  // Each tick can drop one older model. Give both a single kept code.
  await put(newModel(), kept.slice(0, 1));
  await put(newModel(), kept.slice(0, 1));
  return {
    chunks: [...gone, ...kept],
    /** Replaces the first chunk's source: one removed code in each block. */
    replace: async () => {
      await store().addSource({
        source: gone[0]?.source ?? "",
        change: crypto.randomUUID(),
        text: textOf(1, " Version two."),
        access,
      });
    },
  };
};

/** How many blocks hold removed codes, waiting for a repack. */
const markedBlocks = async (): Promise<number> =>
  await runInDurableObject(
    store(),
    (_instance, state) =>
      state.storage.sql
        .exec<{ blocks: number }>(
          "SELECT count(DISTINCT block) AS blocks FROM vector_removed"
        )
        .one().blocks
  );

/** Runs of `tickWork`, the queue's work in a tick. */
const tickRuns = { count: 0 };

/** Work for the queue of a tick that also repacks: it counts its runs. */
const tickWork = defineWork({
  kind: `test.tick_${crypto.randomUUID().replaceAll("-", "")}`,
  payload: z.strictObject({}),
  run: async () => {
    await Promise.resolve();
    tickRuns.count += 1;
  },
});

/** Puts an item of `tickWork` on the store's queue, due at once. */
const enqueueTickWork = async (): Promise<void> => {
  await runInDurableObject(store(), (_instance, state) => {
    enqueueWork(state.storage, tickWork, {
      key: `tick-${crypto.randomUUID()}`,
      payload: {},
      priority: "asked",
    });
  });
};

/** Breaks the store's SQL with `trigger` until the returned undo runs. */
const breakWith = async (name: string, trigger: string) => {
  await runInDurableObject(store(), (_instance, state) => {
    state.storage.sql.exec(
      `CREATE TRIGGER ${name} ${trigger} BEGIN SELECT RAISE(ABORT, 'Broken by the test'); END`
    );
  });
  return async () => {
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec(`DROP TRIGGER ${name}`);
    });
  };
};

describe("the Brain's vector way, as core's clock ticks it", () => {
  it("repacks at most its share of marked blocks a tick of core's clock, the rest the next, and runs the queue in the same tick", async () => {
    // One more marked block than a tick repacks: one in each model's.
    const { chunks, replace } = await blockOfChunks();
    const models = Array.from({ length: repackPerTick + 1 }, newModel);
    for (const model of models) {
      // oxlint-disable-next-line no-await-in-loop -- one model at a time
      await put(model, chunks);
    }
    await replace();
    const before = await markedBlocks();
    await enqueueTickWork();
    const ranBefore = tickRuns.count;
    await workBrain(env, new Date(), noProducers);
    const afterOne = await markedBlocks();
    const ranOne = tickRuns.count - ranBefore;
    await workBrain(env, new Date(), noProducers);
    expect({
      before,
      afterOne,
      ranOne,
      afterTwo: await markedBlocks(),
      ranTwo: tickRuns.count - ranBefore - ranOne,
    }).toStrictEqual({
      before: repackPerTick + 1,
      afterOne: 1,
      ranOne: 1,
      afterTwo: 0,
      ranTwo: 0,
    });
  });

  it("runs the queue in a tick whose repack fails, shows the failure, and clears it once a repack succeeds", async () => {
    // A marked block of the test's own.
    const { chunks, replace } = await blockOfChunks();
    await put(newModel(), chunks);
    await replace();
    const before = await markedBlocks();
    await enqueueTickWork();
    const ranBefore = tickRuns.count;
    const undo = await breakWith(
      "brain_test_tick_no_block_deletes",
      "BEFORE DELETE ON vector_blocks"
    );
    const at = new Date();
    try {
      await workBrain(env, at, noProducers);
    } finally {
      await undo();
    }
    const ran = tickRuns.count - ranBefore;
    const markedWhileBroken = await markedBlocks();
    const whileBroken = await brainWorkOverview(env);
    await workBrain(env, new Date(), noProducers);
    const fixed = await brainWorkOverview(env);
    expect({
      before,
      ran,
      markedWhileBroken,
      failed: whileBroken.stepsFailed.repack,
      embedding: whileBroken.stepsFailed.embedding,
      markedAfter: await markedBlocks(),
      cleared: fixed.stepsFailed.repack,
    }).toStrictEqual({
      before: 1,
      ran: 1,
      markedWhileBroken: 1,
      failed: { at, reason: "failed" },
      embedding: null,
      markedAfter: 0,
      cleared: null,
    });
  });
});

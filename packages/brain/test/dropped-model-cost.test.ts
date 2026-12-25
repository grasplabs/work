// What a step of dropping a replaced model costs the store (vectors.ts
// `dropVectorsStep`): the blocks it takes, never a walk of the memories'
// packed codes left for later steps, or each step would hold up the store
// for all of them.
// Held by cost, as erasure-cost.test.ts is: no answer shows it.
import type { Access } from "@grasp-os/brain/contract";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { dropVectorsStep } from "../src/vectors.ts";
import {
  addMemories,
  addPassages,
  placing,
  tickUntilIn,
} from "./embedded-store.ts";
import { countRowsRead } from "./rows-read.ts";

const access: Access = { kind: "audience", group: "readers" };

/** The rows read by the first step, of a model that coded `memories` memories. */
const rowsOfFirstStep = async (memories: number): Promise<number> => {
  await reset();
  const store = env.BRAIN_STORE.getByName("brain");
  await addPassages(store, 1, access);
  await addMemories(store, memories, access);
  await tickUntilIn(store, "memory_vector_codes", memories, placing);
  const rowsReadBy = await countRowsRead(store);
  return await rowsReadBy(async () => {
    await runInDurableObject(store, (_instance, state) => {
      dropVectorsStep(state.storage.sql, "its successor", 1);
    });
  });
};

describe("a step of dropping a replaced model", () => {
  it(
    "reads no more rows however many packed codes it leaves",
    { timeout: 120_000 },
    async () => {
      const few = await rowsOfFirstStep(300);
      const many = await rowsOfFirstStep(600);

      // 276 rows for both; a walk of the packed codes would read 300 more.
      expect(many - few).toBeLessThanOrEqual(3);
    }
  );
});

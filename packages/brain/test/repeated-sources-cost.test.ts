// What finding a person's repeated requests costs their store
// (repeated-sources.ts): it reads each request's own code, never every code
// of the person's, whose mail and files share one set of readers with their
// requests. Held by cost, as erasure-cost.test.ts is: no answer shows it.
import type { Access } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addPassages, placing, tickUntilIn } from "./embedded-store.ts";
import { countRowsRead } from "./rows-read.ts";

/** How many requests the person made, each in a chat of its own. */
const requests = 40;

/** The rows read to find what is repeated, beside `others` passages. */
const rowsFinding = async (others: number): Promise<number> => {
  const person = `person-${crypto.randomUUID()}`;
  const access: Access = { kind: "owner", person };
  const store = env.BRAIN_STORE.getByName(`person:${person}`);
  await addPassages(store, others, access);
  for (let chat = 0; chat < requests; chat += 1) {
    const group = `chat:${person}/${chat}`;
    // oxlint-disable-next-line no-await-in-loop -- one chat after the other
    await store.addSource({
      source: `${group}/1`,
      change: "1",
      group,
      text: `Which quolls did customer ${chat} order last week?`,
      access,
    });
  }
  await tickUntilIn(store, "vector_codes", others + requests, placing);
  const rowsReadBy = await countRowsRead(store);
  return await rowsReadBy(async () => {
    using repeated = await store.repeatedSources({
      reader: { person, groups: [] },
      prefix: `chat:${person}/`,
    });
    await repeated.next();
  });
};

describe("finding repeated requests", () => {
  it(
    "reads each other passage a few times at most, however many requests there are",
    { timeout: 120_000 },
    async () => {
      const few = await rowsFinding(50);
      const many = await rowsFinding(200);

      expect((many - few) / 150).toBeLessThan(10);
    }
  );
});

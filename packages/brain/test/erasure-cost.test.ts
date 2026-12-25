import type { Access, EmbedModel, Embedders } from "@grasp-os/brain/contract";
import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { BrainStore } from "../src/store.ts";
import { addPassages, placing, tickUntilIn } from "./embedded-store.ts";
import { countRowsRead } from "./rows-read.ts";

// What erasing a group costs the store (GRA-1812; the threat model and
// the numbers are on the issue). A group's erasure (a chat deleted, a
// connection disconnected) hides every source in it in one transaction,
// in the call, so no reader sees a source owed an erasure, and nothing
// is half hidden if the call is cut off. That call has a Durable Object
// request's 30 s of CPU, every retry alike: a cost that grows faster than
// the group would leave a large group visible for good.
//
// Measured in local workerd on a laptop, one call erasing 50,000
// one-chunk sources with no vectors, its first delete batch included:
// - nothing queued: 2.2 s;
// - an item queued for each source (an add queues one), before the queue
//   was indexed by key: 56 s, every item read again for each source; with
//   the index, 3.0 s.
// No answer shows the difference, so this file holds it by cost: the
// rows the store's SQL reads (rows-read.ts), a source at a time, for a
// group four times the size.

/**
 * The rows read, a source at a time, by erasing a group of `sources`
 * turns, each just added, so each still has its queued item.
 */
const rowsPerSourceErased = async (sources: number): Promise<number> => {
  const person = `person-${crypto.randomUUID()}`;
  const access: Access = { kind: "owner", person };
  const group = `chat:${crypto.randomUUID()}`;
  const store = env.BRAIN_STORE.getByName(`person:${person}`);
  const rowsReadBy = await countRowsRead(store);
  await addPassages(store, sources, access, group);
  const rows = await rowsReadBy(
    async () => await store.eraseSource({ source: group, reason: "deleted" })
  );
  return rows / sources;
};

describe("erasing a group", () => {
  // Threat 3 of GRA-1812: a call that can't finish fails every retry alike.
  it(
    "reads rows in proportion to its sources, not its sources times the store's queued work",
    { timeout: 120_000 },
    async () => {
      const small = await rowsPerSourceErased(50);
      const large = await rowsPerSourceErased(200);

      // A cost per source that grows with the group is one that can pass
      // the call's CPU for a group large enough. Before the queue was
      // indexed by key, a source of the larger group read 1.8 times the
      // rows of one of the smaller; with it, the same (65 rows).
      expect(large / small).toBeLessThan(1.25);
    }
  );
});

// What a version letting go of its texts costs (vectors.ts `forgetUnembeddable`,
// as a version stops being current or is erased): the passages a model
// couldn't embed are forgotten by their texts, every model's at once, so
// the store's `unembeddable` is read by text, not walked whole for each
// version. Filled through the store's own embedding, by host embedders
// whose model refuses every passage: the outside system faked, as the
// embedders are the host's.

/** A model that can't embed any passage, as the host's embedders say of it. */
const refusingModel: EmbedModel = { name: "refusing", build: "1" };

/** The host's embedders, running `refusingModel`. */
const refusing: Embedders = {
  model: refusingModel,
  embed: async ({ texts }) => {
    await Promise.resolve();
    return {
      kind: "vectors",
      model: refusingModel,
      results: texts.map(() => "unembeddable" as const),
    };
  },
};

/**
 * Rows an index seek may read more as the indexes grow deeper: a walk of
 * the table would read a row or more for each passage kept.
 */
const seekMargin = 3;

/**
 * The rows read by a new version of a source, and by its erasure, in a
 * store that keeps `unrelated` other passages its model couldn't embed.
 */
const rowsLettingGo = async (
  unrelated: number
): Promise<{ replaced: number; erased: number }> => {
  const person = `person-${crypto.randomUUID()}`;
  const access: Access = { kind: "owner", person };
  const store = env.BRAIN_STORE.getByName(`person:${person}`);
  await addPassages(store, unrelated, access);
  const source = `test:${crypto.randomUUID()}`;
  await store.addSource({ source, change: "1", text: "Quoll first", access });
  await tickUntilIn(store, "unembeddable", unrelated + 1, refusing);
  const rowsReadBy = await countRowsRead(store);
  const replaced = await rowsReadBy(
    async () =>
      await store.addSource({
        source,
        change: "2",
        text: "Quoll second",
        access,
      })
  );
  const erased = await rowsReadBy(
    async () => await store.eraseSource({ source, reason: "deleted" })
  );
  return { replaced, erased };
};

describe("a version letting go of its texts", () => {
  it(
    "reads no more rows however many other passages its store couldn't embed",
    { timeout: 120_000 },
    async () => {
      const few = await rowsLettingGo(20);
      const many = await rowsLettingGo(200);

      // Within what an index seek touches more as its tree grows deeper.
      // Before `unembeddable` was indexed by text, the store holding 180
      // more such passages read 179 more rows for the new version and 359
      // for the erasure (it lets go of both versions); with it, the same,
      // give or take a row as the sources' random keys sort.
      expect(
        Math.max(many.replaced - few.replaced, many.erased - few.erased)
      ).toBeLessThanOrEqual(seekMargin);
    }
  );
});

// What the last source of a set of readers costs to erase: the set goes
// with it, once no passage's code names it. Both that question and the
// foreign keys' own check read the codes by set (schema.ts), never walk
// the codes of everyone else.

/** Adds `count` memories the others read, twenty an add. */
const addMemories = async (
  store: DurableObjectStub<BrainStore>,
  count: number
): Promise<void> => {
  for (let at = 0; at < count; at += 20) {
    // oxlint-disable-next-line no-await-in-loop -- one add at a time
    await store.addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: "others" },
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

/**
 * The rows read by erasing the only source of a set of readers, in a store
 * that holds the codes of `others` passages others read, and of as many
 * memories of theirs.
 */
const rowsDroppingReaders = async (others: number): Promise<number> => {
  await reset();
  const store = env.BRAIN_STORE.getByName("brain");
  await addPassages(store, others, { kind: "audience", group: "others" });
  const source = "test:alone";
  await store.addSource({
    source,
    change: "1",
    text: "Quoll alone",
    access: { kind: "audience", group: "alone" },
  });
  await addMemories(store, others);
  await tickUntilIn(store, "vector_codes", others + 1, placing);
  await tickUntilIn(store, "memory_vector_codes", others, placing);
  const rowsReadBy = await countRowsRead(store);
  return await rowsReadBy(
    async () => await store.eraseSource({ source, reason: "deleted" })
  );
};

describe("the last source of a set of readers", () => {
  it(
    "is erased by reading no more rows however many passages others read",
    { timeout: 120_000 },
    async () => {
      const few = await rowsDroppingReaders(20);
      const many = await rowsDroppingReaders(200);

      // With the codes grouped by model first, the foreign keys' check
      // walked every code twice: 360 rows more for the 180 passages, and
      // as many for the 180 memories. Grouped by set, no more.
      expect(many - few).toBeLessThanOrEqual(seekMargin);
    }
  );
});

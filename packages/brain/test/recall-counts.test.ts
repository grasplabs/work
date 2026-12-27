// What staff see of recall (src/recall-counts.ts, GRA-1800): per way, how
// many recalls searched by it and how many it failed, and how many
// recalls the host made without the question's vector, by why; since the
// store started. Each test in the shared store from empty storage
// (`reset`), a new instance, so the counts start from nothing.
import type {
  Access,
  EmbedModel,
  Reader,
  RecallRequest,
  WorkOverview,
} from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { recallBudgetMax, vectorModelNameOf } from "../src/contract.ts";
import { recallFrom } from "./recalls.ts";
import { putVectorsIn } from "./vectors-in.ts";

/** This test's store: one of its own. */
const store = () => env.BRAIN_STORE.getByName("brain");

/** The host's model, as its embedder names it. */
const model: EmbedModel = { name: "counts-test", build: "1" };

const dimensions = 4;
const vector = [1, 0.1, 0.1, 0.1];

const reader: Reader & { person: string } = {
  person: "reader",
  groups: ["team:reader"],
};
/** A group only the reader is in: the shared store keeps nothing one person's alone. */
const own: Access = { kind: "audience", group: "team:reader" };

/** Adds `text` to a source of its own, with a vector for its first chunk. */
const addWithVector = async (text: string): Promise<void> => {
  const { source, version } = await store().addSource({
    source: `counts:${crypto.randomUUID()}`,
    change: crypto.randomUUID(),
    text,
    access: own,
  });
  await putVectorsIn(store(), {
    model: {
      name: vectorModelNameOf(model),
      centre: Array.from({ length: dimensions }, () => 0),
    },
    vectors: [{ chunk: { source, version, position: 0 }, vector }],
  });
};

/** Recalls `question` as the reader, whole, with `more`. */
const recall = async (question: string, more: Partial<RecallRequest> = {}) =>
  await recallFrom(store(), {
    question,
    reader,
    budget: { tokens: recallBudgetMax },
    ...more,
  });

/** The overview's recall counts. */
const countsOf = ({ recall: { ways, withoutMeaning } }: WorkOverview) => ({
  ways,
  withoutMeaning,
});

const counts = async () => countsOf(await store().workOverview());

/** A way's counts. */
const way = (recalls: number, failed = 0) => ({ recalls, failed });

/** `value` as a type it isn't: what a caller outside TypeScript could send. */
const unchecked = (value: unknown): never =>
  // SAFETY: the store checks what it is given; this hands it what the
  // type rules out, as a caller outside TypeScript could.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

const unexpectedHostCall = (): never => {
  throw new Error("An empty acknowledgement needs no host calls");
};

const noneWithout = { timed_out: 0, failed: 0, refused: 0, unusable: 0 };

describe("recall's counts, as staff see them", () => {
  beforeEach(async () => {
    await reset();
  });

  it("counts packed outcomes once and each lookup by way", async () => {
    await addWithVector("Harbor cranes unload pallets.");
    await recall("pallets");
    await recall("absent", { mode: "automatic" });
    const request = { reader, budget: { tokens: recallBudgetMax } };
    await store().find({ ...request, question: "pallets", mode: "automatic" });
    await store().find({ ...request, question: "unmatched" });
    const { recall: result } = await store().workOverview();
    const { since, ...totals } = result;
    expect(since).toBeInstanceOf(Date);
    expect(totals).toStrictEqual({
      ways: { words: way(4), exact: way(0), entities: way(4), meaning: way(0) },
      withoutMeaning: noneWithout,
      modes: { automatic: 1, search: 1 },
      empty: 1,
      trimmed: 0,
    });
  });

  it("counts each recall by the ways its question had something for, as of a moment never by meaning", async () => {
    await addWithVector("The invoice INV-2026-17 is paid by the supplier.");
    const meaning = { model, vector, floor: shippedModel.meaningFloor };
    const before = await counts();

    // Words alone; words and exact; words, exact and meaning; meaning as
    // of a moment is never searched; an empty question runs no way.
    await recall("supplier invoice");
    await recall("INV-2026-17 paid");
    await recall('"paid by the supplier"', { meaning });
    await recall("supplier", { meaning, asOf: new Date() });
    await recall("", { meaning });
    await recall("INV-2026-17", { only: "passages" });
    const after = await counts();

    expect({ before, after }).toStrictEqual({
      before: {
        ways: {
          words: way(0),
          exact: way(0),
          entities: way(0),
          meaning: way(0),
        },
        withoutMeaning: noneWithout,
      },
      // Only searches that include memories look for names.
      after: {
        ways: {
          words: way(5),
          exact: way(3),
          entities: way(4),
          meaning: way(1),
        },
        withoutMeaning: noneWithout,
      },
    });
  });

  it("counts a way whose search failed as failed, and the recall fails", async () => {
    await addWithVector("The pallets wait in hall three.");
    const meaning = { model, vector, floor: shippedModel.meaningFloor };
    // The vector way's codes can't be read: the store holds a vector of
    // the model, but its scan fails.
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec("ALTER TABLE vector_codes RENAME TO codes_away");
    });

    await expect(recall("pallets", { meaning })).rejects.toThrow(
      "no such table: vector_codes"
    );
    const afterMeaning = await counts();
    await runInDurableObject(store(), (_instance, state) => {
      state.storage.sql.exec("ALTER TABLE chunk_words RENAME TO words_away");
    });
    await expect(recall("pallets")).rejects.toThrow(
      "no such table: chunk_words"
    );
    const afterWords = await counts();
    // Memory words and entity names stay searchable without passage FTS.
    await recall("INV-2026-17 pallets", { only: "memories" });
    await expect(counts()).resolves.toStrictEqual({
      ways: {
        words: way(3, 1),
        exact: way(0),
        entities: way(1),
        meaning: way(1, 1),
      },
      withoutMeaning: noneWithout,
    });

    expect({ afterMeaning, afterWords }).toStrictEqual({
      afterMeaning: {
        // Meaning failed before the entities way ran.
        ways: {
          words: way(1),
          exact: way(0),
          entities: way(0),
          meaning: way(1, 1),
        },
        withoutMeaning: noneWithout,
      },
      // Words failed first: no other way ran.
      afterWords: {
        ways: {
          words: way(2, 1),
          exact: way(0),
          entities: way(0),
          meaning: way(1, 1),
        },
        withoutMeaning: noneWithout,
      },
    });
  });

  it("refuses unknown search modes and accepts vectors for memories alone", async () => {
    await expect(
      recall("pallets", { only: unchecked("other") })
    ).rejects.toThrow("The Brain refused it");
    await expect(
      recall("pallets", {
        only: "memories",
        meaning: { model, vector, floor: shippedModel.meaningFloor },
      })
    ).resolves.toMatchObject({ items: [] });
    await expect(
      recall("pallets", { only: "memories", withoutMeaning: "failed" })
    ).resolves.toMatchObject({ items: [] });
  });

  it("counts the recalls the host made without meaning by why, and refuses a reason with a vector or one it doesn't know", async () => {
    await addWithVector("The pallets wait in hall three.");

    await recall("pallets", { withoutMeaning: "timed_out" });
    await recall("pallets", { withoutMeaning: "timed_out" });
    await recall("pallets", { withoutMeaning: "unusable" });
    // A question of no word still went without meaning.
    await recall(" ", { withoutMeaning: "refused" });
    await expect(
      recall("pallets", {
        withoutMeaning: "failed",
        meaning: { model, vector, floor: shippedModel.meaningFloor },
      })
    ).rejects.toThrow("Gives a vector and why it has none");
    await expect(
      recall("pallets", { withoutMeaning: "failed", asOf: new Date() })
    ).rejects.toThrow(
      "Gives why it has no vector for a moment that takes none"
    );
    await expect(
      recall("pallets", { withoutMeaning: unchecked("slow") })
    ).rejects.toThrow("The Brain refused it");

    await expect(counts()).resolves.toStrictEqual({
      ways: {
        words: way(3),
        exact: way(0),
        entities: way(3),
        meaning: way(0),
      },
      withoutMeaning: { timed_out: 2, failed: 0, refused: 1, unusable: 1 },
    });
  });

  it("starts from nothing again, with a later start, once the store restarted", async () => {
    await addWithVector("The pallets wait in hall three.");
    await recall("pallets", { withoutMeaning: "failed" });
    await store().addSource({
      source: "counts:acknowledgement",
      change: "first",
      access: own,
      text: "Thanks for the update.",
      extract: {
        speaker: { kind: "outside" },
        saidAt: null,
        timeZone: "UTC",
        priority: "conversation",
      },
    });
    await store().work({
      at: new Date(),
      contextTokens: null,
      ask: unexpectedHostCall,
      embedders: { model: null, embed: unexpectedHostCall },
      handOvers: { handOver: unexpectedHostCall },
    });
    const { recall: before, extraction } = await store().workOverview();
    // So the next instance starts a moment later.
    await scheduler.wait(5);

    // The abort breaks the call that made it too.
    await expect(
      runInDurableObject(store(), (_instance, state) => {
        state.abort("Killed by the test");
      })
    ).rejects.toThrow("Killed by the test");
    const after = await store().workOverview();

    expect({
      skipped: extraction.skippedEmpty,
      before: before.ways.words.recalls,
      later: after.recall.since.getTime() > before.since.getTime(),
      modes: after.recall.modes,
      empty: after.recall.empty,
      trimmed: after.recall.trimmed,
      extraction: after.extraction,
      after: countsOf(after),
    }).toStrictEqual({
      skipped: 1,
      before: 1,
      later: true,
      modes: { automatic: 0, search: 0 },
      empty: 0,
      trimmed: 0,
      extraction: {
        since: after.recall.since,
        full: 0,
        diffed: 0,
        copied: 0,
        skippedEmpty: 0,
        batched: 0,
      },
      after: {
        ways: {
          words: way(0),
          exact: way(0),
          entities: way(0),
          meaning: way(0),
        },
        withoutMeaning: noneWithout,
      },
    });
  });
});

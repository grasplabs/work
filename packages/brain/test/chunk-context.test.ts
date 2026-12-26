import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { tick } from "./export-reads.ts";

const store = () => env.BRAIN_STORE.getByName("brain");
const reader = { person: "reader", groups: ["team:reader"] };
const add = async (source: string, text: string) =>
  await store().addSource({
    source,
    change: crypto.randomUUID(),
    text,
    access: { kind: "audience", group: "team:reader" },
  });

describe("the words of a passage's headings", () => {
  it("leave both word indexes once their source is erased, and nothing of another's goes", async () => {
    await add("manifest", "Outbound shipments.");
    await add("schedule", "Scheduled shipments.");
    const found = async (question: string) => {
      const { words } = await store().find({
        reader,
        question,
        budget: { tokens: 1000 },
      });
      return words.map(({ row, source }) => ({ row, source }));
    };
    const before = await found("shipments");
    expect(before).toHaveLength(2);
    await add("guide", "# Invoices\n\nOverview.\n\n## Archive\n\nRecords.");
    // Query both indexes directly. A removed version is invisible to recall
    // even when a posting survives its chunk.
    const postings = async () =>
      await runInDurableObject(store(), (_, state) => {
        const { sql } = state.storage;
        return {
          words: sql
            .exec(
              "SELECT rowid FROM chunk_words WHERE context MATCH 'invoices'"
            )
            .toArray(),
          stems: sql
            .exec("SELECT rowid FROM chunk_stems WHERE context MATCH 'invoic'")
            .toArray(),
        };
      });
    const indexed = await postings();
    expect(indexed.words).toHaveLength(1);
    expect(indexed.stems).toStrictEqual(indexed.words);
    await store().eraseSource({ source: "guide", reason: "deleted" });
    await tick(store());
    expect({
      ...(await postings()),
      kept: await found("shipment"),
    }).toStrictEqual({ words: [], stems: [], kept: before });
  });
});

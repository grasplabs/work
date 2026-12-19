import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import migrations from "../src/db/migrations/migrations.js";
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

/** Restore the populated store's pre-context indexes, then run the shipped migration. */
const migrate = async () => {
  await runInDurableObject(store(), (_, state) => {
    const { sql } = state.storage;
    state.storage.transactionSync(() => {
      sql.exec("ALTER TABLE chunks DROP COLUMN context");
      const rows = sql
        .exec<{ rowid: number; text: string; stems: string }>(
          `SELECT chunk_words.rowid AS rowid, text, stems FROM chunk_words
          JOIN chunk_stems ON chunk_stems.rowid = chunk_words.rowid`
        )
        .toArray();
      for (const statement of migrations.migrations.m0006.split(
        "--> statement-breakpoint"
      )) {
        if (/chunks?_(?:words|stems)/u.test(statement)) {
          sql.exec(statement);
        }
      }
      for (const { rowid, text, stems } of rows) {
        sql.exec(
          "INSERT INTO chunk_words(rowid, text) VALUES (?, ?)",
          rowid,
          text
        );
        sql.exec(
          "INSERT INTO chunk_stems(rowid, stems) VALUES (?, ?)",
          rowid,
          stems
        );
      }
      for (const statement of migrations.migrations.m0039.split(
        "--> statement-breakpoint"
      )) {
        sql.exec(statement);
      }
    });
  });
};

describe("migrating to passage context", () => {
  it("preserves word and stem row IDs and erases newly indexed breadcrumbs", async () => {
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
    await migrate();
    expect({
      word: await found("shipments"),
      stem: await found("shipment"),
    }).toStrictEqual({ word: before, stem: before });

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

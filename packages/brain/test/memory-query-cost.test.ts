import { reset } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

import { recallLimit } from "../src/contract.ts";
import {
  audience,
  fact,
  readerOf,
  remember,
  shared,
} from "./entity-helpers.ts";
import { countRowsRead } from "./rows-read.ts";

const reader = { person: "reader", groups: ["sales", "office"] };
const mention = async (group: string, value: string) =>
  await remember(
    audience(group),
    [
      {
        key: "p",
        kind: "person",
        names: ["Alex Jones"],
        identifiers: [{ type: "email", value: "alex@example.test" }],
      },
    ],
    [fact("p", `Works in ${value}`, { attribute: "location", value }, group)]
  );

const directory = async (group: string, count: number) => {
  let latest: string[] = [];
  for (let start = 0; start < count; start += 100) {
    const keys = Array.from({ length: 100 }, (_, i) => `person${start + i}`);
    // oxlint-disable-next-line no-await-in-loop -- each batch has its own learned time
    const added = await remember(
      audience(group),
      keys.map((key) => ({ key, kind: "person", names: [`Employee ${key}`] })),
      keys.map((key) =>
        fact(key, `Engineer ${key}`, { attribute: "role", value: "engineer" })
      )
    );
    latest = added.memories;
  }
  return latest;
};

describe("memory query costs", () => {
  it("judges a dispute across visible aliases among ten thousand identical roles", async () => {
    await reset();
    const first = await mention("sales", "Paris");
    const second = await mention("office", "Berlin");
    expect(first.entities.p).not.toBe(second.entities.p);
    await directory("sales", 10_000);
    const store = shared();
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const { facts } = await store.listContested({ reader });
      expect(facts.map((f) => f.memories.map((m) => m.id))).toStrictEqual([
        [...second.memories, ...first.memories],
      ]);
    });
    const separate = await store.listContested({
      reader: readerOf("reader", "sales"),
    });
    expect(separate.facts).toStrictEqual([]);
    expect(rows).toBeLessThan(80_000);
  });

  it("cuts word matches by score, learned time and descending id within the reader's audience", async () => {
    await reset();
    const best = await remember(
      audience("office"),
      [{ key: "p", kind: "person" }],
      [fact("p", "Engineer robotics")]
    );
    const latest = await directory("sales", 2000);
    await directory("hidden", 100);
    const store = shared();
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const { memories } = await store.find({
        reader,
        question: "engineer robotics",
        budget: { tokens: 20_000 },
      });
      expect(memories.words.map((m) => m.id)).toStrictEqual([
        ...best.memories,
        ...latest
          .toSorted()
          .toReversed()
          .slice(0, recallLimit - 1),
      ]);
    });
    expect(rows).toBeLessThan(30_000);
  });

  it("pages cards by their first visible mention across a later alias and a private directory", async () => {
    await reset();
    const first = await mention("sales", "Paris");
    const next = await remember(
      audience("office"),
      [{ key: "p", kind: "person", names: ["Jo Hill"] }],
      [fact("p", "Marketing")]
    );
    await mention("office", "Berlin");
    await directory("hidden", 2000);
    const store = shared();
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const page = await store.findEntities({ reader, limit: 1 });
      expect(page.entities.map((e) => e.id)).toStrictEqual([first.entities.p]);
      expect(page.more).toBeTruthy();
      const last = await store.findEntities({
        reader,
        limit: 1,
        after: page.next,
      });
      expect(last.entities.map((e) => e.id)).toStrictEqual([next.entities.p]);
      expect(last.more).toBeFalsy();
    });
    expect(rows).toBeLessThan(1500);
  });

  it("keeps a reader's confirmation beyond the first batch and discounts it without the rival", async () => {
    await reset();
    const keys = Array.from({ length: recallLimit + 1 }, (_, i) => `staff${i}`);
    const people = keys.map((key) => ({
      key,
      kind: "person" as const,
      names: [`Staff member ${key}`],
    }));
    const added = await remember(
      audience("sales"),
      people,
      keys.map((key) =>
        fact(key, "Engineer", { attribute: "role", value: "engineer" })
      )
    );
    await remember(
      audience("office"),
      people,
      keys.map((key) =>
        fact(key, "Manager", { attribute: "role", value: "manager" }, "office")
      )
    );
    const store = shared();
    const [mine = "", ...others] = added.memories.toSorted();
    for (const memory of added.memories) {
      // oxlint-disable-next-line no-await-in-loop -- confirm each independent dispute
      await expect(
        store.confirmMemory({
          reader: memory === mine ? reader : { ...reader, person: "other" },
          memory,
        })
      ).resolves.toBe("done");
    }
    const query = { question: "engineer", budget: { tokens: 20_000 } };
    const both = await store.find({ ...query, reader });
    expect(both.memories.words.map(({ id }) => id)).toStrictEqual(
      [mine, ...others.toReversed()].slice(0, recallLimit)
    );
    expect(both.memories.words[0]?.confirmedByReader).toBeTruthy();
    const sales = await store.find({
      ...query,
      reader: readerOf("reader", "sales"),
    });
    expect(sales.memories.words.map(({ id }) => id)).toStrictEqual(
      others.toReversed()
    );
    expect(
      sales.memories.words.every(({ confirmed }) => confirmed === null)
    ).toBeTruthy();
  });
});

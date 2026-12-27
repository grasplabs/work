import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { recallLimit } from "../src/contract.ts";
import { packAcross } from "../src/recall-across-stores.ts";
import { shared } from "./entity-helpers.ts";
import { recallFrom } from "./recalls.ts";

const reader = { person: "reader", groups: ["team:planning"] };
const own = () => env.BRAIN_STORE.getByName("person:reader");
const request = (question: string) => ({
  question,
  reader,
  mode: "automatic" as const,
  budget: { tokens: 3000 },
});

const add = async (source: string, text: string, group = "team:planning") =>
  await shared().addSource({
    source,
    text,
    change: source,
    access: { kind: "audience", group },
  });

// Counting hidden hits would let a reader infer a term's presence from
// the order of two public answers, even if the hidden text never leaked.
describe("automatic passage recall", () => {
  beforeEach(async () => {
    await reset();
  });

  it("counts a readable chunk once across indexes and never counts another team's hits", async () => {
    await add("dock", "Dock.");
    await add("bay", "Dock in the bay.");
    await add("crane", "Crane at the north entrance.");
    const asked = request("crane dock");
    const before = await shared().find(asked);
    expect(before.automatic?.counts).toStrictEqual([1, 2]);
    const packed = await recallFrom(shared(), asked);
    expect(packed.items[0]?.source).toBe("crane");
    await add("hidden", "Crane. ".repeat(600), "team:other");
    const after = await shared().find(asked);
    expect(after.automatic).toStrictEqual(before.automatic);
    await expect(recallFrom(shared(), asked)).resolves.toStrictEqual(packed);
  });

  it("prefers the folded word over a shorter stem collision and leaves stop-only hits to search", async () => {
    await add("verbatim", "RATE changes every month.");
    await add("stem", "The rat.");
    await add("stop", "The invoice.");
    const asked = request("the rate");
    const automatic = await recallFrom(shared(), asked);
    expect(automatic.items.map((item) => item.source)).toStrictEqual([
      "verbatim",
      "stem",
    ]);
    const explicit = await recallFrom(shared(), { ...asked, mode: undefined });
    expect(explicit.items.map((item) => item.source)).toStrictEqual([
      "stem",
      "verbatim",
      "stop",
    ]);
  });

  it("merges frequencies before cutting an equal-coverage tie across stores", async () => {
    for (let i = 0; i < recallLimit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- preserve the source order
      await add(`dock-${i}`, "Dock.");
    }
    await add("crane", "Crane.");
    const asked = request("dock crane");
    const sharedHits = await shared().find(asked);
    expect(
      packAcross(asked.question, 3000, [sharedHits]).items[0]?.source
    ).toBe("crane");
    const text = Array.from({ length: recallLimit + 1 }, (_, i) =>
      `Crane ${i}.`.padEnd(650, "x")
    ).join("\n\n");
    await own().addSource({
      source: "personal",
      text,
      change: "personal",
      access: { kind: "owner", person: "reader" },
    });
    const personal = await own().find(asked);
    const split = packAcross(asked.question, 3000, [sharedHits, personal]);
    expect(split.items[0]?.text).toBe("Dock.");
    await add("personal", text);
    await expect(recallFrom(shared(), asked)).resolves.toStrictEqual(split);
  });

  it("keeps checked sources out of frequencies even before removal", async () => {
    await add("dock", "Dock.");
    await add("crane", "Crane.");
    const asked = { ...request("dock crane"), checked: ["drawing:"] };
    const before = await recallFrom(shared(), asked);
    await add("drawing:gone", "Dock.");
    const finding = await shared().find(asked);
    expect(finding.automatic?.counts).toStrictEqual([1, 1]);
    await shared().removeSources({ sources: ["drawing:gone"] });
    await expect(recallFrom(shared(), asked)).resolves.toStrictEqual(before);
  });

  it("ranks a checked-only customer name above a common unchecked word", async () => {
    await Promise.all(
      Array.from(
        { length: 10 },
        async (_, i) => await add(`dock-${i}`, "Dock.")
      )
    );
    await add("record:customer", "Orchard.");
    const asked = { ...request("dock orchard"), checked: ["record:"] };
    const finding = await shared().find(asked);
    expect(finding.automatic?.counts).toStrictEqual([10, 0]);
    expect(finding.words[0]?.source).toBe("record:customer");
    expect(packAcross(asked.question, 3000, [finding]).items[0]?.source).toBe(
      "record:customer"
    );
  });

  it("retains all ten hits of the rarest pair across a crowded coverage tie", async () => {
    const terms =
      "dock crane harbor lighthouse cargo ferry bridge tunnel railway velvet".split(
        " "
      );
    const pairs = terms.flatMap((first, index) =>
      terms.slice(index + 1).map((second) => `${first} ${second}`)
    );
    // 45 pairs compete for 40 places. Raise the other eight frequencies
    // above the 18 hits for each word in the repeated pair.
    await Promise.all([
      ...pairs.map(async (pair) => await add(pair, pair)),
      ...Array.from(
        { length: 9 },
        async (_, i) => await add(`rare-${i}`, "Dock crane.")
      ),
      ...terms
        .slice(2)
        .flatMap((term) =>
          Array.from(
            { length: 10 },
            async (_, i) => await add(`${term}-${i}`, term)
          )
        ),
    ]);
    const found = await shared().find(request(terms.join(" ")));
    expect(found.words).toHaveLength(4 * recallLimit);
    expect(
      found.words.filter(({ text }) =>
        text.toLowerCase().includes("dock crane")
      )
    ).toHaveLength(recallLimit);
  });

  it("keeps the best combined log weight before cutting tied candidates", async () => {
    // Each of four pairs has counts (10, 40). Together they fill all 40
    // places under reciprocal scoring. The pair with counts (17, 17)
    // wins on log weight: (1 + 40/17)² > (1 + 40/10)(1 + 40/40).
    const rare = ["harbor", "ferry", "cargo", "bridge"];
    await Promise.all([
      ...rare.flatMap((term) =>
        Array.from(
          { length: 10 },
          async (_, i) => await add(`${term}-${i}`, `${term} dock`)
        )
      ),
      ...Array.from(
        { length: 17 },
        async (_, i) => await add(`pair-${i}`, "railway crane")
      ),
    ]);
    const asked = request(`${rare.join(" ")} dock railway crane`);
    const finding = await shared().find(asked);
    expect(finding.words).toHaveLength(4 * recallLimit);
    expect(finding.words[0]?.text).toBe("railway crane");
    expect(packAcross(asked.question, 3000, [finding]).items[0]?.text).toBe(
      "railway crane"
    );
  });

  it("keeps a focused passage ahead of forty longer hits on slightly rarer terms", async () => {
    const terms = ["harbor", "ferry", "cargo", "bridge"];
    await Promise.all([
      ...terms.flatMap((term) =>
        Array.from(
          { length: recallLimit },
          async (_, i) => await add(`${term}-${i}`, term.padEnd(550, " x"))
        )
      ),
      ...Array.from(
        { length: recallLimit + 1 },
        async (_, i) => await add(`dock-${i}`, "Dock.")
      ),
    ]);
    const asked = request(`${terms.join(" ")} dock`);
    const finding = await shared().find(asked);
    expect(finding.words).toHaveLength(4 * recallLimit);
    expect(packAcross(asked.question, 3000, [finding]).items[0]?.text).toBe(
      "Dock."
    );
  });

  it("bounds combinations and carries only one copy of the term metadata for checked records", async () => {
    const terms =
      "dock crane harbor lighthouse cargo ferry bridge tunnel railway velvet depot river orchard compass lantern anchor".split(
        " "
      );
    const pairs = terms.flatMap((first, index) =>
      terms.slice(index + 1).map((second) => `${first} ${second}`)
    );
    await Promise.all(
      pairs.map(async (pair, i) => await add(`record:${i}`, pair))
    );
    const store = shared();
    // Count metadata actually crossing the SQL boundary before find parses it.
    const copies: string[] = [];
    await runInDurableObject(store, (_instance, state) => {
      const { sql } = state.storage;
      const exec = sql.exec.bind(sql);
      Object.defineProperty(sql, "exec", {
        value: (...args: Parameters<typeof sql.exec>) => {
          const cursor = exec(...args);
          if (cursor.columnNames.includes("counts")) {
            const read = cursor.toArray.bind(cursor);
            Object.defineProperty(cursor, "toArray", {
              value: () => {
                const rows = read();
                for (const row of rows) {
                  for (const key of ["terms", "counts"]) {
                    if (typeof row[key] === "string") {
                      copies.push(key);
                    }
                  }
                }
                return rows;
              },
            });
          }
          return cursor;
        },
      });
    });
    const finding = await store.find({
      ...request(terms.join(" ")),
      checked: ["record:"],
    });
    expect(finding.words).toHaveLength(4 * recallLimit);
    expect(finding.automatic?.counts).toStrictEqual(terms.map(() => 0));
    expect(finding.terms.toSorted((a, b) => a - b)).toStrictEqual(
      terms.map((_, i) => i)
    );
    expect(copies).toStrictEqual(["terms", "counts"]);
  });

  it("prefers a tenfold rarer term even in a long passage without matching stop words", async () => {
    await Promise.all(
      Array.from(
        { length: 10 },
        async (_, i) => await add(`dock-${i}`, "The dock in the bay.")
      )
    );
    await add("crane", `Crane. ${"Equipment. ".repeat(120)}`);
    const pack = await recallFrom(shared(), request("the crane in a dock"));
    expect(pack.items[0]?.source).toBe("crane");
  });

  it("gives a rare literal more weight than a rare stem at equal coverage", async () => {
    await add("literal", "Rate sale for a longer period.");
    await add("stem", "Rat sales.");
    await add("common", "Sales.");
    const asked = request("rate sales");
    const finding = await shared().find(asked);
    expect(finding.words.slice(0, 2)).toMatchObject([
      { words: 2, exact: 1 },
      { words: 2, exact: 1 },
    ]);
    expect(packAcross(asked.question, 3000, [finding]).items[0]?.source).toBe(
      "literal"
    );
  });

  it("signals a trimmed unique word but keeps a date already ranked by words", async () => {
    await add("leader", "Harbor crane. Sunset dock.");
    await Promise.all(
      Array.from(
        { length: 8 },
        async (_, i) => await add(`support-${i}`, "Harbor dock crane.")
      )
    );
    await add("weak", "Lighthouse.");
    const asked = request('"Harbor crane" "Sunset dock" lighthouse');
    const automatic = await recallFrom(shared(), asked);
    expect([automatic.items.length, automatic.truncated]).toStrictEqual([
      8,
      true,
    ]);
    const explicit = await recallFrom(shared(), { ...asked, mode: undefined });
    expect(explicit.items.at(-1)?.source).toBe("weak");
    const { recall } = await shared().workOverview();
    expect(recall).toMatchObject({
      modes: { automatic: 1, search: 1 },
      trimmed: 1,
      empty: 0,
    });
    await add("dated", "Lighthouse on 4 May 2025.");
    const dated = await recallFrom(
      shared(),
      request('"Harbor crane" "Sunset dock" lighthouse 2025-05-04')
    );
    expect(dated.items.at(-1)?.source).toBe("dated");
    expect(dated.items).toContainEqual(
      expect.objectContaining({ source: "dated", found: "words" })
    );
  });

  it("keeps the automatic policy across an empty second pass", async () => {
    const asked = request("dock");
    await Promise.all(
      Array.from(
        { length: recallLimit },
        async (_, i) =>
          await add(`dock-${i}`, `Dock ${i}. Other business followed.`)
      )
    );
    const { items } = await recallFrom(shared(), asked);
    const empty = await own().find(request("unmatched"));
    expect(empty.automatic).toStrictEqual({ counts: [] });
    expect(
      packAcross("unmatched", 3000, [empty], {
        question: asked.question,
        findings: [await shared().find(asked)],
      }).items
    ).toStrictEqual(items);
  });

  it("leaves lower-ranked passages as cited excerpts when the budget could fit them all", async () => {
    for (let i = 0; i < recallLimit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- preserve the source order
      await add(`dock-${i}`, `Dock ${i}. Other business followed.`);
    }
    const asked = request("dock");
    const { items } = await recallFrom(shared(), asked);
    expect(items).toHaveLength(recallLimit - 1);
    expect(items[0]?.whole).toBeTruthy();
    expect(items.at(-1)?.text).toMatch(/^Dock \d\.$/u);
    expect(items.at(-1)).toMatchObject({
      whole: false,
      position: 0,
      version: 1,
    });
    const explicit = await recallFrom(shared(), { ...asked, mode: undefined });
    expect(explicit.items.map(({ whole }) => whole)).toStrictEqual(
      Array.from({ length: recallLimit }, () => true)
    );
  });
});

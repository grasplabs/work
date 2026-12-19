import { describe, expect, it } from "vite-plus/test";

import {
  packItemTokens,
  packMemoryTokens,
  recallLimit,
  tokensOf,
} from "../src/contract.ts";
import { exactsOf } from "../src/exact.ts";
import { fuse, packOf, quoteMaxLength, quoteOf } from "../src/pack.ts";
import type { Entry, Found } from "../src/pack.ts";
import { termsOf } from "../src/words.ts";

// The pure parts of the pack: the token estimate, fusion by rank, the
// quote, and fitting to a budget. Recall through core, with access, is
// tested in apps/core (brain-pack.test.ts).

/** A chunk found, by its row, with `text`. */
const passage = (row: number, text = `Chunk ${row}.`): Found => ({
  row,
  addedAt: 0,
  source: `upload:${row}`,
  version: 1,
  position: 0,
  text,
  found: "words",
});

/** `found` as an entry of a way's list. */
const entryOf = (found: Found): Entry => ({
  kind: "passage",
  key: `passage ${found.row}`,
  passage: found,
});

/** A chunk found, as an entry of a way's list. */
const chunk = (row: number, text?: string): Entry =>
  entryOf(passage(row, text));

/** An entry's chunk row. */
const rowOf = (entry: Entry): number =>
  entry.kind === "passage" ? entry.passage.row : -1;

/** An entry's chunk text. */
const textOf = (entry: Entry): string =>
  entry.kind === "passage" ? entry.passage.text : "";

/** What a question asks a quote for. */
const askedOf = (question: string) => ({
  terms: termsOf(question).telling,
  exacts: exactsOf(question),
});

/** A seeded generator: the same draws for the same seed. */
const drawsOf = (seed: number) => {
  let state = seed;
  return (bound: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % bound;
  };
};

/** Words in several scripts and widths, from one to four bytes a character. */
const alphabet = [
  "factuur",
  "Rechnung",
  "financiële",
  "ü",
  "договор",
  "請求書",
  "🧾",
  "𝔉𝔞𝔨𝔱𝔲𝔯",
  "INV-2024-0042",
  ".",
  "\n\n",
];

describe("the token estimate", () => {
  it("counts a third of a token per ASCII letter or space, a token per other ASCII character or two-byte character, and a token per byte past that", () => {
    expect(
      [
        "",
        "abc",
        "abcd",
        "The invoice is paid.",
        "INV-2024-0042: € 1.250,00",
        "financiële",
        "請求書",
        "🧾",
        "line\nline",
      ].map((text) => tokensOf(text))
    ).toStrictEqual([0, 1, 2, 8, 24, 4, 9, 4, 4]);
  });
});

const memory = (
  key: string,
  found: "words" | "entities",
  contested = false
): Extract<Entry, { kind: "memory" }> => ({
  kind: "memory",
  key,
  found,
  rivals: [],
  memory: {
    id: key,
    about: key,
    type: "fact",
    statement: key,
    attribute: null,
    object: null,
    value: null,
    quote: null,
    source: null,
    writer: "reader",
    speaker: { kind: "system" },
    validFrom: null,
    validUntil: null,
    learnedAt: new Date(0),
    endedAt: null,
    confirmed: null,
    contested,
    words: 1,
    exact: 1,
    step: 0,
    confirmedByReader: false,
    context: null,
  },
});

describe("fusion by rank", () => {
  it("puts a chunk two ways find above those one way finds, and the first list's first on a tie", () => {
    const [a, b, c, d] = [1, 2, 3, 4].map((row) => chunk(row));
    if (
      a === undefined ||
      b === undefined ||
      c === undefined ||
      d === undefined
    ) {
      throw new Error("Four chunks");
    }
    // c is third in the first list and second in the second: above both
    // firsts. a and b tie on 1/61: a's list was given first.
    expect(
      fuse([
        [a, d, c],
        [b, c],
      ]).ranked.map(rowOf)
    ).toStrictEqual([3, 1, 2, 4]);
  });

  it("keeps the full memory ranking when no other signal corroborates the leader", () => {
    const facts = Array.from({ length: recallLimit }, (_, i) =>
      memory(String(i), "words")
    );
    expect(fuse([facts], true)).toStrictEqual({
      ranked: facts,
      trimmed: false,
    });
  });

  it("keeps independent leaders and protected tails against three votes", () => {
    const leader = chunk(1);
    const meaning = entryOf({ ...passage(2), found: "meaning" });
    const tail = Array.from({ length: 8 }, (_, i) => chunk(i + 10));
    const first = memory("first", "words");
    const contested = memory("disputed", "words", true);
    const entity = memory("subject", "entities");
    const exact = entryOf({ ...passage(3), found: "exact" });
    const weak = chunk(4);
    const { ranked, trimmed } = fuse(
      [
        [leader, ...tail, weak],
        [meaning],
        [first, ...tail, contested],
        [leader, ...tail, entity],
        [leader, ...tail, exact],
      ],
      true
    );
    expect(ranked).toStrictEqual(
      expect.arrayContaining([first, meaning, contested, entity, exact])
    );
    expect(ranked).not.toContain(weak);
    expect(trimmed).toBeTruthy();
  });

  it("retains a supporting chunk only from the corroborated version", () => {
    const leader = chunk(1);
    const tail = Array.from({ length: 7 }, (_, i) => chunk(i + 10));
    const next = entryOf({ ...passage(2), source: "upload:1", position: 1 });
    const old = entryOf({
      ...passage(3),
      source: "upload:1",
      position: 1,
      version: 2,
    });
    const { ranked } = fuse([[leader, ...tail, next, old], [leader]], true);
    expect(ranked).toStrictEqual([leader, ...tail, next]);
  });

  it("keeps how the first list found a chunk it shares with another", () => {
    const exact = entryOf({ ...passage(1), found: "exact" });
    expect(fuse([[exact], [chunk(1)]]).ranked).toStrictEqual([exact]);
  });
});

describe("the quote", () => {
  it("is the sentence holding the most of the question's exact parts, then its words in any form", () => {
    const text =
      "The board met in May. Invoices are paid within thirty days. Invoice INV-7 was paid late, in June.";
    expect(quoteOf(text, askedOf("when are invoices paid"))).toBe(
      "Invoices are paid within thirty days."
    );
    expect(quoteOf(text, askedOf("was INV-7 paid"))).toBe(
      "Invoice INV-7 was paid late, in June."
    );
  });

  it("is a piece of a sentence too long to quote, cut at whitespace", () => {
    const text = `${"lorem ".repeat(100)}payment ${"ipsum ".repeat(100)}`;
    const quote = quoteOf(text, askedOf("payment"));
    expect(quote.length).toBeLessThanOrEqual(quoteMaxLength);
    expect(quote).toContain("payment");
    expect(text).toContain(quote);
  });
});

const long = (row: number) =>
  chunk(row, `Payment terms ${row}. ${"Other words here. ".repeat(40)}`);

const citedMemory = (
  key: string,
  row: number,
  evidence: string,
  context: string
) => {
  const entry = memory(key, "entities");
  return {
    ...entry,
    memory: {
      ...entry.memory,
      source: { source: `upload:${row}`, version: 1 },
      quote: evidence,
      context: { text: context, position: 0 },
    },
  };
};

describe("a pack", () => {
  it("quotes a shared boundary sentence once while keeping both distinct passages when they fit", () => {
    const quote = "Payment is due tomorrow.";
    const before = passage(1, `${"Earlier notes. ".repeat(50)}${quote}`);
    const after = {
      ...before,
      row: 2,
      position: 1,
      text: `${quote} ${"Later notes. ".repeat(50)}`.trim(),
    };
    const entries = [entryOf(after), entryOf(before)];
    const excerpts = packOf(entries, askedOf("payment"), 100, []);
    expect(excerpts.items.map(({ text }) => text)).toStrictEqual([quote]);
    const both = packOf(entries, askedOf("payment"), 2000, []);
    expect(both.items.map(({ text }) => text)).toStrictEqual([
      after.text,
      before.text,
    ]);
  });

  // Under a second on a laptop; a loaded CI runner took four to seven
  // times as long for the store's tests, past Vitest's 5 s default.
  it(
    "never passes its budget, multi-byte text and chunks larger than the budget included, and says when it was cut short",
    { timeout: 60_000 },
    () => {
      for (let seed = 1; seed <= 300; seed += 1) {
        const draw = drawsOf(seed);
        const found = Array.from(
          { length: 1 + draw(2 * recallLimit) },
          (_, row) =>
            chunk(
              row,
              Array.from(
                { length: 1 + draw(400) },
                () => alphabet[draw(alphabet.length)] ?? ""
              )
                .join(" ")
                .trim() || "x"
            )
        );
        const budget = 1 + draw(3000);
        const pack = packOf(
          found,
          askedOf("factuur INV-2024-0042"),
          budget,
          []
        );
        const spent = pack.items.reduce(
          (sum, item) => sum + packItemTokens(item),
          0
        );

        expect(spent, `seed ${seed}`).toBeLessThanOrEqual(budget);
        const whole = found.every((one) =>
          pack.items.some((item) => item.whole && item.text === textOf(one))
        );
        expect(pack.truncated, `seed ${seed}`).toBe(!whole);
        for (const item of pack.items) {
          const from = found.find(
            (one) => `upload:${rowOf(one)}` === item.source
          );
          expect(from && textOf(from), `seed ${seed}`).toContain(item.text);
        }
      }
    }
  );

  it("fits a leading quote before widening a later passage and refunds covered quotes for context", () => {
    const quote = "Delivery is on Friday.";
    const text = `Payment arrived. ${quote}`;
    const asked = askedOf("payment");
    const leading = citedMemory("delivery", 1, quote, text);
    const later = citedMemory(
      "terms",
      2,
      "Credit",
      "Credit terms apply after delivery."
    );
    const entries = [leading, chunk(1, text), later];
    const full = packOf(entries, asked, 3000, [], true);
    const budget =
      full.items.reduce((sum, item) => sum + packItemTokens(item), 0) +
      full.memories.reduce((sum, item) => sum + packMemoryTokens(item), 0);
    // The later context needs the tokens initially spent on the first quote.
    const tight = packOf(entries, asked, budget, [], true);
    expect(tight.items[0]?.whole).toBeTruthy();
    expect(tight.memories).toMatchObject([
      { quote: null, context: null },
      {
        quote: "Credit",
        context: { text: "Credit terms apply after delivery." },
      },
    ]);
    const distinct = packOf(
      [leading, chunk(3, text)],
      asked,
      budget -
        full.memories
          .slice(1)
          .reduce((sum, item) => sum + packMemoryTokens(item), 0),
      [],
      true
    );
    expect(distinct.memories[0]?.quote).toBe(quote);
    expect(distinct.items[0]?.whole).toBeFalsy();
  });

  it("gives every chunk's quote before any whole chunk, best first", () => {
    const found = [long(1), long(2), long(3)];
    const quotes = [1, 2, 3].map((row) => {
      const one = passage(row, textOf(long(row)));
      return { ...one, text: quoteOf(one.text, askedOf("payment")) };
    });
    const quotesOnly = quotes.reduce(
      (sum, quote) => sum + packItemTokens(quote),
      0
    );
    const pack = packOf(found, askedOf("payment"), quotesOnly, []);

    expect(
      pack.items.map(({ text, whole }) => ({ text, whole }))
    ).toStrictEqual(quotes.map(({ text }) => ({ text, whole: false })));
    expect(pack.truncated).toBeTruthy();
  });

  it("leaves out a chunk whose quote alone is over the budget, and goes on with the next", () => {
    const big = chunk(1, "请".repeat(quoteMaxLength));
    const small = chunk(2, "Small.");
    const pack = packOf([big, small], askedOf("small"), 10, ["missing"]);

    expect(pack).toStrictEqual({
      items: [
        {
          source: "upload:2",
          addedAt: 0,
          version: 1,
          position: 0,
          text: "Small.",
          whole: true,
          found: "words",
        },
      ],
      memories: [],
      contested: [],
      notFound: ["missing"],
      truncated: true,
    });
  });
});

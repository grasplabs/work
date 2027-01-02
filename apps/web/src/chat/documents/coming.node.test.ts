import { describe, expect, it } from "vite-plus/test";

import { comingIn, partsOf } from "./coming.ts";

// A document being written: which one shows, and how its words are cut so
// that drawing them costs the same however long it is.

const long = (word: string) => `${word} `.repeat(300).trim();

/** What `partsOf` must never cut in two: each is longer than a part. */
const whole = {
  list: Array.from({ length: 200 }, (_, at) => `- item ${at}\n`).join("\n"),
  numbered: Array.from({ length: 200 }, (_, at) => `${at}. item\n`).join("\n"),
  code: `\`\`\`\n${"const a = 1;\n\nlet b;\n\n".repeat(100)}\`\`\``,
  table: `| A | B |\n| - | - |\n${"| 1 | 2 |\n".repeat(200)}`,
};

describe("the parts of a document being written", () => {
  it("are its words, each block whole, and only the last changes as more come", () => {
    const markdown = [
      "# Plan",
      long("first"),
      whole.list,
      long("second"),
      whole.numbered,
      long("third"),
      whole.code,
      long("fourth"),
      whole.table,
      long("fifth"),
    ].join("\n\n");
    const parts = partsOf(markdown);
    expect(parts.join("\n")).toBe(markdown);
    for (const block of Object.values(whole)) {
      expect(parts.some((part) => part.includes(block.trim()))).toBeTruthy();
    }
    let before: string[] = [];
    for (let length = 0; length <= markdown.length; length += 7) {
      const now = partsOf(markdown.slice(0, length));
      expect(now.slice(0, before.length - 1)).toStrictEqual(
        before.slice(0, -1)
      );
      before = now;
    }
    expect(before.length).toBeGreaterThan(4);
  });
});

describe("the documents an answer is writing", () => {
  const document = { callId: "a", title: "Plan", markdown: "All of it." };
  const partial = { text: "", code: [], tools: [], reasoning: "" };
  const stored = [{ id: 2, documents: [document], end: "done" as const }];

  it("stay from their first words until their call has its result", () => {
    const coming = { ...document, markdown: "All" };
    const live = { live: true, partial: null, replies: stored, results: [] };
    expect(
      comingIn({
        ...live,
        partial: { ...partial, documents: [coming] },
        replies: [],
      })
    ).toStrictEqual([coming]);
    expect(comingIn(live)).toStrictEqual([document]);
    expect(
      comingIn({ ...live, results: [{ id: 3, callId: "a" }] })
    ).toStrictEqual([]);
    // A call of an earlier response's may have had the same ID.
    expect(
      comingIn({ ...live, results: [{ id: 1, callId: "a" }] })
    ).toStrictEqual([document]);
  });

  it("are a spreadsheet's too, by its newest rows", () => {
    const sheet = {
      callId: "b",
      title: "Budget",
      tabs: [{ name: "Costs", columns: [{ name: "What" }], rows: [["Desks"]] }],
    };
    expect(
      comingIn({
        live: true,
        partial: null,
        replies: [{ id: 2, documents: [sheet], end: "done" }],
        results: [],
      })
    ).toStrictEqual([
      {
        callId: "b",
        kind: "sheet",
        title: "Budget",
        markdown: "**Costs**\n\n| What |\n| --- |\n| Desks |",
      },
    ]);
  });

  it("are none of a response that broke off or an earlier turn's, once the answer goes on", () => {
    const live = { live: true, partial: null, replies: stored, results: [] };
    expect(
      comingIn({ ...live, replies: [{ ...stored[0], id: 2, end: "failed" }] })
    ).toStrictEqual([]);
    expect(comingIn({ ...live, ranAfter: 2 })).toStrictEqual([]);
    expect(comingIn({ ...live, ranAfter: 1 })).toStrictEqual([document]);
  });

  it("are none once it stopped, and none for a core that doesn't say", () => {
    expect(
      comingIn({ live: false, partial: null, replies: stored, results: [] })
    ).toStrictEqual([]);
    expect(
      comingIn({ live: true, partial, replies: [], results: [] })
    ).toStrictEqual([]);
  });
});

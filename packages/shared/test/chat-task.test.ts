import { describe, expect, it } from "vite-plus/test";

import {
  changedWork,
  chatChangeSchema,
  ChatChangeError,
  chatDocumentLimits,
  chatDocumentSchema,
  isChatSheet,
} from "../src/chat-task.ts";
import type { ChatDocument, ChatSheet } from "../src/chat-task.ts";
import { slidesOf } from "../src/slides.ts";

// A change of a document leaves all else as it was, letter for letter, or
// changes nothing at all.

const letter: ChatDocument = {
  title: "Offer",
  markdown: "# Offer\n\nThe price is 100.\n\nThe price holds until May.",
  format: "word",
};

const budget: ChatSheet = {
  title: "Budget",
  tabs: [
    {
      name: "2027",
      columns: [{ name: "What" }, { name: "Cost", type: "money" }],
      rows: [
        ["Rent", 100],
        ["Total", { formula: "SUM(B2:B2)" }],
      ],
      total: true,
    },
  ],
};

describe(changedWork, () => {
  it("changes the words named and nothing else, with nothing in them read as a pattern", () => {
    expect(
      changedWork(letter, {
        title: "Offer",
        changed: "The price",
        edits: [
          { find: "is 100", replace: "is $& 90 $1" },
          { find: "$& 90 $1", replace: "90" },
        ],
      })
    ).toStrictEqual({
      ...letter,
      markdown: "# Offer\n\nThe price is 90.\n\nThe price holds until May.",
      changed: "The price",
    });
  });

  it.each([
    ["more than once", "The price"],
    ["nowhere", "The cost"],
  ])("refuses words that stand %s", (words, find) => {
    expect(() =>
      changedWork(letter, {
        title: "Offer",
        changed: "It",
        edits: [{ find, replace: "x" }],
      })
    ).toThrow(words);
  });

  it("adds a row and moves the total under it", () => {
    const next = changedWork(budget, {
      title: "Budget",
      changed: "Added insurance",
      cells: [
        { cell: "A3", value: "Insurance" },
        { cell: "B3", value: 50 },
        { cell: "A4", value: "Total" },
        { tab: "2027", cell: "b4", value: { formula: "SUM(B2:B3)" } },
      ],
    });
    expect(isChatSheet(next) && next.tabs[0]?.rows).toStrictEqual([
      ["Rent", 100],
      ["Insurance", 50],
      ["Total", { formula: "SUM(B2:B3)" }],
    ]);
    // What it was changed from stays as it was.
    expect(budget.tabs[0]?.rows).toHaveLength(2);
  });

  it.each([
    ["a cell outside its columns", { cells: [{ cell: "C2", value: 1 }] }],
    ["a tab it hasn't", { cells: [{ tab: "2028", cell: "A2", value: 1 }] }],
    ["a row past the last", { cells: [{ cell: "A9999", value: 1 }] }],
    ["a column's name that is no text", { cells: [{ cell: "A1", value: 1 }] }],
    ["words of a sheet", { edits: [{ find: "Rent", replace: "x" }] }],
  ])("refuses %s", (_, change) => {
    expect(() =>
      changedWork(budget, { title: "Budget", changed: "It", ...change })
    ).toThrow(ChatChangeError);
  });

  it("refuses a change that leaves no document, or one too long", () => {
    for (const replace of [
      "",
      "x".repeat(chatDocumentLimits.markdownLength + 1),
    ]) {
      expect(() =>
        changedWork(letter, {
          title: "Offer",
          changed: "It",
          edits: [{ find: letter.markdown, replace }],
        })
      ).toThrow(ChatChangeError);
    }
  });

  it("takes edits or cells, never both or neither", () => {
    const change = { title: "Offer", changed: "It" };
    const edits = [{ find: "a", replace: "b" }];
    const cells = [{ cell: "A1", value: "b" }];
    expect(
      [change, { ...change, edits, cells }, { ...change, edits }].map(
        (each) => chatChangeSchema.safeParse(each).success
      )
    ).toStrictEqual([false, false, true]);
  });
});

describe(slidesOf, () => {
  it("reads slides between lines of ---, their titles and what is said with them", () => {
    expect(
      slidesOf(
        [
          "# Sales grew by 12%",
          "",
          "- North first",
          "",
          "Notes: Say why.",
          "And thank the team.",
          "",
          "---",
          "",
          "```yaml",
          "---",
          "# no title",
          "Notes: no notes",
          "```",
          "",
          "---",
          "",
          "---",
          "",
          "## Next steps ##",
        ].join("\n")
      )
    ).toStrictEqual([
      {
        title: "Sales grew by 12%",
        body: "- North first",
        notes: "Say why.\nAnd thank the team.",
      },
      {
        title: "",
        body: "```yaml\n---\n# no title\nNotes: no notes\n```",
        notes: "",
      },
      { title: "Next steps", body: "", notes: "" },
    ]);
  });

  it("bounds how many a deck may have", () => {
    const markdown = Array.from(
      { length: chatDocumentLimits.slides + 1 },
      (_, index) => `# ${index}`
    ).join("\n\n---\n\n");
    expect(
      ["powerpoint", "word"].map(
        (format) =>
          chatDocumentSchema.safeParse({ title: "Deck", markdown, format })
            .success
      )
    ).toStrictEqual([false, true]);
  });
});

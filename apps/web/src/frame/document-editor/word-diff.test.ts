import { describe, expect, it } from "vite-plus/test";

import { sideOf, wordDiff } from "./word-diff.ts";

// The inline diff of a rewrite, word by word: what stays, what goes and
// what comes, each side reading back exactly as written.

describe(wordDiff, () => {
  it("keeps the words both share and marks those taken out and put in", () => {
    expect(
      wordDiff(
        "We will try to maybe grow revenue.",
        "We will grow revenue by 10%."
      )
    ).toStrictEqual([
      { kind: "same", text: "We will " },
      { kind: "removed", text: "try to maybe " },
      { kind: "same", text: "grow revenue" },
      { kind: "added", text: " by 10%" },
      { kind: "same", text: "." },
    ]);
  });

  it("reads back as either text exactly, spaces and line breaks included", () => {
    const before = "First line,\n\nsecond   line with  spaces.";
    const after = "First line;\n\nthe second line, with spaces!";
    const parts = wordDiff(before, after);
    expect({
      before: sideOf(parts, "before"),
      after: sideOf(parts, "after"),
    }).toStrictEqual({ before, after });
  });

  it("is all added for a draft with no passage, and all same for no change", () => {
    expect({
      drafted: wordDiff("", "A fresh paragraph."),
      unchanged: wordDiff("Same words.", "Same words."),
      emptied: wordDiff("Gone now", ""),
    }).toStrictEqual({
      drafted: [{ kind: "added", text: "A fresh paragraph." }],
      unchanged: [{ kind: "same", text: "Same words." }],
      emptied: [{ kind: "removed", text: "Gone now" }],
    });
  });
});

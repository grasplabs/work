import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import { describe, expect, it } from "vite-plus/test";

import { plainWordsOf } from "./markdown-words.ts";

describe(plainWordsOf, () => {
  it("says every block, item and cell a space apart, without marks or rules", () => {
    expect(
      plainWordsOf(
        parseMarkdown(
          [
            "## Two *big*ger",
            "- one, `two`",
            "- [three](https://a.example)",
            "",
            "---",
            "",
            "| a | b |",
            "| - | - |",
            "| c | ![a chart](https://a.example/c.png) |",
          ].join("\n")
        )
      )
    ).toBe("Two bigger one, two three a b c a chart");
  });

  it("drops a tag as an answer does, and keeps it where it may be the words", () => {
    const read = parseMarkdown("Use List<String><br>here");
    expect([
      plainWordsOf(read),
      plainWordsOf(read, { literalHtml: true }),
    ]).toStrictEqual(["Use List here", "Use List<String><br>here"]);
  });
});

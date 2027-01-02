import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import { describe, expect, it } from "vite-plus/test";

import { linkReader } from "./answer-links.ts";

/** Where each link and definition stands, and where it leads. */
const placesOf = ({
  definitions,
  links,
}: ReturnType<ReturnType<typeof linkReader>>) =>
  [...definitions.map((node) => ({ node, url: node.url })), ...links].map(
    ({ node, url }) => ({
      url,
      at: [node, ...("children" in node ? node.children : [])].map(
        ({ position }) => [position?.start.offset, position?.end.offset]
      ),
    })
  );

const readAtOnce = (text: string) => placesOf(linkReader(parseMarkdown)(text));

describe(linkReader, () => {
  it.each([
    ["blocks", "One [1](w1).\n\n## Two [2](w2)\n\nThree [so](w1) they said."],
    ["a list", "- One [1](w1)\n- Two\n  - in [2](w2)\n\n  more [1](w1)\n- End"],
    [
      "a list set in",
      "1. One [1](w1)\n 2. Two\n\n    [2](w2)\n\n  3. End [1](w1)",
    ],
    ["what is no item after all", "- One\n- [two\n-three](w1) four"],
    ["what is no heading after all", "One\n\n[two\n#three](w1) four"],
    [
      "what is no table after all",
      "One\n\n[two\n| a |\n| - |\n\n[b\n| a |\n| - | c](w1)",
    ],
    [
      "a table",
      "One\n\n| a | b |\n| - | - |\n| c [1](w1) | 20 [2](w2) |\n\nTwo",
    ],
    ["code", "One\n\n```\n[1](w1)\n\n- [1](w1)\n```\n\nTwo [`]`](w1)"],
    ["code in an item", "- One\n- Two\n\n      [1](w1)\n\n  [1](w1)\n- End"],
    [
      "a list from 2 after indented code",
      "Run this:\n\n    npm i\n\n2. Then restart it.\n\n    See the notes [1](w1).\n\nEnd.",
    ],
    [
      "a link over two lines after indented code",
      "Run this:\n\n    npm i\n\n2. Then read [the\n3) report](w1) for more.\n\nEnd.",
    ],
    [
      "a list right under a paragraph",
      "One\n- 3)      [1](w1)\n- 1) Two\n\nThree [1](w1)",
    ],
    [
      "an empty item right under a paragraph",
      "One\n- 1) \n[3) \n\n    [1](w1)\n\nTwo",
    ],
    ["a late definition", "One [1][n].\n\nTwo [n].\n\n[n]: w1\n\nThree [n]."],
    ["a late note", "One [^1](w1).\n\nTwo.\n\n[^1]: Three [1](w1)\n\nFour"],
    [
      "lines ended otherwise",
      "- a\n- b\n      [1](w1)\r- c\r\n\r\nD [1](w1)\n\nE",
    ],
    [
      "a line nested deep",
      `One\n\n${"- ".repeat(40)}Two\n\n\`\`\`\n\n[1](w1) in code\n\`\`\`\n\nEnd [2](w2)`,
    ],
  ])("finds the same links as an answer comes as at once: %s", (_, body) => {
    const read = linkReader(parseMarkdown);
    for (let end = 0; end <= body.length; end += 1) {
      const text = body.slice(0, end);
      expect({ text, links: placesOf(read(text)) }).toStrictEqual({
        text,
        links: readAtOnce(text),
      });
    }
  });

  it.each([
    ["a word", `https://x.org/a b\n\nTwo\n\n${"c".repeat(1000)}`, "c\n\nEnd"],
    ["marks", "[1](w1) **b**\n\n".repeat(833), "[1](w1) **b**"],
    [
      "marks in a paragraph",
      `[1](w1)\n\nTwo\n\n${"*a ".repeat(1000)}`,
      "*a\n\nB",
    ],
  ])("finds what the parser does past its limits: %s", (_, body, more) => {
    const read = linkReader(parseMarkdown);
    read(body);
    expect(placesOf(read(body + more))).toStrictEqual(readAtOnce(body + more));
  });

  it("finds the links of the answer it is given, whatever it read before", () => {
    const read = linkReader(parseMarkdown);
    const answers = [
      "One [1](w1).\n\nTwo [2](w2).\n\nEnd.",
      "One [1](w1).\n\nAnother [3](w3).\n\nEnd.",
      "One [1](w1).\n\nTw",
      "- One [1](w1)\n- Two",
      "- One\n\nTwo [2](w2)\n\nEnd.",
      "- One\n\n\tmore [3](w3)",
      "- [One\n- Two\n- Three",
      "- [One\n  Two](w1)",
      "",
      "One [1](w1).\n\nTwo [2](w2).\n\nEnd.",
    ];
    expect(answers.map((text) => placesOf(read(text)))).toStrictEqual(
      answers.map(readAtOnce)
    );
  });

  it.each(["\n\n", "\n- "])(
    "parses only the last part again as an answer comes, parts set apart by %j",
    (apart) => {
      let parsed = 0;
      const read = linkReader((source) => {
        parsed = source.length;
        return parseMarkdown(source);
      });
      const part = `They met [1](w1), and it went well [2](w2).${apart}`;
      const each = Array.from({ length: 40 }, (_, at) => {
        read(part.repeat(at + 1));
        return parsed;
      });
      expect(Math.max(...each)).toBeLessThanOrEqual(3 * part.length);
    }
  );
});

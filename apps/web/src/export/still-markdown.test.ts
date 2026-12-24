import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vite-plus/test";

import { stillMarkdown } from "./still-markdown.ts";

interface Drawn {
  type: string;
  value?: string;
  tagName?: string;
  children?: Drawn[];
}

/** What another program would draw of `markdown` that can load something: its pictures, and its HTML as it stands. */
const drawn = (markdown: string): string[] => {
  const found: string[] = [];
  const visit = ({ type, value = "", tagName, children = [] }: Drawn) => {
    if (type === "raw" || tagName === "img") {
      found.push(tagName ?? value);
    }
    for (const child of children) {
      visit(child);
    }
  };
  Markdown({
    children: markdown,
    remarkPlugins: [remarkGfm],
    rehypePlugins: [() => visit],
  });
  return found;
};

const host = "https://pictures.example/?q=secret";

describe(stillMarkdown, () => {
  it("makes a picture a link and raw HTML text, and keeps all else as written", () => {
    const kept = [
      "# Offers",
      `[Read it](${host}), <https://example.com> and 3 < 4!`,
      `\`\`\`html\n![code](${host}) <img src="${host}">\n\`\`\``,
      "| a | b |\n| - | - |\n| 1<br>2 | 3 |",
    ].join("\n\n");

    expect(
      stillMarkdown(
        `${kept}\n\n![A chart](${host}) and <img src="${host}"> here.`
      )
    ).toBe(`${kept}\n\n[A chart](${host}) and &lt;img src="${host}"> here.`);
  });

  it.each([
    ["after a mark", `!![](${host})`],
    ["with a link behind it", `!![](${host})[a](${host})`],
    ["in another's words", `![![a](${host})](${host})`],
    ["in a link", `[![a](${host})](${host})`],
    [
      "before a line that looks like frontmatter's end",
      `---\n![a](${host})\n---`,
    ],
    ["by reference", `![a][b] ![b]\n\n[b]: ${host}`],
    ["after an escape", `\\\\![a](${host}) \\!![a](${host})`],
    ["in a block of HTML", `<div>\n![a](${host})\n<img src="${host}">\n</div>`],
    ["behind an escaped tag", `<div>\n\\<img src="${host}">\n</div>`],
    ["in a picture's words", `![\\](<img src="${host}">](${host})`],
    ["in maths", `$$![a](${host})$$`],
    ["in maths on lines of its own", `$$\n<img src="${host}">\n$$`],
    ["far in", `- a\n\n${" ".repeat(200)}b\n\n![a](${host})`],
    [
      "before code that a nested line moved",
      `- a\n\n${" ".repeat(200)}b\n\n![a](${host}) ${"c".repeat(90)} \`${"d".repeat(60)}\``,
    ],
    ["behind many marks", `${"a* ".repeat(1001)}![a](${host})`],
    ["in a block of HTML's code", `<div ">\n\`<img src="${host}">\``],
    ["in code under a line break", `<br>\n\`\`\`\n<img src="${host}">\n\`\`\``],
    [
      "after a CRLF line break opening an HTML block",
      `<br>\r\n\`\`\`\r\n\r\n![a](${host})\r\n\`\`\``,
    ],
    [
      "after a CR line break opening an HTML block",
      `<br>\r\`\`\`\n\n![a](${host})\n\`\`\``,
    ],
    ["behind a backtick in maths", `$$\`$$ \`<img src="${host}">\``],
    [
      "behind a tag's backtick",
      `<a title="\`"> ![b](${host}) \`![a](${host})\``,
    ],
    ["on a line of its own in code", `\`a\n<div>\n<img src="${host}">\n\``],
  ])("leaves no picture %s", (_where, markdown) => {
    expect(drawn(markdown)).not.toStrictEqual([]);
    expect(drawn(stillMarkdown(markdown))).toStrictEqual([]);
  });

  it("cleans code too where programs don't agree that it is code", () => {
    const picture = `![a](${host})`;
    expect(
      [
        `$$\`$$ ${picture} \``,
        `---\na: |\n  \`\`\`\n---\n${picture}\n\n\`\`\``,
        `---\na: "\n\`\`\`\n"\n...\n${picture}\n\n\`\`\``,
        `+++\na = """\n\`\`\`\n"""\n+++\n${picture}\n\n\`\`\``,
        `\`\`\`\n${picture}\n\`\`\`~`,
        `| \` | \` ${picture} \` |\n| - | - |`,
        `\`\`\`a |\n---\n${picture}\n\`\`\``,
        `[^1]: - \t${picture} b`,
      ].map((markdown) => stillMarkdown(markdown).includes("!["))
    ).toStrictEqual([false, false, false, false, false, false, false, false]);
  });
});

import { describe, expect, it } from "vite-plus/test";

import { pageTextOf } from "../src/web-search/page-text.ts";

const pageOf = (markdown: string) => pageTextOf(markdown, "docs.example.com");

describe("the words of a web page", () => {
  it.each([
    ["[Check [status]](//evil.example/a) now", "Check [status] now"],
    ["[Docs](https://evil.example/a(b(c))) here", "Docs here"],
    ['[Docs](https://evil.example/a "Read this") here', "Docs here"],
    ["[Sign in][1]\n\n[1]: https\\://evil.example/a", "Sign in"],
    ["[Sign in][1]\n\n[1]: https&#58;//evil.example/a", "Sign in"],
    ["[Sign in][1]\n\n[1]: //evil.example/a", "Sign in"],
    ['[Sign in][1]\n\n[1]: https://evil.example/a "Read this"', "Sign in"],
    ["Or <https://evil.example/a> here", "Or  here"],
    ["![px][1] 29 euros\n\n[1]: //evil.example/px.png", "29 euros"],
    ["[![logo](/l.png)](https://evil.example/) 29 euros", "29 euros"],
    ['<a href="//evil.example/a">Sign in</a> here', "Sign in  here"],
    ["<table><tr><td>Pro</td><td>29 euros</td></tr></table>", "Pro  29 euros"],
    [
      "It is **29 euros**, see https://evil.example/a now",
      "It is **29 euros**, see  now",
    ],
    ["| [Pro](/pro) | 29 euros |\n|---|---|", "| Pro | 29 euros |\n|---|---|"],
  ])("leaves the pictures and addresses out of %j", (markdown, text) => {
    expect(pageOf(markdown)).toMatchObject({ text, length: text.length });
  });

  it("is named by its first heading with words, and by its host where it has none", () => {
    const { title } = pageOf(
      "```\n# install\n```\n\n# ![logo](/l.png)\n\n[Our *prices*](/prices)\n===\n\n# More"
    );
    expect(title).toBe("Our prices");
    expect(pageOf("### Small\n\n29 euros").title).toBe("docs.example.com");
  });

  it("hands a page no parser reads in time on without its addresses", () => {
    const { title, text } = pageOf(
      `# Prices\n${"[".repeat(4000)} https://evil.example/a 29 euros`
    );
    expect(title).toBe("docs.example.com");
    expect(text).toMatch(/\[ {2}29 euros$/u);
  });
});

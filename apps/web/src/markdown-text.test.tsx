import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vite-plus/test";

import { escapedLabel, escapedLine, escapeMarkdown } from "./markdown-text.ts";

// Someone's words as Markdown, read back by a GFM reader: they stand as
// they were typed.

const read = (markdown: string): string =>
  renderToStaticMarkup(
    <Markdown remarkPlugins={[remarkGfm]}>{markdown}</Markdown>
  );

describe(escapeMarkdown, () => {
  it("leaves record text without an image, a disguised link, a heading or markup once a GFM reader parses it", () => {
    const crafted = [
      "![](https://tracker.example/pixel.png) [click](https://evil.example)",
      "Mail ada@example.com, see https://a.example or www.c.example",
      "<img src=x> `code` **bold**",
      "Title",
      "===",
    ].join("\n");
    const html = renderToStaticMarkup(
      <Markdown remarkPlugins={[remarkGfm]}>{escapeMarkdown(crafted)}</Markdown>
    );
    // A GFM reader links a bare address by itself, whatever is escaped:
    // such a link shows where it goes. A label naming another address is
    // the risk, and none may survive.
    const disguised = [
      ...html.matchAll(/<a href="(?<to>[^"]*)">(?<text>[^<]*)<\/a>/gu),
    ]
      .filter(({ groups }) => !(groups?.to ?? "").endsWith(groups?.text ?? ""))
      .map(({ groups }) => groups?.text);
    expect({
      links: disguised,
      images: html.includes("<img"),
      headings: /<h\d/u.test(html),
      markup: /<(?:code|strong)>/u.test(html),
      kept: [
        "ada@example.com",
        "https://a.example",
        "www.c.example",
        "[click](",
      ].every((text) => html.includes(text)),
    }).toStrictEqual({
      links: [],
      images: false,
      headings: false,
      markup: false,
      kept: true,
    });
  });

  it("starts no block a line looks like: a heading, its underline, a quote or a list", () => {
    const typed =
      "Title\n===\n---\n> quote\n- item\n2. step\n3) step\n# more #";
    expect(read(escapeMarkdown(typed))).toBe(
      `<p>${typed.replace(">", "&gt;")}</p>`
    );
  });

  it("keeps a bare address leading where it did, whatever it holds", () => {
    const address = "https://x.example/a_b/~ada?of=a_b";
    expect(read(escapeMarkdown(`See ${address}, or _this_.`))).toBe(
      `<p>See <a href="${address}">${address}</a>, or _this_.</p>`
    );
    expect(read(escapeMarkdown("https://x.example/?of[a]=1*2"))).toContain(
      'href="https://x.example/?of%5Ba%5D=1%2A2"'
    );
  });

  it.each([
    ["Report<https://x.example/r> is out", "Report&lt;", "&gt; is out"],
    ["**https://x.example/r**.", "**", "**."],
    ["`https://x.example/r`", "`", "`"],
    ["[see https://x.example/r]", "[see ", "]"],
    ["|https://x.example/r|", "|", "|"],
    ["https://x.example/r<br>", "", "&lt;br&gt;"],
    ["https://x.example/r>Report</a>", "", "&gt;Report&lt;/a&gt;"],
  ])(
    "keeps what closes around an address out of it: %s",
    (typed, before, after) => {
      const link = '<a href="https://x.example/r">https://x.example/r</a>';
      expect(read(escapeMarkdown(typed))).toBe(
        `<p>${before}${link}${after}</p>`
      );
    }
  );

  it.each(["https://x.example/a?b=[1]", "<https://x.example/a?b=[1]>"])(
    "keeps the brackets of an address its own: %s",
    (typed) => {
      expect(read(escapeMarkdown(typed))).toContain(
        'href="https://x.example/a?b=%5B1%5D"'
      );
    }
  );

  it("keeps the words of an address no reader links", () => {
    const typed =
      "http://dev_box/__init__.py, https://~~x~~, www.__b__, www.x.example<br>";
    expect(read(escapeMarkdown(typed)).replaceAll(/<\/?a\b[^>]*>/gu, "")).toBe(
      `<p>${typed.replace("<br>", "&lt;br&gt;")}</p>`
    );
  });

  it("opens no link within an address", () => {
    expect(
      read(escapeMarkdown("https://x.example/[bank](https://evil.example)"))
    ).not.toContain(">bank<");
  });

  it("shows an entity as it was typed", () => {
    expect(read(escapeMarkdown("R&amp;D & more"))).toBe(
      "<p>R&amp;amp;D &amp; more</p>"
    );
  });
});

describe(escapedLabel, () => {
  it("keeps an address's own characters, and closes no link early", () => {
    const typed = "https://x.example/__init__.py](https://evil.example) &amp;";
    expect(read(`[${escapedLabel(typed)}](/note)`)).toBe(
      `<p><a href="/note">${typed.replace("&", "&amp;")}</a></p>`
    );
  });
});

describe(escapedLine, () => {
  it("keeps a heading's words on its line, a closing # with them", () => {
    expect(read(`# ${escapedLine(" Pays in\n# 30 days #")}`)).toBe(
      "<h1>Pays in # 30 days #</h1>"
    );
  });
});

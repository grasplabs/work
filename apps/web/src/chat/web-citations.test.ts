import { describe, expect, it } from "vite-plus/test";

import { citedAnswer, webPagesOf, withAddresses } from "./web-citations.ts";
import type { FoundPages, WebPage } from "./web-citations.ts";

// How an answer's links to the pages its search found are drawn: `[](<…>)`
// is a number alone.

const nato: WebPage = {
  title: "Zelenskyy visits NATO headquarters",
  url: "https://www.nato.int/news/1",
  host: "www.nato.int",
};
const rutte: WebPage = {
  title: "Mark Rutte",
  url: "https://en.wikipedia.org/wiki/Mark_Rutte_(NATO)?a=1&amp;b=2",
  host: "en.wikipedia.org",
};
const found: FoundPages = {
  pages: new Map([nato, rutte].map((page) => [page.url, page])),
  ids: new Map([
    ["w1", nato.url],
    ["w12", rutte.url],
  ]),
};
const natoLink = `[NATO](${nato.url})`;
const natoNumber = `[](<${nato.url}>)`;
const rutteLink = String.raw`(<https://en.wikipedia.org/wiki/Mark_Rutte_(NATO)?a=1\&amp;b=2>)`;

const drawn = (body: string, writing = false) =>
  citedAnswer(body, found, writing).text;

describe(citedAnswer, () => {
  it("draws a link that only names its page as its number", () => {
    expect(
      [
        `They met (${natoLink}).`,
        `They met!(${natoLink})`,
        `They met. ${natoLink}`,
        `They met. ${natoLink}, [2]${rutteLink}\nNext.`,
        `They met [nato.int](${nato.url}).`,
        `They met ${nato.url} today.`,
        `| They met. ${natoLink} |`,
        `They met ([1][n]).\n\n[n]: ${nato.url}`,
        `They met [[1](${nato.url})].`,
      ].map((body) => drawn(body))
    ).toStrictEqual([
      `They met ${natoNumber}.`,
      `They met! ${natoNumber}`,
      `They met. ${natoNumber}`,
      `They met. ${natoNumber} []${rutteLink}\nNext.`,
      `They met ${natoNumber}.`,
      `They met ${natoNumber} today.`,
      `| They met. ${natoNumber} |`,
      `They met ${natoNumber}.\n\n[n]: ${nato.url}`,
      `They met ${natoNumber}.`,
    ]);
  });

  it.each([
    "1",
    "[1]",
    "12",
    "[12]",
    "source",
    "Bron",
    "nato.int",
    "www.nato.int",
  ])("draws the bare mark %s as the number alone", (mark) => {
    const body = `Claim [${mark}](${nato.url}).`;
    expect(drawn(body)).toBe(`Claim ${natoNumber}.`);
  });

  it("excludes reference definitions from plain loading words so raw URLs never flash", () => {
    const body = `They met ([1][n]).\n\n[n]: ${nato.url}`;
    expect(citedAnswer(body, found, false).words).toBe("They met .");
  });

  it.each([
    "NATO media advisory",
    "nato.int",
    "Source: NATO",
    "NATO-persbericht",
    "press release",
    "Zelenskyy visits NATO headquarters",
  ])("draws the source in brackets (%s) as the number alone", (label) => {
    expect(drawn(`They met ([${label}](${nato.url})).`)).toBe(
      `They met ${natoNumber}.`
    );
  });

  it.each([
    "The increase was ([20%](URL)).",
    "The increase was [20%](URL).",
    "The pledge was ([€70bn](URL)).",
    "The pledge was €[7](URL).",
    "It rose [2](URL)% in a day.",
    "There were [12](URL) people, **[2](URL)** of them ill.",
    "| Ill | [2](URL) |",
    "Ill: [2](URL).",
    "They met ([17 December 2026](URL)).",
    "They met. [2026](URL)",
    "It is settled ([NATO will send troops](URL)).",
    "It is settled ([NATO headquarters](URL)).",
    "It took [three hours](URL).",
    "The [source](URL) says so.",
  ])("leaves out no claim, amount or date: %s", (sentence) => {
    const body = sentence.replaceAll("URL", nato.url);
    expect(citedAnswer(body, found, false).text).toBe(body);
  });

  it("keeps words that are the answer's own", () => {
    const own = [
      `${natoLink} said so.`,
      `The secretary general is [Mark Rutte]${rutteLink}.`,
      `They met. [The talks took three hours](${nato.url})`,
      `It took a while ([about three hours](${nato.url})).`,
      `Code: \`${natoLink}\``,
      "[Elsewhere](https://example.com/nato)",
    ];
    expect(own.map((body) => drawn(body))).toStrictEqual(own);
  });

  it("numbers each page once, in the order the answer first links to it", () => {
    const { citations } = citedAnswer(
      `[Rutte]${rutteLink} ${natoLink} [Mark]${rutteLink}`,
      found,
      false
    );
    expect(
      [...citations.values()].map(({ number, page }) => [number, page.url])
    ).toStrictEqual([
      [1, rutte.url],
      [2, nato.url],
    ]);
  });

  it.each([
    `It rose [1](${nato.url.slice(0, 8)}`,
    `It rose [1](${nato.url}`,
    `It rose ([1](${nato.url})`,
    `It rose [[1](${nato.url}`,
    `It rose [1](ht`,
    `It rose [1]`,
    `It rose [NATO [live]](<${nato.url}`,
    `It rose [1](${nato.url} "NATO`,
    `It rose [Rutte](https://en.wikipedia.org/wiki/Mark_Rutte_(NA`,
    `It rose ${natoLink}, [2](https://en.wiki`,
    `It rose https://nato.`,
    `It rose (https://www.nato.int/news`,
    `It rose <https://www.nato.int/news/1`,
    `It rose https:`,
    `It rose http`,
    "It rose [1](w",
    "It rose [1](w1",
    "It rose [1](w1)",
    "It rose ([1](<w1",
    "It rose [1](w1), [2](w",
  ])("holds an unfinished citation back whole: %s", (body) => {
    expect(drawn(body, true)).toBe("It rose ");
  });

  it("holds back the line that defines an address until it is whole", () => {
    expect(drawn(`They met.\n\n[n]: https://nato.`, true)).toBe(
      "They met.\n\n"
    );
  });

  it("reads a short ID as the address of the page it names", () => {
    expect(
      [
        "They met [1](w1).",
        `They met [1](w1), [2]${rutteLink}.`,
        "They met ([NATO](<w1>)) and [it went *well*](w1 'NATO').",
        "They met ([1][n]).\n\n[n]: w1",
        "| They met [Rutte](w12) |",
      ].map((body) => drawn(body))
    ).toStrictEqual([
      `They met ${natoNumber}.`,
      `They met ${natoNumber} []${rutteLink}.`,
      `They met ${natoNumber} and [it went *well*](${nato.url} 'NATO').`,
      `They met ${natoNumber}.\n\n[n]: ${nato.url}`,
      `| They met [Rutte]${rutteLink} |`,
    ]);
  });

  it.each([
    ["It rose to 20 [1](w99).", String.raw`It rose to 20 \[1\].`],
    ["It cost €[70](w99).", "It cost €70."],
    ["It [went *well*](w99).", "It went *well*."],
    ["They met ([NATO][n]).\n\n[n]: w99", "They met (NATO).\n\n"],
  ])("leaves a link by an ID no page has as its words: %s", (body, words) => {
    const none = { pages: new Map(), ids: new Map() };
    expect([
      drawn(body),
      citedAnswer(body, none, false).text,
      withAddresses(body, found.ids),
    ]).toStrictEqual([words, words, words]);
  });

  it("copies a link by a short ID with its page's address, and nothing else changed", () => {
    expect(
      withAddresses(
        `[1](w1) [label](w1 "NATO") [a][1] [2](${rutte.url}) [docs](https://x.org/w1) w1 (w1) \`[1](w1)\`\n\n[1]: w1\n[2]: <w12>`,
        found.ids
      )
    ).toBe(
      `[1](${nato.url}) [label](${nato.url} "NATO") [a][1] [2](${rutte.url}) [docs](https://x.org/w1) w1 (w1) \`[1](w1)\`\n\n[1]: ${nato.url}\n[2]: ${rutteLink.slice(1, -1)}`
    );
  });

  it("never shows a short ID while Markdown can't be drawn yet", () => {
    expect(
      citedAnswer(
        "They met [1](w1), [well](w1) ([1][n]).\n\n[n]: w1",
        found,
        false
      ).words
    ).toBe("They met , well .");
  });

  it("shows a link no search found once it is whole", () => {
    const body =
      "See [the docs](https://docs.example.com/) and https://x.org/ for";
    expect(drawn(body, true)).toBe(body);
  });

  it("never takes back what it showed of an answer still being written", () => {
    const body = `They met [1](w1), [2](w12). It rose to 20 [3](w99), [so](w1) they said. They met (${natoLink}). ${natoLink} said [it went well](${nato.url}). [NATO](${nato.url}), [1](${nato.url})\n\nThe rise was ([20%](${nato.url})), or **[2](${nato.url})** points [2]${rutteLink}; see ${nato.url} (https://www.nato.int/news/1) or [[1](${nato.url})].\n\n- [ ] More [notes] follow (soon).`;
    const steps = Array.from({ length: body.length + 1 }, (_, length) =>
      drawn(body.slice(0, length), true)
    );
    const whole = drawn(body);
    expect(
      [...steps, whole].filter((step) => !whole.startsWith(step.trimEnd()))
    ).toStrictEqual([]);
  });
});

type Result = Parameters<typeof webPagesOf>[1][number];

const search = (id: number, callId: string) => ({
  id,
  code: [],
  tools: [{ callId, tool: "webSearch", codeBefore: 0, input: {} }],
});
const result = (
  id: number,
  callId: string,
  failed = false,
  webSources: WebPage[] = [{ ...nato, id: "w1" }]
): Result => ({
  id,
  role: "result",
  callId,
  text: "{}",
  failed,
  at: "2026-12-17T09:00:00.000Z",
  webSources,
});

describe(webPagesOf, () => {
  it("names each page by every short ID its searches gave it, and none by an ID two pages share", () => {
    const { pages, ids } = webPagesOf(
      [search(1, "a"), search(3, "b")],
      [
        result(2, "a", false, [
          { ...nato, id: "w1" },
          { ...rutte, id: "w2" },
          { ...nato, url: "http://nato.int/", id: "w3" },
          { ...nato, id: "w04" },
        ]),
        result(4, "b", false, [
          { ...nato, id: "w1" },
          { ...nato, id: "w2" },
          { ...rutte, id: "w3" },
          { ...rutte, id: "w5" },
        ]),
      ]
    );

    expect([...pages.keys()]).toStrictEqual([nato.url, rutte.url]);
    expect([...ids]).toStrictEqual([
      ["w1", nato.url],
      ["w5", rutte.url],
    ]);
  });

  it("takes the pages of a search that succeeded", () => {
    expect([
      ...webPagesOf([search(1, "a")], [result(2, "a")]).pages.keys(),
    ]).toStrictEqual([nato.url]);
  });

  it.each([
    ["a failed search", [search(1, "a")], [result(2, "a", true)]],
    ["a result before its call", [search(2, "a")], [result(1, "a")]],
    [
      "a result after a later reply",
      [search(1, "a"), search(2, "b")],
      [result(3, "a")],
    ],
    [
      "two results of one call",
      [search(1, "a")],
      [result(2, "a", true), result(3, "a")],
    ],
    ["two calls by one ID", [search(1, "a"), search(3, "a")], [result(4, "a")]],
  ])("takes none of %s", (_, replies, results) => {
    expect(webPagesOf(replies, results)).toStrictEqual({
      pages: new Map(),
      ids: new Map(),
    });
  });
});

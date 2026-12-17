import { describe, expect, it } from "vite-plus/test";

import { citedAnswer } from "./web-citations.ts";
import type { WebPage } from "./web-citations.ts";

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
const pages = new Map([nato, rutte].map((page) => [page.url, page]));
const natoLink = `[NATO](${nato.url})`;
const natoNumber = `[](<${nato.url}>)`;
const rutteLink = String.raw`(<https://en.wikipedia.org/wiki/Mark_Rutte_(NATO)?a=1\&amp;b=2>)`;

const drawn = (body: string, writing = false) =>
  citedAnswer(body, pages, writing).text;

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
    ]);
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
      pages,
      false
    );
    expect(
      [...citations.values()].map(({ number, page }) => [number, page.url])
    ).toStrictEqual([
      [1, rutte.url],
      [2, nato.url],
    ]);
  });

  it("never takes back what it showed of an answer still being written", () => {
    const body = `They met (${natoLink}). ${natoLink} said [it went well](${nato.url}). [NATO](${nato.url}), [1](${nato.url})\n\n- [ ] More [notes] follow (soon).`;
    const steps = Array.from({ length: body.length + 1 }, (_, length) =>
      drawn(body.slice(0, length), true)
    );
    const whole = drawn(body);
    expect(
      [...steps, whole].filter((step) => !whole.startsWith(step.trimEnd()))
    ).toStrictEqual([]);
  });
});

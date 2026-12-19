// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type { WebPage } from "./web-citations.ts";
import { Citations, CitedLink, WebSources } from "./web-sources.tsx";

// The card under a cited page's number: what the page says, as text, and
// the one way to it: the number itself with a mouse, a link in the card
// where nothing hovers. And the pages behind Sources.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
/** Whether the screen's pointer hovers. */
let hovers = false;

const url = "https://en.lb.ua/news/1";
const talks: WebPage = { title: "Talks", url, host: "en.lb.ua" };
const second: WebPage = {
  title: "Second day",
  url: "https://en.lb.ua/news/2",
  host: "en.lb.ua",
};

const draw = async (children: ReactNode) => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<I18nProvider i18n={i18n}>{children}</I18nProvider>);
    await Promise.resolve();
  });
};

/** A paragraph citing `pages`, each by its number. */
const cite = async (...pages: WebPage[]) => {
  await draw(
    <Citations
      value={
        new Map(pages.map((page, at) => [page.url, { number: at + 1, page }]))
      }
    >
      <p>
        They met.
        {pages.map((page) => (
          <CitedLink href={page.url} key={page.url} words={null}>
            elsewhere
          </CitedLink>
        ))}
      </p>
    </Citations>
  );
};

/** The number of a cited page, with a mouse a link, else a button. */
const pill = (number: number) =>
  document.querySelector<HTMLElement>(`[aria-label^="Source ${number}:"]`);
/** What a screen reader hears of `element`: its words, but no site's mark. */
const heard = (element: Element) => {
  let words = element.textContent;
  for (const mark of element.querySelectorAll('[aria-hidden="true"]')) {
    words = words.replace(mark.textContent, "");
  }
  return words;
};
const card = () => document.querySelector('[data-slot="citation-card"]');
const popover = () => document.querySelector('[data-slot="popover-content"]');

/** Does `action`, then lets what it opened or closed come and go. */
const settle = async (action: () => void) => {
  await act(async () => {
    action();
    await vi.advanceTimersByTimeAsync(1000);
  });
};
const tap = async (element: HTMLElement | null) => {
  await settle(() => {
    element?.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })
    );
    element?.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" })
    );
    element?.click();
  });
};
const tabTo = async (element: HTMLElement | null) => {
  await settle(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    element?.focus();
  });
};
const escape = async () => {
  await settle(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
  });
};

describe("the web pages an answer stands on", () => {
  beforeEach(() => {
    hovers = false;
    vi.useFakeTimers({ now: new Date(2026, 11, 17, 12) });
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: hovers && query.includes("(hover: hover)"),
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      })
    );
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("a cited page's number with a mouse", () => {
    beforeEach(() => {
      hovers = true;
    });

    it("is the link, and focus shows a card with nothing in it to focus", async () => {
      await cite({ ...talks, excerpt: "We discussed it." });
      const link = pill(1);
      await tabTo(link);

      expect({
        tag: link?.tagName,
        href: link?.getAttribute("href"),
        target: link?.getAttribute("target"),
        rel: link?.getAttribute("rel"),
        words: card()?.textContent,
        focusable: document.querySelectorAll(
          '[data-slot="hover-card-content"] :is(a, button, input, [tabindex])'
        ).length,
        focused: document.activeElement === link,
      }).toStrictEqual({
        tag: "A",
        href: url,
        target: "_blank",
        rel: "noopener noreferrer",
        words: "TalksEen.lb.uaWe discussed it.",
        focusable: 0,
        focused: true,
      });
    });

    it("closes its card on Escape, and shows the next one as focus moves on", async () => {
      await cite(talks, second);
      await tabTo(pill(1));
      const first = card()?.textContent;
      await escape();
      const afterEscape = card();
      await tabTo(pill(2));
      const next = card()?.textContent;
      await settle(() => {
        pill(2)?.blur();
      });

      expect([first, afterEscape, next, card()]).toStrictEqual([
        "TalksEen.lb.ua",
        null,
        "Second dayEen.lb.ua",
        null,
      ]);
    });
  });

  describe("a cited page's number where nothing hovers", () => {
    it("opens the card at a tap, with the link to the page in it", async () => {
      await cite({ ...talks, excerpt: "We discussed it." });
      const button = pill(1);
      await tap(button);
      const link = popover()?.querySelector("a");

      expect({
        tag: button?.tagName,
        expanded: button?.getAttribute("aria-expanded"),
        quote: card()?.querySelector("blockquote")?.textContent,
        href: link?.getAttribute("href"),
        target: link?.getAttribute("target"),
        rel: link?.getAttribute("rel"),
        inside: popover()?.contains(document.activeElement),
      }).toStrictEqual({
        tag: "BUTTON",
        expanded: "true",
        quote: "We discussed it.",
        href: url,
        target: "_blank",
        rel: "noopener noreferrer",
        inside: true,
      });
    });

    it("closes on Escape, with focus back on the number, and on a tap outside", async () => {
      await cite(talks);
      await tap(pill(1));
      await escape();
      const escaped = [popover(), document.activeElement === pill(1)];
      await tap(pill(1));
      const again = popover() !== null;
      await tap(document.body);

      expect({ escaped, again, after: popover() }).toStrictEqual({
        escaped: [null, true],
        again: true,
        after: null,
      });
    });

    it("goes from one number to the next, and opens and closes one, tap after tap", async () => {
      await cite(talks, second);
      const shown: (string | null | undefined)[] = [];
      for (const number of [1, 2, 2, 2, 1]) {
        // oxlint-disable-next-line no-await-in-loop -- one tap after another
        await tap(pill(number));
        shown.push(popover()?.querySelector("h2")?.textContent);
      }

      expect(shown.map((title) => title?.split(" (")[0])).toStrictEqual([
        "Talks",
        "Second day",
        undefined,
        "Second day",
        "Talks",
      ]);
    });

    it("shows what a page says as text, never as HTML, and loads nothing of it", async () => {
      const markup = '<img src="https://evil.example/x" onerror="alert(1)">';
      await cite({ ...talks, title: markup, excerpt: markup });
      await tap(pill(1));

      expect({
        quote: card()?.querySelector("blockquote")?.textContent,
        loads: document.querySelectorAll("img, script, iframe").length,
      }).toStrictEqual({ quote: markup, loads: 0 });
    });

    it("strips Markdown headings, formatting and link syntax from the excerpt", async () => {
      await cite({
        ...talks,
        excerpt: [
          "The lineup includes **Carlsberg India** and [Svatantra Microfin](https://example.org/svatantra), and Ujin Pharma.",
          "",
          "## Mainboard issues",
          "- Next week's _openings_ include ~~old~~ `new` listings.",
          "",
          "## ",
        ].join("\n"),
      });
      await tap(pill(1));

      expect(card()?.querySelector("blockquote")?.textContent).toBe(
        "The lineup includes Carlsberg India and Svatantra Microfin, and Ujin Pharma. Mainboard issues Next week's openings include old new listings."
      );
    });

    it.each([
      ["2026-12-17", "Today"],
      [new Date(2026, 11, 17, 1).toISOString(), "Today"],
      ["2026-12-16", "Yesterday"],
      ["2026-12-03", "Dec 3"],
      ["2025-12-03", "Dec 3, 2025"],
      ["2024-02-29", "Feb 29, 2024"],
      ["2026-02-30", undefined],
      ["2026-02-30T10:00:00Z", undefined],
      ["2026-02-29", undefined],
      ["2026-13-01", undefined],
      ["last week", undefined],
      [undefined, undefined],
    ])("says a page published %s as %s", async (publishedAt, day) => {
      await cite({ ...talks, publishedAt });
      await tap(pill(1));

      expect([
        card() !== null,
        card()?.querySelector("time")?.textContent,
      ]).toStrictEqual([true, day]);
    });
  });

  describe(WebSources, () => {
    it("tells one site's pages apart in words, and names every page once", async () => {
      const pages = [
        talks,
        second,
        { title: "", url: "https://en.lb.ua/news/3", host: "en.lb.ua" },
        {
          title: "Summit",
          url: "https://www.nato.int/1",
          host: "www.nato.int",
        },
        { title: "", url: "https://example.org/", host: "example.org" },
      ];
      await draw(
        <WebSources
          citations={new Map([[url, { number: 1, page: talks }]])}
          pages={new Map(pages.map((page) => [page.url, page]))}
        />
      );
      await tap(document.querySelector("button"));
      const chips = [...document.querySelectorAll('[data-slot="source-link"]')];
      await tabTo(document.querySelector('[data-slot="source-link"]'));

      expect({
        names: chips.map(heard),
        tooltips: document.querySelectorAll('[role="tooltip"]').length,
      }).toStrictEqual({
        names: [
          "1, en.lb.ua, Talks",
          "en.lb.ua, Second day",
          "en.lb.ua, /news/3",
          "nato.int, Summit",
          "example.org",
        ],
        tooltips: 0,
      });
    });

    it("draws a site's icon through Grasp alone, and its letter where there is none", async () => {
      const icon = "payload.mac";
      await cite({ ...talks, icon });
      await tap(pill(1));
      const picture = card()?.querySelector("img");
      const src = picture?.getAttribute("src");
      const words = card()?.textContent;
      await settle(() => {
        picture?.dispatchEvent(new Event("error"));
      });

      expect({
        src,
        alt: picture?.getAttribute("alt"),
        words,
        pictures: card()?.querySelectorAll("img").length,
        withoutOne: card()?.textContent,
      }).toStrictEqual({
        src: "/api/web/icon?of=payload.mac",
        alt: "",
        words: "Talks (opens in a new tab)en.lb.ua",
        pictures: 0,
        withoutOne: "Talks (opens in a new tab)Een.lb.ua",
      });
    });
  });
});

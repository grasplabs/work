// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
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
import { Citations, CitedLink } from "./web-sources.tsx";

// The card under a cited page's number: what the page says, as text, and
// the one way to it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const url = "https://en.lb.ua/news/1";

/** A cited page's number, pressed on a screen where nothing hovers. */
const pressed = async (page: Partial<WebPage>) => {
  const cited = { title: "Talks", url, host: "en.lb.ua", ...page };
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Citations value={new Map([[url, { number: 1, page: cited }]])}>
          <p>
            They met.
            <CitedLink href={url} words={null}>
              elsewhere
            </CitedLink>
          </p>
        </Citations>
      </I18nProvider>
    );
    await Promise.resolve();
  });
  const press = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => {
    host.querySelector("a")?.dispatchEvent(press);
    await Promise.resolve();
  });
  const card = document.querySelector('[data-slot="citation-card"]');
  return { stayed: press.defaultPrevented, card };
};

describe(CitedLink, () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 17, 12), toFake: ["Date"] });
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: query === "(hover: none)",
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

  it("shows the page's card at the first press where nothing hovers, with the link in it", async () => {
    const { stayed, card } = await pressed({ excerpt: "We discussed it." });

    expect({
      stayed,
      words: card?.textContent,
      quote: card?.querySelector("blockquote")?.textContent,
      href: card?.getAttribute("href"),
      target: card?.getAttribute("target"),
      rel: card?.getAttribute("rel"),
    }).toStrictEqual({
      stayed: true,
      words: "TalksEen.lb.uaWe discussed it.",
      quote: "We discussed it.",
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
    });
  });

  it("shows what a page says as text, never as HTML, and loads nothing of it", async () => {
    const markup = '<img src="https://evil.example/x" onerror="alert(1)">';
    const { card } = await pressed({ title: markup, excerpt: markup });

    expect({
      quote: card?.querySelector("blockquote")?.textContent,
      loads: document.querySelectorAll("img, script, iframe").length,
    }).toStrictEqual({ quote: markup, loads: 0 });
  });

  it.each([
    ["2026-12-17", "Today"],
    [new Date(2026, 11, 17, 1).toISOString(), "Today"],
    ["2026-12-16", "Yesterday"],
    ["2026-12-03", "Dec 3"],
    ["2025-12-03", "Dec 3, 2025"],
    ["last week", undefined],
    [undefined, undefined],
  ])("says a page published %s as %s", async (publishedAt, day) => {
    const { card } = await pressed({ publishedAt });

    expect(card?.querySelector("time")?.textContent).toBe(day);
  });
});

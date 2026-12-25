// @vitest-environment happy-dom
import { setTimeout } from "node:timers/promises";

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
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

import { Head } from "./work.tsx";

// A draft taller than the page opens at its head, with whom it goes to: a
// talk otherwise goes to its end, and on a phone that left the head behind
// the bar.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** How tall the view is, the room its bar takes, and how far down the draft's head stands. */
const view = 600;
const bar = 64;
const head = 700;
/** How tall all of the talk is now, and who hears of it when that changes. */
let tall = 0;
const resized = new Set<() => void>();
let root: Root | undefined;

const log = () => document.querySelector<HTMLElement>('[role="log"]');
const frames = async () => {
  await act(async () => {
    await setTimeout(400);
  });
};
const grows = async (to: number) => {
  tall = to;
  for (const hear of resized) {
    hear();
  }
  await frames();
};

const show = async (after?: string) => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <MessageScrollerProvider autoScroll>
          <MessageScroller>
            <MessageScrollerViewport>
              <MessageScrollerContent flows>
                <MessageScrollerItem messageId="question" scrollAnchor>
                  Answer this one
                </MessageScrollerItem>
                <MessageScrollerItem messageId="answer">
                  <Head
                    contact="bram@visser.example"
                    end={null}
                    soul={{ shape: "cloud", hue: "leaf" }}
                    subject="Two chairs missing"
                  />
                </MessageScrollerItem>
                {after === undefined ? null : (
                  <MessageScrollerItem messageId="after" scrollAnchor>
                    {after}
                  </MessageScrollerItem>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>
      </I18nProvider>
    );
    await Promise.resolve();
  });
  await frames();
};

// One script takes the old part out and puts the new one in: the log is whole again before the
// browser tells that it moved it up.
const redraws = async (by?: Event, to = 515) => {
  const later = performance.now() + 5000;
  vi.spyOn(performance, "now").mockReturnValue(later);
  const talk = log();
  if (by !== undefined) {
    talk?.dispatchEvent(by);
  }
  talk?.querySelector("[data-read-from]")?.append("Sent");
  if (talk !== null) {
    talk.scrollTop = to;
  }
  await Promise.resolve();
  talk?.dispatchEvent(new Event("scroll"));
  await frames();
  return talk?.scrollTop;
};

describe("a draft in a talk", () => {
  beforeEach(() => {
    const style = document.createElement("style");
    style.textContent = `[role="log"] { scroll-padding-top: ${bar}px; }`;
    document.body.append(style);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      () => tall
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      view
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function bounds(this: HTMLElement) {
        const down = this.dataset.readFrom === undefined ? 0 : head;
        return new DOMRect(
          0,
          down - (down && (log()?.scrollTop ?? 0)),
          390,
          60
        );
      }
    );
    vi.stubGlobal(
      "ResizeObserver",
      class extends ResizeObserver {
        constructor(heard: ResizeObserverCallback) {
          super(heard);
          this.observe = (target) => {
            if (target.getAttribute("role") === "log") {
              resized.add(() => {
                heard([], this);
              });
            }
          };
        }
      }
    );
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      await Promise.resolve();
    });
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resized.clear();
  });

  it("stands at its head once it is written and doesn't fit", async () => {
    tall = 900;
    await show();
    const writing = log()?.scrollTop;
    await grows(1700);
    const written = log()?.scrollTop;
    await grows(1900);

    expect({ writing, written, later: log()?.scrollTop }).toStrictEqual({
      writing: 300,
      written: head - bar,
      later: head - bar,
    });
  });

  it.each([
    ["is taller than the page", 1700],
    ["fits only under the bar", head + view - 20],
  ])("opens at its head where it %s", async (_, height) => {
    tall = height;
    await show();

    expect(log()?.scrollTop).toBe(head - bar);
  });

  it("goes to the end of one that fits, and of a talk that went on after it", async () => {
    tall = 1200;
    await show();
    const fits = log()?.scrollTop;
    await act(async () => {
      root?.unmount();
      await Promise.resolve();
    });
    tall = 1700;
    await show("And one more");

    expect({ fits, wentOn: log()?.scrollTop }).toStrictEqual({
      fits: 600,
      wentOn: 1100,
    });
  });

  it("goes to its end for a person who asks for that, and stays there", async () => {
    tall = 1700;
    await show();
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[data-slot="message-scroller-button"] button'
        )
        ?.click();
      await Promise.resolve();
    });
    await frames();
    const asked = log()?.scrollTop;
    await grows(1900);

    expect({ asked, later: log()?.scrollTop }).toStrictEqual({
      asked: 1100,
      later: 1300,
    });
  });

  it("stays at its end where what it says is changed for other words, long after", async () => {
    tall = 1200;
    await show();
    await grows(1200);
    const later = performance.now() + 5000;
    vi.spyOn(performance, "now").mockReturnValue(later);
    // The old part went before the new one came: the browser moved it up, and tells that first.
    tall = 1100;
    const talk = log();
    if (talk !== null) {
      talk.scrollTop = 100;
    }
    talk?.dispatchEvent(new Event("scroll"));
    await grows(1100);
    const sent = talk?.scrollTop;
    await grows(1200);

    expect({ sent, undone: talk?.scrollTop }).toStrictEqual({
      sent: 500,
      undone: 600,
    });
  });

  it("stays at its head where what it says is changed for other words", async () => {
    tall = 1700;
    await show();

    await expect(redraws()).resolves.toBe(head - bar);
  });

  it("leaves a person who scrolls up from its head as it changes", async () => {
    tall = 1700;
    await show();

    await expect(
      redraws(new WheelEvent("wheel", { deltaY: -80 }))
    ).resolves.toBe(515);
  });

  it("leaves a person who presses PageDown from its head as it changes", async () => {
    tall = 1700;
    await show();

    await expect(
      redraws(new KeyboardEvent("keydown", { key: "PageDown" }), 820)
    ).resolves.toBe(820);
  });

  it("does not pull back a reader who wheels up from the end where the head sits", async () => {
    // At this height, endOf === tall - view === head - bar, so following lands at the head.
    tall = head - bar + view;
    await show();

    await expect(
      redraws(new WheelEvent("wheel", { deltaY: -80 }))
    ).resolves.toBe(515);
  });

  it("leaves a person where a search in the page took them from its head", async () => {
    tall = 1700;
    await show();
    const later = performance.now() + 5000;
    vi.spyOn(performance, "now").mockReturnValue(later);
    const talk = log();
    if (talk !== null) {
      talk.scrollTop = 100;
    }
    talk?.dispatchEvent(new Event("scroll"));
    await frames();

    expect(talk?.scrollTop).toBe(100);
  });

  it("leaves a person where a search in the page took them", async () => {
    tall = 1200;
    await show();
    await grows(1200);
    const later = performance.now() + 5000;
    vi.spyOn(performance, "now").mockReturnValue(later);
    const talk = log();
    if (talk !== null) {
      talk.scrollTop = 100;
    }
    talk?.dispatchEvent(new Event("scroll"));
    await grows(1300);

    expect(talk?.scrollTop).toBe(100);
  });

  it("opens at a draft's head even when scroll-padding-top is unset", async () => {
    document.querySelector("style")?.remove();
    tall = 1700;
    await show();

    expect(log()?.scrollTop).toBe(head);
  });

  it("follows again once the person scrolls straight to the end after stopping at the head, and lets go on wheel up while growing", async () => {
    tall = 900;
    await show();
    await grows(1700);
    const talk = log();
    expect(talk?.scrollTop).toBe(head - bar);
    // Scrolling straight to the bottom resumes following immediately.
    if (talk !== null) {
      talk.scrollTop = 1100;
    }
    talk?.dispatchEvent(new Event("scroll"));
    await frames();
    await grows(1900);
    const followed = talk?.scrollTop;
    // Scrolling up via wheel while growing lets go at once.
    talk?.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
    await grows(2100);

    expect({ followed, afterWheelUp: talk?.scrollTop }).toStrictEqual({
      followed: 1300,
      afterWheelUp: 1300,
    });
  });
});

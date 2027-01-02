// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { SoulReaction } from "./reactions.tsx";
import { TalkBubble, TalkContext } from "./talk-bubble.tsx";

// What is said of a Soul's reaction to those who hear the page. In a file of its
// own: the page says one thing at a time, and would say here first what every
// test before it left.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A page that shows what it is given, and what those who hear it are told. */
const hearing = () => {
  const heard: string[] = [];
  const listener = new MutationObserver((changes) => {
    for (const { target } of changes) {
      if (
        target instanceof HTMLElement &&
        target.dataset.uiSdkAnnouncer !== undefined &&
        target.textContent !== ""
      ) {
        heard.push(target.textContent);
      }
    }
  });
  listener.observe(document.body, { childList: true, subtree: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    listener.disconnect();
    act(() => {
      root.unmount();
    });
  });
  const show = (shown: ReactNode) => {
    act(() => {
      root.render(<I18nProvider i18n={i18n}>{shown}</I18nProvider>);
    });
  };
  return { heard, show };
};

/** Two messages: one with a reaction, and the `last`. */
const both = (last?: string) => (
  <>
    <SoulReaction name="Ada" value="❤️" />
    <SoulReaction name="Ada" value={last} />
  </>
);

/** What the person wrote, in the same place of each chat. */
const wrote = (chatId: string, reacted?: string) => (
  <TalkContext
    value={{ chatId, name: "Ada", touch: false, onReply: undefined }}
  >
    <TalkBubble actions={{ copyText: "Hi" }} own reacted={reacted}>
      Hi
    </TalkBubble>
  </TalkContext>
);

describe(SoulReaction, () => {
  it("is said as it comes, and not where it was there already", async () => {
    const { heard, show } = hearing();
    show(both());
    show(both("👍"));
    await vi.waitFor(() => {
      expect(heard).toStrictEqual(["Ada reacted with Like"]);
    });
  });

  it("is said of no chat that is opened in the place of another", async () => {
    const { heard, show } = hearing();
    show(wrote("first"));
    show(wrote("second", "👍"));
    show(wrote("third"));
    // All is said in turn: what was said of one before would be heard first.
    show(wrote("third", "👀"));
    await vi.waitFor(() => {
      expect(heard).toStrictEqual(["Ada reacted with Looking"]);
    });
  });
});

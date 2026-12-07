// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { MessageCompose } from "./message-compose.tsx";

// The team step's message as Stephen writes it, on the page's frames
// (faked, so the test goes on them): each word is seen the moment it is
// put down, so his caret stands right against what is written; and the
// page's language switched under him before anyone touched the message,
// he writes the new one from its start, never finishing in the old one.
// Once per visit to the setup, so one test sees him write.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const english = [
  "Hi everyone,",
  "As you may have heard, we are working with Grasp to map out where we can work smarter.",
  "That is why this week you will get a personal link for a conversation with Stephen.",
  "Thanks in advance for thinking along!",
].join("\n\n");

const dutch = [
  "Hallo allemaal,",
  "Zoals je misschien hebt gehoord, werken we met Grasp om in kaart te brengen waar we slimmer kunnen werken.",
  "Daarom krijg je deze week een persoonlijke link voor een gesprek met Stephen.",
  "Alvast bedankt voor het meedenken!",
].join("\n\n");

let root: Root | undefined;

// The classes StyleX gives a box that scrolls down and never sideways: atomic, so the same whichever
// file asks for them.
const scrolling = stylex.create({
  down: { overflowY: "auto" },
  notSideways: { overflowX: "hidden" },
});
const downClass = stylex.props(scrolling.down).className ?? "";
const notSidewaysClass = stylex.props(scrolling.notSideways).className ?? "";

/** The message window, holding `value`, which nobody changed yet. */
const compose = (value: string) => (
  <I18nProvider i18n={i18n}>
    <MessageCompose
      changed={false}
      foot={null}
      onValueChange={() => {}}
      to="Everyone at Acme"
      value={value}
    />
  </I18nProvider>
);

/** Goes on the page's frames by `ms`. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const part = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-part=${name}]`);

describe("the message as Stephen writes it", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows each word as it is written, and starts over in the new language when it changes under him", async () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    const animate = vi.spyOn(Element.prototype, "animate");
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(compose(english));
      await Promise.resolve();
    });
    await after(1500);
    const typedInEnglish = part("typed")?.textContent ?? "";
    // How each word written so far came onto the page.
    const words = animate.mock.contexts.flatMap((element, at) =>
      element instanceof HTMLElement &&
      element.parentElement?.dataset.part === "typed"
        ? [animate.mock.calls[at]]
        : []
    );

    // The page's language switched while he writes, nobody having touched the message.
    await act(async () => {
      root?.render(compose(dutch));
      await Promise.resolve();
    });
    const restarted = {
      typed: part("typed")?.textContent,
      rest: part("rest")?.textContent,
    };
    await after(1500);
    const typedInDutch = part("typed")?.textContent ?? "";

    expect({
      wroteEnglish:
        typedInEnglish.length > 0 && english.startsWith(typedInEnglish),
      // Never from nothing: a word fading in from unseen left the caret out in the blank ahead of it.
      wordsSeenAtOnce: words.every(
        (call) =>
          Array.isArray(call?.[0]) &&
          call[0].every((frame) => !("opacity" in frame))
      ),
      wordsWritten: words.length > 0,
      restarted,
      writesDutch: typedInDutch.length > 0 && dutch.startsWith(typedInDutch),
    }).toStrictEqual({
      wroteEnglish: true,
      wordsSeenAtOnce: true,
      wordsWritten: true,
      restarted: { typed: "", rest: dutch },
      writesDutch: true,
    });
  });

  it("scrolls a long message down inside its window, never sideways where his flag reaches past a line's end", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(compose(english));
      await Promise.resolve();
    });
    // The message's box: the field and the copy of its words, in one cell.
    const classes = document.querySelector('textarea[aria-label="The message"]')
      ?.parentElement?.classList;
    expect({
      down: classes?.contains(downClass),
      notSideways: classes?.contains(notSidewaysClass),
    }).toStrictEqual({ down: true, notSideways: true });
  });
});

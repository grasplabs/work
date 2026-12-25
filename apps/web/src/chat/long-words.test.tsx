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

import { LongWords } from "./long-words.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;

const draw = async (text: string) => {
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <LongWords text={text}>
          <p>{text}</p>
        </LongWords>
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

const button = () => document.body.querySelector("button");
const shown = () => button()?.previousElementSibling?.textContent;

describe(LongWords, () => {
  beforeEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const place = document.createElement("div");
    document.body.append(place);
    root = createRoot(place);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    document.body.replaceChildren();
  });

  it("leaves words of a few lines as they are", async () => {
    await draw("Hello Kim,\n\nThe desks are in stock.");
    expect(button()).toBeNull();
  });

  it.each([
    ["many lines", "A line\n".repeat(30)],
    ["one long line", "word ".repeat(300)],
  ])("shows the beginning of %s, and all of it on a press", async (_, text) => {
    await draw(text);
    expect(button()?.getAttribute("aria-expanded")).toBe("false");
    // Whoever hears the page hears all of it.
    expect(document.body.querySelector("p")?.textContent).toBe(text);

    await act(async () => {
      button()?.click();
      await Promise.resolve();
    });
    expect(button()?.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows who wrote a folded mail and their words, and its whole head on a press", async () => {
    await draw(
      `From: Nora <nora@blom.example>\nSent: 24 December 2026 15:12\nTo: sales@acme.test\nSubject: The oak table\n\nHi, is it in stock?\n${"A line\n".repeat(30)}`
    );
    expect(shown()).toMatch(
      /^From: Nora <nora@blom\.example>\s+Hi, is it in stock\?/u
    );

    await act(async () => {
      button()?.click();
      await Promise.resolve();
    });
    expect(shown()).toContain("Subject: The oak table");
  });

  it("fades nothing of a mail that is only long by its head", async () => {
    await draw("A line\n".repeat(30));
    const faded = button()?.previousElementSibling?.className;
    await draw(
      `From: Nora <nora@blom.example>\nSent: 24 December 2026 15:12\nTo: ${"sales@acme.test, ".repeat(60)}\nSubject: The oak table\n\nHi, is it in stock?`
    );

    expect(shown()).toContain("in stock?");
    expect(faded).not.toBe("");
    expect(button()?.previousElementSibling?.className).not.toBe(faded);
  });

  it("shows all of it too once something further down is reached, as by the keyboard, and keeps that in view", async () => {
    await draw("A line\n".repeat(30));
    const reached = document.createElement("a");
    reached.href = "https://shop.example.com";
    const words = document.body.querySelector("p");
    words?.append(reached);
    const inView = vi.spyOn(reached, "scrollIntoView");
    // The browser scrolls the fold to it, past its beginning.
    const box = words?.parentElement;
    await act(async () => {
      reached.focus();
      box?.scrollTo({ top: 120 });
      box?.dispatchEvent(new Event("scroll"));
      await Promise.resolve();
    });

    expect(button()?.getAttribute("aria-expanded")).toBe("true");
    expect(inView).toHaveBeenCalledOnce();
  });
});

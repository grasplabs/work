// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ThemeSettings } from "./theme-settings.tsx";

// Settings › Appearance's Theme & colour: the mode and the surface as
// segments, kept in this browser for that person alone and applied as they
// are pressed (the accent: accent-settings.test.tsx).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const shown = (userId: string): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <ThemeSettings userId={userId} />
      </I18nProvider>
    );
  });
  return host;
};

const close = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/** The segments, or only those pressed, by their words. */
const segments = (host: HTMLElement, pressed = false): string[] =>
  [
    ...host.querySelectorAll(
      pressed ? "button[aria-pressed=true]" : "button[aria-pressed]"
    ),
  ].map((each) => each.textContent?.trim() ?? "");

const press = (host: HTMLElement, words: string): void => {
  const segment = [...host.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === words
  );
  if (segment === undefined) {
    throw new TypeError(`No segment ${words}`);
  }
  act(() => {
    segment.click();
  });
};

describe("the mode and the surface in Settings › Appearance", () => {
  afterEach(() => {
    close();
    localStorage.clear();
  });

  it("offers each mode and surface, and applies and keeps those pressed for that person alone", () => {
    const first = shown("user-ann");
    const before = { offered: segments(first), chosen: segments(first, true) };
    press(first, "Dark");
    press(first, "Paper");
    const after = {
      chosen: segments(first, true),
      mode: localStorage.getItem("grasp-theme"),
      surface: localStorage.getItem("grasp-theme-id"),
    };
    close();
    const again = segments(shown("user-ann"), true);
    close();
    const someoneElse = segments(shown("user-bo"), true);

    expect({ before, after, again, someoneElse }).toStrictEqual({
      before: {
        offered: ["Light", "Dark", "System", "Evergreen", "Pine", "Paper"],
        chosen: ["System", "Evergreen"],
      },
      after: { chosen: ["Dark", "Paper"], mode: "dark", surface: "paper" },
      again: ["Dark", "Paper"],
      someoneElse: ["System", "Evergreen"],
    });
  });

  it("keeps the one chosen when it is pressed again", () => {
    const host = shown("user-ann");
    press(host, "Dark");
    press(host, "Dark");

    expect(segments(host, true)).toStrictEqual(["Dark", "Evergreen"]);
  });
});

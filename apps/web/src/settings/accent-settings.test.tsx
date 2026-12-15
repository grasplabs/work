// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { chooseAccent } from "../frame/theme.ts";
import { AccentRow } from "./accent-settings.tsx";

// Settings › Appearance's Accent: one radio per accent, the theme's own
// first, kept in this browser for that person alone and applied as it is
// chosen (frame/theme.test.ts holds what theme.js makes of it).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const shown = (userId: string): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <AccentRow userId={userId} />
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

const radios = (host: HTMLElement): HTMLInputElement[] => [
  ...host.querySelectorAll<HTMLInputElement>(
    "[role=radiogroup] input[type=radio]"
  ),
];

const nameOf = (radio: HTMLInputElement): string =>
  radio.getAttribute("aria-label") ?? "";

/** What the group of radios is called: the row's label. */
const groupName = (host: HTMLElement): string | undefined => {
  const id = host
    .querySelector("[role=radiogroup]")
    ?.getAttribute("aria-labelledby");
  return typeof id === "string"
    ? document.querySelector(`#${CSS.escape(id)}`)?.textContent
    : undefined;
};

const chosen = (host: HTMLElement): string[] =>
  radios(host)
    .filter((radio) => radio.checked)
    .map(nameOf);

const choose = (host: HTMLElement, name: string): void => {
  const radio = radios(host).find((each) => nameOf(each) === name);
  if (radio === undefined) {
    throw new TypeError(`No accent ${name}`);
  }
  act(() => {
    radio.click();
  });
};

describe("the accent in Settings › Appearance", () => {
  afterEach(() => {
    close();
    localStorage.clear();
  });

  it("offers the theme's own colour and six accents as one named group of radios", () => {
    const host = shown("user-ann");
    const all = radios(host);

    expect({
      group: groupName(host),
      names: all.map(nameOf),
      // One name, so the browser gives them one tab stop and the arrow keys.
      groups: new Set(all.map((radio) => radio.name)).size,
      chosen: chosen(host),
    }).toStrictEqual({
      group: "Accent",
      names: [
        "Default",
        "Emerald",
        "Cobalt",
        "Violet",
        "Amber",
        "Rose",
        "Graphite",
      ],
      groups: 1,
      chosen: ["Default"],
    });
  });

  it("applies an accent as it is chosen, and keeps it for that person alone", () => {
    const first = shown("user-ann");
    choose(first, "Cobalt");
    const after = {
      chosen: chosen(first),
      applied: localStorage.getItem("grasp-accent"),
    };
    close();
    const again = chosen(shown("user-ann"));
    close();
    const someoneElse = chosen(shown("user-bo"));

    expect({ after, again, someoneElse }).toStrictEqual({
      after: { chosen: ["Cobalt"], applied: "cobalt" },
      again: ["Cobalt"],
      someoneElse: ["Default"],
    });
  });

  it("goes back to the theme's own", () => {
    const host = shown("user-ann");
    choose(host, "Rose");
    choose(host, "Default");

    expect(chosen(host)).toStrictEqual(["Default"]);
    expect(localStorage.getItem("grasp-accent")).toBe("default");
  });

  it("shows a choice made elsewhere on the page or in another tab", () => {
    const host = shown("user-ann");
    act(() => {
      chooseAccent("user-ann", "violet");
    });

    expect(chosen(host)).toStrictEqual(["Violet"]);
  });
});

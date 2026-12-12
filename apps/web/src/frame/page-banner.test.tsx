// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PageBanner } from "./page-banner.tsx";

// A page's banner closes with its close button and stays closed for this
// person in this browser: on another visit to the page it is not there,
// while a banner with another cause shows.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Shows a banner of `cause`, as a page does on each visit. */
const visit = (cause: string): void => {
  act(() => {
    root?.unmount();
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    root.render(<PageBanner cause={cause}>{`About ${cause}`}</PageBanner>);
  });
};

const shown = (): string | null =>
  document.querySelector('[data-slot="alert"]')?.textContent ?? null;

const close = (): void => {
  const button = document.querySelector<HTMLButtonElement>(
    '[data-slot="alert-close"] button'
  );
  if (button === null) {
    throw new Error("No close button");
  }
  act(() => {
    button.click();
  });
};

describe("a page banner", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("stays closed on the next visit once closed, while one with another cause shows", () => {
    visit("sync-failed:calendar");
    const before = shown();
    close();
    const closed = shown();
    visit("sync-failed:calendar");
    const again = shown();
    visit("sync-failed:mail");

    expect({ before, closed, again, other: shown() }).toStrictEqual({
      before: "About sync-failed:calendar",
      closed: null,
      again: null,
      other: "About sync-failed:mail",
    });
  });
});

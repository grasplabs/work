// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PageBanner } from "./page-banner.tsx";

// A page's banner closes with its close button and stays closed for this
// person in this browser while its cause lasts: on another visit to the
// page it is not there, while a banner with another cause shows. Once the
// page sees its cause gone, its next occurrence shows again.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** A page with a banner of `cause`, which holds now or not (`shows`), as on each visit. */
const visit = (cause: string, shows = true): void => {
  act(() => {
    root?.unmount();
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    root = createRoot(host);
    root.render(
      <PageBanner cause={cause} shows={shows}>{`About ${cause}`}</PageBanner>
    );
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

  it("shows again when its cause comes back after it was gone", () => {
    visit("mail-paused");
    close();
    visit("mail-paused");
    const closed = shown();
    visit("mail-paused", false);
    const gone = shown();
    visit("mail-paused");

    expect({ closed, gone, back: shown() }).toStrictEqual({
      closed: null,
      gone: null,
      back: "About mail-paused",
    });
  });
});

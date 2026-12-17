// @vitest-environment happy-dom
import { StrictMode, act } from "react";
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

import { skeletonGraceMs, useDelayedShow } from "./delayed-skeleton.ts";

// A skeleton that waits before it shows. What could go wrong: a page that
// comes soon flashes it all the same, one that comes late never shows it,
// the wait outlives the page it was for, a wait handed from one skeleton
// to the next in the same region (the layout's to its page's) blinks in
// between, or an unrelated region skips its own grace because another is
// already visible.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A skeleton that says whether it shows yet. */
const Waiting = ({ of, scope }: { of: string; scope?: string }) => (
  <p>
    {of} {useDelayedShow(scope) ? "shown" : "unseen"}
  </p>
);

let root: Root;

/** Puts up the skeletons of `pages` in place of the ones there. */
const draw = (...pages: (string | { of: string; scope?: string })[]) => {
  act(() => {
    root.render(
      <StrictMode>
        {pages.map((entry) => {
          const item = typeof entry === "string" ? { of: entry } : entry;
          return <Waiting key={item.of} of={item.of} scope={item.scope} />;
        })}
      </StrictMode>
    );
  });
};

const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

const said = () =>
  [...document.querySelectorAll("p")].map((each) => each.textContent);

describe("a skeleton's grace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("stays unseen until the wait is long enough to notice, then shows", () => {
    draw("page");
    wait(skeletonGraceMs - 1);
    expect(said()).toStrictEqual(["page unseen"]);
    wait(1);
    expect(said()).toStrictEqual(["page shown"]);
  });

  it("leaves no timer behind when the page comes within the grace", () => {
    draw("page");
    wait(skeletonGraceMs - 1);
    draw();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows at once where it takes over from one on show in the same scope", () => {
    draw({ of: "layout", scope: "brain" });
    wait(skeletonGraceMs);
    draw({ of: "page", scope: "brain" });
    expect(said()).toStrictEqual(["page shown"]);
  });

  it("keeps its own grace when an unrelated skeleton is already on show", () => {
    draw({ of: "sidebar", scope: "brain" });
    wait(skeletonGraceMs);
    draw(
      { of: "sidebar", scope: "brain" },
      { of: "other-scope", scope: "settings" },
      "independent"
    );
    expect(said()).toStrictEqual([
      "sidebar shown",
      "other-scope unseen",
      "independent unseen",
    ]);
    wait(skeletonGraceMs);
    expect(said()).toStrictEqual([
      "sidebar shown",
      "other-scope shown",
      "independent shown",
    ]);
  });

  it("waits again for the next page once none in that scope is on show", () => {
    draw({ of: "first", scope: "brain" });
    wait(skeletonGraceMs);
    draw();
    draw({ of: "second", scope: "brain" });
    expect(said()).toStrictEqual(["second unseen"]);
  });
});

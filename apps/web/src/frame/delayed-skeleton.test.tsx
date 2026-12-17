// @vitest-environment happy-dom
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

import { skeletonGraceMs, useDelayedShow } from "./delayed-skeleton.ts";

// A skeleton that waits before it shows. What could go wrong: a page that
// comes soon flashes it all the same, one that comes late never shows it,
// the wait outlives the page it was for, or a wait handed from one skeleton
// to the next (the layout's to its page's) blinks in between.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A skeleton that says whether it shows yet. */
const Waiting = ({ of }: { of: string }) => (
  <p>
    {of} {useDelayedShow() ? "shown" : "unseen"}
  </p>
);

let root: Root;

/** Puts up the skeletons of `pages` in place of the ones there. */
const draw = (...pages: string[]) => {
  act(() => {
    root.render(pages.map((of) => <Waiting key={of} of={of} />));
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

  it("shows at once where it takes over from one on show", () => {
    draw("layout");
    wait(skeletonGraceMs);
    draw("page");
    expect(said()).toStrictEqual(["page shown"]);
  });

  it("waits again for the next page once none is on show", () => {
    draw("first");
    wait(skeletonGraceMs);
    draw();
    draw("second");
    expect(said()).toStrictEqual(["second unseen"]);
  });
});

// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { goesUnderButtons } from "./under-buttons.ts";

/** An element `width` wide in `parent`; a DOM with no layout says 0. */
const box = (parent: HTMLElement, width: number): HTMLElement => {
  const element = document.createElement("div");
  Object.defineProperty(element, "clientWidth", { value: width });
  parent.append(element);
  return element;
};

const scrollTo = (scroller: HTMLElement, top: number) => {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event("scroll"));
};

const fades = (scroller: HTMLElement) =>
  scroller.style.getPropertyValue("mask-image") !== "";

describe("a phone's page under the frame's buttons", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("fades what scrolls across the page's width, only while something is past the top", () => {
    const page = box(document.body, 390);
    const list = box(page, 390);
    const code = box(page, 300);
    const stop = goesUnderButtons(page);
    const atRest = fades(page);
    for (const each of [page, list, code]) {
      scrollTo(each, 40);
    }
    const scrolled = [page, list, code].map(fades);
    scrollTo(page, 0);
    const back = [page, list].map(fades);
    stop();

    expect(atRest).toBeFalsy();
    expect(scrolled).toStrictEqual([true, true, false]);
    expect(back).toStrictEqual([false, true]);
    expect(fades(list)).toBeFalsy();
  });

  it("keeps the foot of a list that starts below the fade", () => {
    const page = box(document.body, 390);
    const list = box(page, 390);
    list.getBoundingClientRect = () => new DOMRect(0, 120, 390, 600);
    const stop = goesUnderButtons(page);
    scrollTo(list, 40);
    const position = list.style.getPropertyValue("mask-position");
    stop();

    // Never further up than its own spare height, which would bare the foot.
    expect(position).toMatch(/max\(0px, .+ - 120px\)/u);
  });

  it("keeps a scroller bare while it holds data-night, and fades once the night leaves", async () => {
    const page = box(document.body, 390);
    const stage = box(page, 390);
    stage.dataset.night = "";
    const stop = goesUnderButtons(page);

    scrollTo(page, 40);
    const duringNight = fades(page);

    // The night leaves after scrolling stops, with no further scroll event.
    delete stage.dataset.night;
    await Promise.resolve();
    const afterNight = fades(page);

    // Coming back into the night bares the scroller again without waiting for another scroll.
    stage.dataset.night = "";
    await Promise.resolve();
    const backInNight = fades(page);

    scrollTo(page, 0);
    delete stage.dataset.night;
    await Promise.resolve();
    const atTop = fades(page);
    stop();

    expect({ duringNight, afterNight, backInNight, atTop }).toStrictEqual({
      duringNight: false,
      afterNight: true,
      backInNight: false,
      atTop: false,
    });
  });
});

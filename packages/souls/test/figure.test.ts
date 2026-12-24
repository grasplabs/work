// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { nameOf, partsOf } from "#engine/mix.js";

import { createArrival } from "../src/arrival.ts";
import { designOf } from "../src/design.ts";
import { lenders, mountFigure } from "../src/figure.ts";
import type { Figure } from "../src/figure.ts";
import { closePage, comeIntoView, openPage, pass, SIDE } from "./page.ts";

// A whole figure, by itself on a page.

const mint = designOf({ shape: "orb", hue: "mint" });
let figure: Figure | undefined;
let canvas: HTMLCanvasElement;

const mount = (how: Parameters<typeof mountFigure>[2]): Figure => {
  const host = document.createElement("span");
  host.style.width = `${SIDE}px`;
  canvas = document.createElement("canvas");
  host.append(canvas);
  document.body.append(host);
  figure = mountFigure(canvas, mint, how);
  return figure;
};
/** Its stage has nothing on it that moves. */
const nothing = () => {
  // So nothing happens to it.
};
const step = () => {
  figure?.step(1 / 60);
};
/** Who stands there now. */
const who = () => lenders.get(canvas)?.stands().soul;

describe("a figure", () => {
  beforeEach(openPage);
  afterEach(() => {
    figure?.stop();
    closePage();
  });

  it("tells that it is drawn where it comes into view long after it was put there, though nobody steps it", async () => {
    const onDrawn = vi.fn<() => void>();
    mount({ onDrawn });
    await pass(12, { step });
    expect(onDrawn).not.toHaveBeenCalled();
    comeIntoView();
    await pass(200, { until: () => onDrawn.mock.calls.length > 0 });
    await pass(5, { step });
    expect(onDrawn).toHaveBeenCalledOnce();
  });

  it.each([
    { card: "a graphics card", took: 1, least: 100, most: 121 },
    {
      card: "none, where a picture takes long",
      took: 100,
      least: 10,
      most: 20,
    },
  ])(
    "leaves the page time of its own with $card",
    async ({ took, least, most }) => {
      const one = mount({});
      comeIntoView();
      await pass(200, { step, until: () => one.drawn });
      const paper = canvas.getContext("2d");
      if (paper === null) {
        throw new Error("Nothing to paint on.");
      }
      // Every picture takes so much of the page's time.
      const clock = performance.now.bind(performance);
      let spent = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock() + spent);
      const paints = vi.spyOn(paper, "drawImage").mockImplementation(() => {
        spent += took;
      });
      await pass(120, { step });
      expect(paints.mock.calls.length).toBeGreaterThanOrEqual(least);
      expect(paints.mock.calls.length).toBeLessThanOrEqual(most);
    }
  );

  it("stands there at once where it doesn't come in after all", async () => {
    const one = mount({ ground: "stage" });
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const start = vi.fn<() => void>();
    one.enter(
      createArrival(mint.soul, {
        size: () => ({ wide: 1186, high: 340, over: 0, home: 830, words: 264 }),
        start,
        air: nothing,
        show: nothing,
        end: nothing,
      })
    );
    // Whoever is to come in is there, and waits for frames that are quick enough.
    await pass(200, { step, until: () => who()?.playing !== null });
    const comer = who();
    expect(comer?.playing).not.toBeNull();

    one.enter();
    await pass(5, { step });
    expect(start).not.toHaveBeenCalled();
    expect(who()).not.toBe(comer);
    expect([who()?.playing, who()?.feeling]).toStrictEqual([null, "calm"]);
  });

  it("stands there as before once a scene that is broken off gives it back, though nobody steps it", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const lender = lenders.get(canvas);
    const lent = lender?.stands();
    lender?.lend();
    lent?.soul.play({
      long: 9,
      named: 0,
      feelings: [],
      blinks: [],
      run: (_, pose) => {
        pose.yaw = 1;
      },
    });
    lent?.soul.step(0.5, lent.camera, [SIDE, SIDE]);
    expect(lent?.soul.stance.head.yaw).toBeGreaterThan(0.5);
    lent?.soul.stop();
    const drawn = vi.fn<() => void>();
    lender?.back(drawn);
    await pass(2);
    expect(drawn).toHaveBeenCalledOnce();
    expect(who()?.stance.head.yaw).toBeCloseTo(0, 1);
  });

  it("does not build a new soul when a lent figure is returned after stop", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const lender = lenders.get(canvas);
    lender?.lend();
    one.stop();
    const drawn = vi.fn<() => void>();
    lender?.back(drawn);
    await pass(2);
    expect(drawn).toHaveBeenCalledOnce();
    expect(lender?.ready).toBeFalsy();
  });

  it("ends as the one it was asked to be last, though another was still being made ready", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const last = designOf({ shape: "drop", hue: "leaf" });
    one.become(designOf({ shape: "oval", hue: "amber" }), true);
    one.become(last, true);
    const name = nameOf(partsOf({ soul: last.soul, palette: last.colours }));
    await pass(200, { until: () => who()?.name === name });
    expect(who()?.name).toBe(name);
  });
});

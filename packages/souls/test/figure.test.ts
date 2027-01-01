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
import { mountFigure } from "../src/figure.ts";
import type { Figure } from "../src/figure.ts";
import { closePage, comeIntoView, openPage, pass, SIDE } from "./page.ts";

// A whole figure, by itself on a page.

const mint = designOf({ shape: "orb", hue: "mint" });
let figure: Figure | undefined;

const mount = (how: Parameters<typeof mountFigure>[2]): Figure => {
  const host = document.createElement("span");
  host.style.width = `${SIDE}px`;
  const canvas = document.createElement("canvas");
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

describe("a figure", () => {
  beforeEach(openPage);
  afterEach(() => {
    figure?.stop();
    closePage();
  });

  it("keeps its initial framing finite before its host is measured", () => {
    const one = mount({});
    expect(one.more.every((scale) => Number.isFinite(scale))).toBeTruthy();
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
    await pass(200, { step, until: () => one.soul?.playing !== null });
    const comer = one.soul;
    expect(comer?.playing).not.toBeNull();

    one.enter();
    await pass(5, { step });
    expect(start).not.toHaveBeenCalled();
    expect(one.soul).not.toBe(comer);
    expect([one.soul?.playing, one.soul?.feeling]).toStrictEqual([
      null,
      "calm",
    ]);
  });

  it("has a size of its own before its box is measured, also where whoever comes in needs room over it", () => {
    const one = mount({ ground: "stage" });
    one.enter(
      createArrival(mint.soul, {
        size: () => ({
          wide: 1186,
          high: 340,
          over: 60,
          home: 830,
          words: 264,
        }),
        start: nothing,
        air: nothing,
        show: nothing,
        end: nothing,
      })
    );
    expect(one.more.every(Number.isFinite)).toBeTruthy();
  });

  it("comes to rest between the moments it shows that it lives, and does so no more once it sleeps", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.settled });
    one.stir();
    expect(["blink", "glance"]).toContain(one.act);
    expect(one.settled).toBeFalsy();
    await pass(400, { step, until: () => one.settled });
    expect(one.settled).toBeTruthy();
    one.does("sleeping", true);
    one.stir();
    expect(one.act).toBeNull();
  });

  it("stays active until a look straight up returns to rest", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.settled });
    one.look(0, -1, 1);
    await pass(120, {
      step,
      until: () =>
        (one.soul?.stance.face.gazeY ?? 0) > 0.4 &&
        (one.soul?.stance.head.pitch ?? 0) > 0.2,
    });
    expect({
      gazeY: (one.soul?.stance.face.gazeY ?? 0) > 0.4,
      pitch: (one.soul?.stance.head.pitch ?? 0) > 0.2,
    }).toStrictEqual({ gazeY: true, pitch: true });
    one.look(0, 0, 0);
    expect(one.settled).toBeFalsy();
    await pass(400, { step, until: () => one.settled });
    expect(one.settled).toBeTruthy();
    expect({
      gazeY: Math.abs(one.soul?.stance.face.gazeY ?? 1) < 0.25,
      pitch: Math.abs(one.soul?.stance.head.pitch ?? 1) < 0.12,
    }).toStrictEqual({ gazeY: true, pitch: true });
  });

  it("plays what it is asked for to the end whatever it feels, and feels the same after it", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    one.feel("happy");
    await pass(90, { step });
    one.do("cheer");
    // Longer than a play that gives way to a feeling lasts.
    await pass(90, { step });
    const during = [one.act, one.soul?.acting.at(-1)];
    await pass(400, { step, until: () => one.act !== "cheer" });

    expect({ during, feels: one.feeling }).toStrictEqual({
      during: ["cheer", "cheer, plainly"],
      feels: "happy",
    });
  });

  it("ends as the one it was asked to be last, though another was still being made ready", async () => {
    const one = mount({});
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const last = designOf({ shape: "drop", hue: "leaf" });
    one.become(designOf({ shape: "oval", hue: "amber" }), true);
    one.become(last, true);
    const name = nameOf(partsOf({ soul: last.soul, palette: last.colours }));
    await pass(200, { until: () => one.soul?.name === name });
    expect(one.soul?.name).toBe(name);
  });
});

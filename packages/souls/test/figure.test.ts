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
import { designOf, silver } from "../src/design.ts";
import { mountFigure } from "../src/figure.ts";
import type { Figure } from "../src/figure.ts";
import { closePage, comeIntoView, openPage, pass, SIDE } from "./page.ts";

// A whole figure, by itself on a page.

const mint = designOf({ shape: "orb", hue: "mint" });
let figure: Figure | undefined;

const mount = (
  how: Parameters<typeof mountFigure>[2],
  mountWith = mountFigure,
  design = mint
): Figure => {
  const host = document.createElement("span");
  host.style.width = `${SIDE}px`;
  const canvas = document.createElement("canvas");
  host.append(canvas);
  document.body.append(host);
  figure = mountWith(canvas, design, how);
  return figure;
};
/** Where the middle of its head lies vertically in the painted picture, from -1 (bottom) to 1 (top). */
const headY = (soul: Figure["soul"]): number => {
  const out = soul?.out;
  if (!out) {
    throw new Error("Nothing was measured.");
  }
  const V = out.numbers;
  const [x = 0, y = 0, z = 0] = out.head;
  const w = (V[3] ?? 0) * x + (V[7] ?? 0) * y + (V[11] ?? 0) * z + (V[15] ?? 1);
  return (
    ((V[1] ?? 0) * x + (V[5] ?? 0) * y + (V[9] ?? 0) * z + (V[13] ?? 0)) / w
  );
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

  it("keeps its head in the middle where that is all there is of it", async () => {
    const one = mount({ ground: "none" });
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const aside = { stands: 0, leans: 0 };
    await pass(900, {
      step: () => {
        step();
        const { at: [at = 1] = [], bend: [bend = 1] = [] } =
          one.soul?.stance ?? {};
        aside.stands = Math.max(aside.stands, Math.abs(at));
        aside.leans = Math.max(aside.leans, Math.abs(bend));
      },
    });
    expect(aside.stands).toBeLessThan(0.001);
    expect(aside.leans).toBeLessThan(0.01);
  });

  it("is looked at on, as its head goes over into another shape, without a jump", async () => {
    const one = mount({ ground: "none" });
    comeIntoView();
    await pass(200, { step, until: () => one.drawn });
    const { soul } = one;
    if (soul === undefined) {
      throw new Error("Nobody stands there.");
    }
    const heights: number[] = [];
    const goesOn = soul.step;
    vi.spyOn(soul, "step").mockImplementation((seconds, camera, screen) => {
      heights.push(camera.eye[1] ?? 0);
      goesOn(seconds, camera, screen);
    });
    one.become(designOf({ shape: "pill", hue: "mint" }), false);
    await pass(600, { step });

    const all = Math.abs((heights.at(-1) ?? 0) - (heights[0] ?? 0));
    const steps = heights
      .slice(1)
      .map((to, i) => Math.abs(to - (heights[i] ?? 0)));
    expect(all).toBeGreaterThan(0.1);
    expect(Math.max(...steps)).toBeLessThan(all / 4);
  });

  it.each([
    { how: "at once", once: true },
    { how: "before one's eyes", once: false },
  ])(
    "keeps a head framed while turning from drop into pill $how",
    async ({ once }) => {
      const drop = designOf({ shape: "drop", hue: "mint" });
      const pill = designOf({ shape: "pill", hue: "mint" });
      const pillName = nameOf(
        partsOf({ soul: pill.soul, palette: pill.colours })
      );
      const one = mount({ ground: "none" }, mountFigure, drop);
      comeIntoView();
      await pass(200, { step, until: () => one.drawn });
      const fromY = headY(one.soul);

      let low = fromY;
      let high = fromY;
      let morphing = 0;
      const sample = () => {
        step();
        if (one.soul?.out) {
          const y = headY(one.soul);
          low = Math.min(low, y);
          high = Math.max(high, y);
          if (one.soul.becoming !== null) {
            morphing += 1;
          }
        }
      };
      one.become(pill, once);
      await pass(400, {
        step: sample,
        until: () => one.soul?.name === pillName && one.soul.becoming === null,
      });
      await pass(5, { step: sample });
      const toY = headY(one.soul);

      expect(one.soul?.name).toBe(pillName);
      expect(morphing > 0).toBe(!once);
      expect(Math.abs(toY)).toBeLessThan(0.15);
      // The morph squashes down a little before springing up, so allow that
      // while still catching a camera that races ahead of the morphing rig.
      expect(low).toBeGreaterThan(Math.min(fromY, toY) - 0.15);
      expect(high).toBeLessThan(Math.max(fromY, toY) + 0.15);
    }
  );

  it("is only its head where it stands on nothing, asleep and as another one too", async () => {
    const one = mount({ ground: "none", doing: "sleeping" });
    comeIntoView();
    await pass(200, { step, until: () => one.settled });
    const asleep = one.soul?.stance.only;
    one.does("idle", true);
    one.become(designOf({ shape: "drop", hue: "rose" }), true);
    const other = nameOf(
      partsOf({
        soul: "bud",
        palette: designOf({ shape: "drop", hue: "rose" }).colours,
      })
    );
    await pass(400, { step, until: () => one.soul?.name === other });
    await pass(5, { step });

    expect([asleep, one.soul?.name, one.soul?.stance.only]).toStrictEqual([
      1,
      other,
      1,
    ]);
  });

  it.each([
    { how: "at once", once: true },
    { how: "before one's eyes", once: false },
  ])(
    "keeps painting its head $how after a same-shape colour or sleep change is swept",
    async ({ once }) => {
      // Fresh modules so the engine's sweep timer runs under this test's clock.
      vi.resetModules();
      const { mountFigure: mountFresh } = await import("../src/figure.ts");
      const { onCard } = await import("../src/card.ts");
      const { nameOf: freshNameOf, partsOf: freshPartsOf } =
        await import("#engine/mix.js");
      const heard = vi.fn<(here: boolean) => void>();
      onCard(heard);

      const one = mount({ ground: "none" }, mountFresh);
      const paper = document.querySelector("canvas")?.getContext("2d");
      if (!paper) {
        throw new Error("Nothing to draw on.");
      }
      const draw = vi.spyOn(paper, "drawImage");
      comeIntoView();
      await pass(200, { step, until: () => one.drawn });

      const rose = designOf({ shape: "orb", hue: "rose" });
      const roseName = freshNameOf(
        freshPartsOf({ soul: rose.soul, palette: rose.colours })
      );
      one.become(rose, once);
      await pass(400, { step, until: () => one.soul?.name === roseName });
      await pass(1, { step });
      await vi.advanceTimersByTimeAsync(4500);
      draw.mockClear();
      await pass(5, { step });
      const paintedColour = draw.mock.calls.length;

      const asleepName = freshNameOf(
        freshPartsOf({ soul: rose.soul, palette: silver })
      );
      one.does("sleeping", once);
      await pass(400, { step, until: () => one.soul?.name === asleepName });
      await pass(1, { step });
      await vi.advanceTimersByTimeAsync(4500);
      draw.mockClear();
      await pass(5, { step });
      const paintedSleep = draw.mock.calls.length;

      expect([
        one.soul?.name,
        one.soul?.stance.only,
        paintedColour > 0,
        paintedSleep > 0,
        heard.mock.calls,
      ]).toStrictEqual([asleepName, 1, true, true, []]);
    }
  );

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

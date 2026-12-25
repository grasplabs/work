import { describe, expect, it, vi } from "vite-plus/test";

// @vitest-environment happy-dom
import { USUAL } from "#engine/frame.js";
import { nameOf, partsOf } from "#engine/mix.js";

import { createArrival } from "../src/arrival.ts";
import type { Scene } from "../src/arrival.ts";
import { designOf } from "../src/design.ts";
import { lensOn } from "../src/ground.ts";

// Each shape comes in on its page in a way of its own. Nothing is drawn here:
// the tests are the clock that brings it in.

const shapes = [
  "orb",
  "oval",
  "squircle",
  "pill",
  "triangle",
  "hex",
  "cloud",
  "drop",
] as const;
const STEP = 1 / 60;

/** Brings one in on a stage this large: how it stands and is seen in the end, and for how long it went on. */
const bringIn = async (
  shape: (typeof shapes)[number],
  { wide, high, words }: { wide: number; high: number; words: number }
) => {
  const { soul, colours } = designOf({ shape, hue: "mint" });
  const side = high * 1.06;
  const more = [2.6, 1.16] as const;
  const stage = {
    size: () => ({ wide, high, over: 0, home: wide * 0.7, words }),
    start: vi.fn<() => void>(),
    air: vi.fn<() => void>(),
    show: vi.fn<(scene: Scene) => void>(),
    end: vi.fn<() => void>(),
  };
  const entrance = createArrival(soul, stage);
  const { comer, frame } = await vi.waitFor(() => {
    // The engine forgets a name that nobody shows.
    const name = nameOf(partsOf({ soul, palette: colours }));
    const seen = { name, side, more, lens: lensOn(name, "stage") };
    const made = entrance.begin(seen);
    expect(made).not.toBeNull();
    return { comer: made, frame: seen };
  });
  let seconds = 0;
  for (let frames = 0; frames < 20 / STEP; frames += 1) {
    const on = entrance.step(STEP, frame);
    if (on === null) {
      break;
    }
    seconds += on;
    comer?.step(on, frame.lens(1, { more, ...entrance.shot() }), [
      Math.round(side * more[0]),
      Math.round(side * more[1]),
    ]);
  }
  return { comer, seconds, stage, shot: entrance.shot() };
};

describe("a Soul that arrives", () => {
  it.each(shapes)("ends as it stands there: %s", async (shape) => {
    const { comer, seconds, stage, shot } = await bringIn(shape, {
      wide: 1186,
      high: 340,
      words: 264,
    });
    expect(stage.start).toHaveBeenCalledOnce();
    expect(stage.end).toHaveBeenCalledOnce();
    expect(Math.abs(seconds - 8)).toBeLessThan(2);
    // It is itself again, on the page's own stage, seen from where the camera stays.
    expect([comer?.playing, comer?.feeling]).toStrictEqual([null, "calm"]);
    expect(stage.show).toHaveBeenLastCalledWith(
      expect.objectContaining({ on: 0 })
    );
    for (const [is, usual] of [
      [shot.zoom, 1],
      [shot.at[0], USUAL[0]],
      [shot.at[1], USUAL[1]],
      [shot.at[2], USUAL[2]],
    ]) {
      expect(is).toBeCloseTo(usual ?? 0, 2);
    }
  });
});

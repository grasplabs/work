import { describe, expect, it } from "vite-plus/test";

import { orbMotion } from "./engine.ts";
import type { OrbMotion } from "./engine.ts";

/** Damsko's `duration.open`, in seconds, as the stage passes it. */
const answer = 0.3;
const frame = 0.016;

/**
 * Steps `motion` a frame at a time until `count` sub-agents stand all the
 * way out; how long it took and how far in they came on the way.
 */
const untilOut = (motion: OrbMotion, calm: boolean, count: number) => {
  let seconds = 0;
  let nearest = 1;
  for (let ran = 0; ran < 200; ran += 1) {
    const shown = motion.step(frame, calm).frame;
    seconds += frame;
    nearest = Math.min(nearest, shown.split);
    if (shown.split === 1 && shown.agents === count) {
      return { seconds, nearest };
    }
  }
  throw new Error(`${String(count)} sub-agents never stood out.`);
};

/** An Orb with two sub-agents out, told it has three. */
const twoThenThree = (calm: boolean) => {
  const motion = orbMotion(answer);
  motion.count(2);
  motion.split(true);
  untilOut(motion, calm, 2);
  motion.count(3);
  motion.split(true);
  return untilOut(motion, calm, 3);
};

describe("the Orb's motion", () => {
  it("brings its sub-agents in and out again as another count within one answer, and as a still at once", () => {
    const moving = twoThenThree(false);
    expect({
      withinAnAnswer: moving.seconds <= answer + frame * 2,
      cameIn: moving.nearest,
      still: twoThenThree(true),
    }).toStrictEqual({
      withinAnAnswer: true,
      cameIn: 0,
      still: { seconds: frame, nearest: 1 },
    });
  });
});

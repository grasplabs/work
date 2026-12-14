import { durations } from "@grasp-os/ui/lib/tokens.values";
import { describe, expect, it, vi } from "vite-plus/test";

import { orbMotion } from "./engine.ts";
import type { OrbMotion } from "./engine.ts";

/** Damsko's `duration.open`, in seconds, as the stage passes it. */
const answer = durations.open / 1000;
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

  it("turns and sends its sub-agents out after it was painted as a still", () => {
    const motion = orbMotion(answer);
    // A still's paint, as the stage makes one.
    motion.step(frame, true);
    motion.turn();
    motion.count(2);
    motion.split(true);
    let shown = motion.step(frame, false).frame;
    // Half an answer on.
    for (let ran = 1; ran < Math.round(answer / frame / 2); ran += 1) {
      shown = motion.step(frame, false).frame;
    }
    expect({
      turning: Math.abs(shown.yaw) > 0.5,
      halfOut: shown.split > 0 && shown.split < 1,
    }).toStrictEqual({ turning: true, halfOut: true });
  });

  it("skips its internal Math.random blink scheduler when externalBlink is set and exposes animation time", () => {
    const randomSpy = vi.spyOn(Math, "random");
    try {
      const motion = orbMotion(answer, { externalBlink: true });
      let lastT = 0;
      let maxBlink = 0;
      for (let i = 0; i < 400; i += 1) {
        const stepped = motion.step(0.025, false);
        lastT = stepped.t;
        maxBlink = Math.max(maxBlink, stepped.frame.blink);
      }
      expect({
        randomCalls: randomSpy.mock.calls.length,
        maxBlink,
        timeMatches: Math.abs(motion.time - lastT) < 0.0001 && motion.time > 9,
      }).toStrictEqual({
        randomCalls: 0,
        maxBlink: 0,
        timeMatches: true,
      });
    } finally {
      randomSpy.mockRestore();
    }
  });
});

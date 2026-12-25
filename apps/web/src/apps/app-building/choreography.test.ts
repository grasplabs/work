import { describe, expect, it } from "vite-plus/test";

import {
  cycleSeconds,
  loopSeconds,
  loopStart,
  sceneAt,
  stillTime,
} from "./choreography.ts";

/** Where the three are, how large, and how far each leans. */
const expectSame = (before: number, after: number) => {
  const was = sceneAt(before).builders;
  const is = sceneAt(after).builders;
  expect([was.length, is.length]).toStrictEqual([3, 3]);
  for (const [i, { x, y, radius, tilt }] of was.entries()) {
    expect(is[i]?.x).toBeCloseTo(x, 1);
    expect(is[i]?.y).toBeCloseTo(y, 1);
    expect(is[i]?.radius).toBeCloseTo(radius, 1);
    expect(is[i]?.tilt).toBeCloseTo(tilt, 2);
  }
};

describe("the App building loop", () => {
  it("has the two who help come out from behind Stephen, and nobody leap", () => {
    const { builders, hidden } = sceneAt(0.8);
    const [stephen, ...others] = builders;
    expect(hidden).toBeTruthy();
    for (const { x, y, radius } of others) {
      const off = Math.hypot(x - (stephen?.x ?? 0), y - (stephen?.y ?? 0));
      expect(off + radius).toBeLessThan(stephen?.radius ?? 0);
    }
    for (const moment of [0.9, 3.35, loopStart]) {
      expectSame(moment - 0.001, moment + 0.001);
    }
  });

  it("loops seamlessly across crafting cycles", () => {
    expectSame(loopStart, loopSeconds - 0.0001);
    for (const seam of [loopStart + cycleSeconds, loopSeconds]) {
      expectSame(seam - 0.001, seam + 0.001);
    }
    // Inner blocks fade out cleanly at the end of cycle 1 before cycle 2 starts.
    const cycle2Start = sceneAt(loopStart + cycleSeconds + 0.1);
    expect({
      fadedEnd: sceneAt(loopStart + cycleSeconds - 1.2).fadeOut,
      nextCycle: cycle2Start.cycle,
      nextFade: cycle2Start.fadeOut,
    }).toStrictEqual({ fadedEnd: 1, nextCycle: 1, nextFade: 0 });
  });

  it("keeps all three clear of the finished charts and rows in the still", () => {
    const { builders, line, dial } = sceneAt(stillTime);
    expect([line, dial]).toStrictEqual([1, 1]);
    expect(builders).toHaveLength(3);
    for (const { x, y, radius } of builders) {
      expect(
        y + radius < 79 || x + radius < 111 || x - radius > 489
      ).toBeTruthy();
    }
  });
});

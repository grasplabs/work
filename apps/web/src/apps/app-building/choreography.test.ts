import { describe, expect, it } from "vite-plus/test";

import {
  cycleSeconds,
  loopSeconds,
  loopStart,
  sceneAt,
  stillTime,
} from "./choreography.ts";

// Compare the visible spheres in scene coordinates, whether they are
// still joined in one surface or painted independently.
const spheres = (time: number) =>
  sceneAt(time).builders.flatMap(({ body, x, y, radius }) =>
    body.parts.map((part) => ({
      x: x + part.x * radius * body.sx,
      y: y - part.y * radius * body.sy,
      radius: part.r * radius,
    }))
  );

describe("the App building loop", () => {
  it("keeps all three spheres in place at the split handoff at 3.35s", () => {
    const before = spheres(3.35 - 0.001);
    const after = spheres(3.35 + 0.001);
    expect(before).toHaveLength(3);
    expect(after).toHaveLength(3);
    for (const [i, sphere] of before.entries()) {
      expect(after[i]?.x).toBeCloseTo(sphere.x, 1);
      expect(after[i]?.y).toBeCloseTo(sphere.y, 1);
      expect(after[i]?.radius).toBeCloseTo(sphere.radius, 1);
    }
  });

  it("stays awake from start and loops seamlessly across crafting cycles without sleeping", () => {
    expect(sceneAt(0).builders[0]?.body.fx.close).toBe(0);
    const loopEntry = spheres(loopStart);
    const loopEnd = spheres(loopSeconds - 0.0001);
    expect(loopEntry).toHaveLength(3);
    expect(loopEnd).toHaveLength(3);
    for (const [i, sphere] of loopEntry.entries()) {
      expect(loopEnd[i]?.x).toBeCloseTo(sphere.x, 1);
      expect(loopEnd[i]?.y).toBeCloseTo(sphere.y, 1);
      expect(loopEnd[i]?.radius).toBeCloseTo(sphere.radius, 1);
    }
    // Face rotations also stay continuous across both cycle boundaries (no head snap).
    for (const seam of [loopStart + cycleSeconds, loopSeconds]) {
      const before = sceneAt(seam - 0.001).builders;
      const after = sceneAt(seam + 0.001).builders;
      for (const [i, builder] of before.entries()) {
        const beforeRot = builder.body.parts[0]?.rotation ?? [];
        const afterRot = after[i]?.body.parts[0]?.rotation ?? [];
        expect(afterRot).toHaveLength(beforeRot.length);
        for (const [j, entry] of beforeRot.entries()) {
          expect(afterRot[j]).toBeCloseTo(entry, 1);
        }
      }
    }
    // Inner blocks fade out cleanly at the end of cycle 1 before cycle 2 starts.
    const cycle2Start = sceneAt(loopStart + cycleSeconds + 0.1);
    expect({
      fadedEnd: sceneAt(loopStart + cycleSeconds - 1.2).fadeOut,
      nextCycle: cycle2Start.cycle,
      nextFade: cycle2Start.fadeOut,
    }).toStrictEqual({ fadedEnd: 1, nextCycle: 1, nextFade: 0 });
  });

  it("keeps all three builders clear of the finished charts and rows in the still", () => {
    const { line, dial } = sceneAt(stillTime);
    expect([line, dial]).toStrictEqual([1, 1]);
    const orbs = spheres(stillTime);
    expect(orbs).toHaveLength(3);
    for (const { x, y, radius } of orbs) {
      expect(
        y + radius < 79 || x + radius < 111 || x - radius > 489
      ).toBeTruthy();
    }
  });
});

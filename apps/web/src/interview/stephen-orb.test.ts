import { durations } from "@grasp-os/ui/lib/tokens.values";
import { describe, expect, it } from "vite-plus/test";

import { orbMotion, orbParts, rgbOf } from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import { ratingScenes } from "./rating-faces.tsx";
import type { StephenRating } from "./rating-faces.tsx";
import { writingPose } from "./summary-orb.tsx";

const answer = durations.open / 1000;

const ratingAt = (value: StephenRating, time: number, reduced = false) => {
  const motion = orbMotion(answer);
  motion.nod();
  const { rig, frame, t } = motion.step(time, reduced);
  const parts = orbParts(rig, frame, t, rgbOf(orbColours[stephensPalette]));
  ratingScenes[value](parts, t, frame);
  const [head] = parts.parts;
  if (!head) {
    throw new Error("Missing rating portrait");
  }
  return { head, eyes: parts.fx };
};

describe("Stephen's rating faces", () => {
  it("keeps all five expressions legible without movement", () => {
    const sad = ratingAt(1, 0, true);
    const unsure = ratingAt(2, 0, true);
    const calm = ratingAt(3, 0, true);
    const happy = ratingAt(4, 0, true);
    const beaming = ratingAt(5, 0, true);
    expect(sad.head.y).toBeLessThan(calm.head.y);
    expect(sad.eyes.shift).toBeLessThan(calm.eyes.shift);
    expect(Math.abs(unsure.eyes.asym)).toBeGreaterThan(
      Math.abs(calm.eyes.asym)
    );
    expect(happy.eyes.bend).toBeGreaterThan(calm.eyes.bend);
    expect(beaming.eyes.bend).toBeGreaterThan(happy.eyes.bend);
  });

  it("hops higher for great than good, landing within one answer", () => {
    const peak = ratingAt(5, answer / 2);
    expect(peak.head.y).toBeGreaterThan(ratingAt(4, answer / 2).head.y);
    expect(ratingAt(5, answer).head.y).toBeCloseTo(ratingAt(3, answer).head.y);
    expect(ratingAt(5, answer / 2, true)).toStrictEqual(ratingAt(5, 0, true));
  });
});

describe("Stephen taking notes", () => {
  it("puts on his glasses before lifting the book, then looks up after writing", () => {
    const lifting = writingPose(answer / 2, false);
    expect(lifting.frames).toBeGreaterThan(lifting.book);
    const ready = writingPose(answer, false);
    expect(ready).toMatchObject({ frames: 1, book: 1, line: 0 });
    expect(writingPose(answer + 5, false).glance).toBeGreaterThan(ready.glance);
  });

  it("moves the pen across the page and back down to the next line", () => {
    const ready = writingPose(answer, false);
    const across = writingPose(answer + 1, false);
    const next = writingPose(answer + 1.5, false);
    expect(across.penX).toBeGreaterThan(ready.penX);
    expect(next.penX).toBeLessThan(across.penX);
    expect(next.penY).toBeGreaterThan(ready.penY);
  });

  it("opens straight to a still mid-stroke under reduced motion", () => {
    const still = writingPose(0, true);
    expect(still).toMatchObject({ frames: 1, book: 1 });
    expect(still.progress).toBeGreaterThan(0);
    expect(still.progress).toBeLessThan(1);
    expect(writingPose(5, true)).toStrictEqual(still);
  });
});

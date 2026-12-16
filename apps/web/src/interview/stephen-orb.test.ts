import { durations } from "@grasp-os/ui/lib/tokens.values";
import { describe, expect, it } from "vite-plus/test";

import { orbMotion, orbParts, rgbOf } from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import { ratingScenes } from "./rating-faces.tsx";
import type { StephenRating } from "./rating-faces.tsx";
import { writingPose } from "./summary-orb.tsx";

const answer = durations.open / 1000;

describe("Stephen in conversation", () => {
  it("lifts on stressed syllables and rests between phrases while still speaking", () => {
    const motion = orbMotion(answer);
    motion.setState("speak");
    motion.level(0);
    const quiet = motion.step(1, false);
    motion.level(0.35);
    const soft = motion.step(0.12, false);
    motion.level(1);
    const loud = motion.step(0.12, false);
    motion.level(0);
    const breath = motion.step(0.5, false);
    expect(soft.rig.gesture.lift).toBeGreaterThan(quiet.rig.gesture.lift);
    expect(loud.rig.gesture.lift).toBeGreaterThan(soft.rig.gesture.lift);
    expect(loud.rig.gesture.eye).toBeGreaterThan(soft.rig.gesture.eye);
    expect(breath.rig.gesture.eye).toBeCloseTo(quiet.rig.gesture.eye);
  });

  it("focuses on a voice, nods once as the phrase ends and settles in silence", () => {
    const motion = orbMotion(answer);
    motion.setState("listen");
    motion.level(0);
    const quiet = motion.step(1.27, false);
    expect(quiet.frame.acknowledge).toBe(0);
    motion.level(0.8);
    const listening = motion.step(0.2, false);
    expect(listening.rig.gesture.eye).toBeGreaterThan(quiet.rig.gesture.eye);
    expect(listening.rig.lift).toBeGreaterThan(quiet.rig.lift);
    motion.level(0);
    motion.step(0.2, false);
    const nod = motion.step(0.12, false);
    expect(nod.rig.gesture.pitch).toBeGreaterThan(listening.rig.gesture.pitch);
    const settled = motion.step(answer, false);
    expect(settled.rig.gesture.eye).toBeCloseTo(quiet.rig.gesture.eye);
  });

  it("retains the lean through a handover and uses a still pose with reduced motion", () => {
    const motion = orbMotion(answer);
    motion.setState("listen");
    motion.level(1);
    const listening = motion.step(1, false);
    motion.setState("think");
    motion.level(0);
    const handover = motion.step(0.016, false);
    expect(handover.frame.focus).toBeGreaterThan(listening.frame.focus * 0.7);
    expect(handover.frame.think).toBeGreaterThan(0);
    motion.setState("listen");
    motion.level(1);
    const loud = motion.step(1, true);
    motion.level(0);
    expect(motion.step(1, true).rig).toStrictEqual(loud.rig);
  });
});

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
    for (const { head } of [sad, unsure, calm, happy, beaming]) {
      expect(head.color).toStrictEqual(rgbOf(orbColours[stephensPalette]));
    }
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
  const start = 1.4;

  it("puts on his glasses before lifting the book, then looks up after writing", () => {
    const lifting = writingPose(answer / 2, false);
    expect(lifting.frames).toBeGreaterThan(lifting.book);
    expect(writingPose(0.6, false)).toMatchObject({ frames: 1, reach: 0 });
    const ready = writingPose(start, false);
    expect(ready).toMatchObject({ frames: 1, book: 1, reach: 1, line: 0 });
    expect(writingPose(start + 5, false).glance).toBeGreaterThan(ready.glance);
  });

  it("moves the pen across the page and back down to the next line", () => {
    const ready = writingPose(start, false);
    const across = writingPose(start + 1, false);
    const next = writingPose(start + 1.5, false);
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

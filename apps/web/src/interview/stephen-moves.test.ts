import { describe, expect, it } from "vite-plus/test";

import { letterAt } from "./letter.ts";
import { snapBeats } from "./snap.ts";
import {
  moveFor,
  standing,
  stephenGround,
  welcomeMove,
  greetingAt,
} from "./stephen-moves.ts";
import type { Move, Pose } from "./stephen-moves.ts";

// The two ways Stephen acts out, read as a film: the pose every 10 ms, from
// the place he leaves to the one he goes to, and what a person sees in it.

/** On the tray's edge, in the middle of a wide window. */
const perch = standing({
  id: "welcome",
  rect: { x: 640, y: 79, width: 160, height: 160 },
  size: 160,
});
/** On the stage under it, beside the transcript. */
const stage = standing({
  id: "talk",
  rect: { x: 415, y: 340, width: 234, height: 234 },
  size: 234,
});
const notes = standing({
  id: "summary",
  rect: { x: 250, y: 380, width: 112, height: 112 },
  size: 112,
});
const thanks = standing({
  id: "thanks",
  rect: { x: 640, y: 260, width: 160, height: 160 },
  size: 160,
});

const moved = (
  [was, pose]: [string, Pose],
  id: string,
  to: Pose,
  moving = false
): Move => {
  const move = moveFor({ id: was, pose, moving }, id, to);
  if (move === null) {
    throw new Error(`He stays where he is from ${was} to ${id}`);
  }
  return move;
};

/** Every 10 ms of `move`. */
const film = (move: Move, from: Pose, to: Pose) =>
  Array.from({ length: move.span / 10 + 1 }, (_, frame) => ({
    ms: frame * 10,
    ...move.at(from, to, frame * 10),
  }));
type Film = ReturnType<typeof film>;

const between = (shots: Film, from: number, to: number) =>
  shots.filter(({ ms }) => ms >= from && ms <= to);
/** Where his feet are, down the window. */
const feet = ({ ground, lift }: Pose) => ground - lift;
const highest = (shots: Film) => Math.min(...shots.map(feet));

describe("the welcome and the folded letter", () => {
  it("peeks over the edge and lands before the cloud grows, dropping in directly on a phone", () => {
    const desktop = film(welcomeMove(false), perch, perch);
    const peek = desktop.at(80);
    expect(peek?.lift).toBeLessThan(0);
    expect(peek?.lift).toBeGreaterThan(-perch.size * 0.69);
    expect(highest(desktop)).toBeCloseTo(perch.ground - 30, 0);
    for (const phone of [true, false]) {
      const move = welcomeMove(phone);
      const at = move.at(perch, perch, greetingAt(phone));
      expect(feet(at)).toBe(perch.ground);
      expect(at.contact.strength).toBe(1);
    }
    expect(welcomeMove(true).at(perch, perch, 320).lift).toBeGreaterThan(0);
  });

  it("pulls the fold free, tumbles twice and opens both leaves at the editor", () => {
    const pocket = { x: 580, y: 490 };
    const editor = { x: 532, y: 682 };
    const shot = (ms: number) => letterAt(ms, pocket, editor, false, 1440);
    expect(shot(480).out).toBeGreaterThan(shot(535).out);
    expect(shot(740).out).toBe(1);
    expect(shot(950).y).toBeLessThan(pocket.y);
    expect([740, 920, 1100, 1280].map((ms) => shot(ms).index)).toStrictEqual([
      0, 12, 0, 12,
    ]);
    expect([1460, 2090, 2530].map(shot)).toMatchObject(
      [0, 20, 39].map((index) => ({ ...editor, opening: true, index }))
    );
  });
});

describe("off the tray's edge, into the conversation", () => {
  const move = moved(["welcome", perch], "talk", stage);
  const shots = film(move, perch, stage);

  it("still jumps into the guide when the two places coincide", () => {
    const entrance = moved(["welcome", perch], "guide", perch);
    expect(highest(film(entrance, perch, perch))).toBeLessThan(perch.ground);
  });

  it("sinks first, with his feet on the edge", () => {
    const windUp = between(shots, 0, 200);
    expect(windUp.map(feet)).toStrictEqual(windUp.map(() => perch.ground));
    expect(Math.min(...windUp.map(({ stretch }) => stretch))).toBeCloseTo(0.9);
  });

  it("jumps up off it, and comes down onto the stage at his size there", () => {
    const up = perch.ground - highest(shots);
    expect(up).toBeGreaterThan(28);
    expect(up).toBeLessThan(48);
    const landed = between(shots, 870, 1120);
    expect(landed.map(feet)).toStrictEqual(landed.map(() => stage.ground));
    expect(shots.at(-1)).toMatchObject({
      ms: 1120,
      x: stage.x,
      size: stage.size,
      stretch: 1,
      smile: 0,
    });
  });

  it("leaves the edge and falls without a jerk: his speed never jumps from one frame to the next", () => {
    const flight = between(shots, 0, 870).map(feet);
    const speeds = flight
      .slice(1)
      .map((at, frame) => at - (flight[frame] ?? at));
    const changes = speeds
      .slice(1)
      .map((speed, frame) => Math.abs(speed - (speeds[frame] ?? speed)));
    // In px per 10 ms: a push-off and a fall take a tenth of a second to get going.
    expect(Math.max(...changes)).toBeLessThan(1);
  });

  it("goes a little to the side where the stage is right under him, so it reads as a jump", () => {
    const under = { ...stage, x: perch.x };
    const aside = film(moved(["welcome", perch], "guide", under), perch, under);
    const furthest = Math.max(...aside.map(({ x }) => Math.abs(x - perch.x)));
    expect(furthest).toBeGreaterThan(9);
    expect(furthest).toBeLessThan(15);
    expect(aside.at(-1)?.x).toBe(perch.x);
  });

  it("stays under the window's top, however little is over him", () => {
    const low = standing({
      id: "welcome",
      rect: { x: 100, y: 12, width: 112, height: 112 },
      size: 112,
    });
    const squeezed = film(moved(["welcome", low], "talk", stage), low, stage);
    const tops = squeezed.map(
      (pose) => feet(pose) - pose.size * stephenGround * pose.stretch
    );
    expect(Math.min(...tops)).toBeGreaterThan(0);
  });
});

describe("the summary agreed to, to his thanks", () => {
  const move = moved(["summary", notes], "thanks", thanks);
  const shots = film(move, notes, thanks);

  it("winds up, turns right round where he stands and gathers himself there", () => {
    const turns = between(shots, 0, 1100);
    expect(new Set(turns.map(({ x }) => x))).toStrictEqual(new Set([notes.x]));
    const yaws = between(shots, 0, 810).map(({ yaw }) => yaw);
    // Wound up the other way, then all the way round.
    expect(Math.min(...yaws)).toBeLessThan(-0.15);
    expect(Math.max(...yaws)).toBeGreaterThan(2 * Math.PI - 0.05);
    const gathered = between(shots, 1030, 1080);
    expect(gathered.map(({ yaw }) => yaw)).toStrictEqual(gathered.map(() => 0));
    expect(Math.max(...gathered.map(({ stretch }) => stretch))).toBeCloseTo(
      0.84
    );
  });

  it("then jumps and settles with a neutral expression", () => {
    expect(move.span).toBe(2100);
    const over = Math.min(notes.ground, thanks.ground) - highest(shots);
    expect(over).toBeGreaterThan(56);
    expect(over).toBeLessThan(84);
    expect(
      between(shots, 1400, 2100).every(({ smile }) => smile === 0)
    ).toBeTruthy();
    expect(shots.at(-1)).toMatchObject({
      x: thanks.x,
      ground: thanks.ground,
      lift: 0,
      size: thanks.size,
      stretch: 1,
      yaw: 0,
      smile: 0,
    });
  });

  it("goes on from the very pose he is in when cut off in his turn, to the nearest way he faces ahead", () => {
    const turning = move.at(notes, thanks, 450);
    const on = moved(["summary", turning], "talk", stage, true);
    expect(on.span).toBeLessThan(500);
    const first = on.at(turning, stage, 0);
    expect([first.x, feet(first), first.stretch]).toStrictEqual([
      turning.x,
      feet(turning),
      turning.stretch,
    ]);
    expect(Math.cos(first.yaw)).toBeCloseTo(Math.cos(turning.yaw));
    expect(Math.abs(first.yaw)).toBeLessThanOrEqual(Math.PI);
    expect(on.at(turning, stage, on.span)).toMatchObject({ yaw: 0, roll: 0 });
  });
});

describe("from the guide to the conversation", () => {
  it("stays where he is as the guide hands him to the conversation", () => {
    expect(
      moveFor({ id: "guide", pose: stage, moving: false }, "talk", stage)
    ).toBeNull();
  });
});

describe("the snap of his fingers", () => {
  it("draws himself in, springs up on the snap, and stands in the summary as he did", () => {
    const move = moved(["summary", notes], "snap", notes);
    const shots = film(move, notes, notes);
    const before = between(shots, 0, snapBeats.snap);
    expect(before.map(feet)).toStrictEqual(before.map(() => notes.ground));
    expect(Math.min(...before.map(({ stretch }) => stretch))).toBeLessThan(0.9);
    const after = between(shots, snapBeats.snap, move.span);
    expect(highest(after)).toBeLessThan(notes.ground - notes.size * 0.1);
    expect(shots.at(-1)).toMatchObject({ ...notes, gazeX: -1, gazeY: 0.7 });
    expect(
      moveFor({ id: "snap", pose: notes, moving: false }, "summary", notes)
    ).toBeNull();
  });
});

describe("the jump to the summary", () => {
  it("glides down to the right beside the summary in his own time, in one sweep, even if redirected mid-flight", () => {
    const destination = standing({
      id: "summary",
      rect: { x: 1300, y: 770, width: 108, height: 108 },
      size: 108,
    });
    for (const moving of [false, true]) {
      const move = moved(["talk", stage], "summary", destination, moving);
      expect(move.span).toBeGreaterThanOrEqual(1200);
      const way = Array.from({ length: 61 }, (_, frame) =>
        move.at(stage, destination, (move.span * frame) / 60)
      );
      // Never back, and never a leap: no frame takes more than a tenth of the way.
      const steps = way
        .slice(1)
        .map(({ x }, frame) => x - (way[frame]?.x ?? 0));
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...steps)).toBeLessThan((destination.x - stage.x) / 10);
      expect(move.at(stage, destination, move.span)).toMatchObject({
        x: destination.x,
        ground: destination.ground,
      });
    }
  });
});

import {
  ease,
  mix,
  orbMotion,
  orbParts,
  pose,
  rgbOf,
} from "../../agents/orb/engine.ts";
import type { Part, Parts } from "../../agents/orb/engine.ts";
import { orbColours } from "../../agents/orb/palette.ts";

/** Intro split + frame arrival (plays once), then loops endlessly across two crafting cycles. */
export const loopStart = 5.4;
export const cycleSeconds = 11;
export const loopSpan = cycleSeconds * 2;
export const loopSeconds = loopStart + loopSpan;
export const stillTime = 13.1;

export const advanceTime = (elapsed: number): number =>
  elapsed < loopStart
    ? elapsed
    : loopStart + ((elapsed - loopStart) % loopSpan);

interface Point {
  x: number;
  y: number;
}

const centre = { x: 300, y: 200 };
const idle = orbMotion(0.3).step(0, true).frame;
const jade = rgbOf(orbColours.evergreen);
const turn = Math.PI * 2;

const homeTop: Point = { x: 142, y: 61 };
const homeLeft: Point = { x: 91, y: 236 };
const homeRight: Point = { x: 509, y: 236 };

// The pen and the chart share a curve. Its gentler bends let the Orb lead
// with its eyes without having to bob up and down over every point.
const heights = [196, 184, 188, 168, 177, 175, 154, 160, 146];
export const chartPoint = (share: number): Point => {
  const index = share * (heights.length - 1);
  const from = Math.floor(index);
  const y = heights[from] ?? 0;
  return {
    x: 144 + 174 * share,
    y: mix(y, heights[from + 1] ?? y, ease(from, from + 1, index)),
  };
};

export const dialPoint = (share: number, radius: number): Point => {
  const angle = -Math.PI / 2 + share * Math.PI * 1.55;
  return {
    x: 410 + radius * Math.cos(angle),
    y: 175 + radius * Math.sin(angle),
  };
};

// Cycle 2 draws a smooth horizontal rhythm across three cards and a bar track.
export const kanbanPoint = (share: number): Point => ({
  x: mix(148, 316, share),
  y: 172 - 14 * Math.sin(share * Math.PI * 1.5),
});

export const barsPoint = (share: number): Point => ({
  x: mix(364, 456, share),
  y: mix(194, 148, share),
});

const arc = (
  from: Point,
  to: Point,
  progress: number,
  dx = 0,
  dy = 0
): Point => {
  const bow = 4 * progress * (1 - progress);
  return {
    x: mix(from.x, to.x, progress) + dx * bow,
    y: mix(from.y, to.y, progress) + dy * bow,
  };
};

// Each 11s crafting cycle builds a set of blocks, holds briefly, then fades
// the blocks out while all three builders glide smoothly back to start the next set.
const cyclePaths = (
  u: number,
  cycle: 0 | 1,
  leftTip: Point,
  rightTip: Point
): [Point, Point, Point] => {
  const header = ease(0.05, 3.2, u);
  const rows = ease(4.84, 6.54, u);
  const reset = ease(8.5, 10.85, u);

  const topOut = arc(homeTop, { x: 470, y: 61 }, header, 0, -19);
  const topHold = arc(topOut, { x: 300, y: 48 }, ease(3.85, 6.7, u), 0, -13);
  const top = arc(topHold, homeTop, reset, -24, -14);

  const leftBuild = arc(
    homeLeft,
    { x: leftTip.x - 14, y: leftTip.y * 0.48 + (cycle === 0 ? 36 : 46) },
    ease(0.05, 1.32, u),
    -18,
    -6
  );
  const leftRows = arc(
    leftBuild,
    { x: 84 - 7 * Math.sin(Math.PI * rows), y: 239 + 53 * rows },
    ease(3.56, 5.56, u),
    0,
    33
  );
  const left = arc(leftRows, homeLeft, reset, -14, -18);

  const rightBuild = arc(
    homeRight,
    cycle === 0 ? rightTip : { x: rightTip.x + 42, y: rightTip.y - 8 },
    ease(0.25, 1.72, u),
    28,
    -34
  );
  const rightRows = arc(
    rightBuild,
    { x: 516 + 7 * Math.sin(Math.PI * rows), y: 235 + 57 * rows },
    ease(3.99, 5.72, u),
    0,
    27
  );
  const right = arc(rightRows, homeRight, reset, 16, -22);

  return [top, left, right];
};

export interface Builder extends Point {
  radius: number;
  body: Parts;
}

const blinkAt = (t: number, start: number) =>
  ease(start, start + 0.11, t) - ease(start + 0.11, start + 0.26, t);

// Keep the kit's actual blended surface until both buds clear it. From
// there each sphere gets its own stamp, starting at its exact split pose,
// and stays out continuously crafting across every loop cycle.
const fly = (
  part: Part,
  origin: Builder,
  target: Point,
  i: number,
  t: number,
  u: number,
  loopPhase: number
): Builder => {
  const { radius, body } = origin;
  const start = {
    x: origin.x + part.x * radius * body.sx,
    y: origin.y - part.y * radius * body.sy,
  };
  const travel = ease(3.35, loopStart, t);
  const at = arc(start, target, travel, i === 0 ? 28 : 0, i === 0 ? -30 : 34);
  // Integer multiples of 2*pi across loopSpan keep drift positions C1-smooth at the seam.
  const drift = loopPhase * 6 + i * 2.2;
  const gaze = ease(3.35, 4.65, t);
  const frame = {
    ...idle,
    blink:
      blinkAt(u, 0.2 + i * 0.46) +
      blinkAt(u, 6.5 + i * 0.41) +
      blinkAt(t, 0.85 + i * 0.12) * (t < loopStart ? 1 : 0),
    yaw:
      0.19 +
      (i === 0
        ? 0.29 - 0.57 * ease(1.3, 3.8, u) + 0.57 * ease(8.6, 10.8, u)
        : (300 - at.x) * 0.002),
    pitch:
      0.19 +
      (200 - at.y) * 0.0025 +
      (i === 1 ? 0.26 * (ease(0.6, 1.2, u) - ease(3.5, 4.1, u)) : 0),
  };
  const rig = pose(loopPhase * 3, frame);
  const single = orbParts(rig, frame, loopPhase * 4, part.color);
  const [face] = single.parts;
  if (face) {
    face.y = 0;
    face.rotation = face.rotation.map((value, j) =>
      mix(part.rotation[j] ?? value, value, gaze)
    );
  }
  single.sx = mix(body.sx, single.sx, gaze);
  single.sy = mix(body.sy, single.sy, gaze);
  return {
    x: at.x + travel * 2 * Math.cos(drift),
    y: at.y + travel * 3 * Math.sin(drift),
    radius: mix(radius * part.r, i === 0 ? 24 : 18, travel),
    body: single,
  };
};

export const sceneAt = (rawTime: number) => {
  const t = advanceTime(rawTime);
  const inLoop = t >= loopStart;
  const loopOffset = inLoop ? t - loopStart : 0;
  const cycle: 0 | 1 = loopOffset >= cycleSeconds ? 1 : 0;
  const u = inLoop ? loopOffset - cycle * cycleSeconds : 0;
  const loopPhase = (loopOffset / loopSpan) * turn;

  const line = inLoop ? ease(1.22, 3.58, u) : 0;
  const dial = inLoop ? ease(1.72, 4, u) : 0;
  const fadeOut = inLoop ? ease(8.3, 9.6, u) : 0;
  const split = ease(0.9, 3.35, t);

  const frame = {
    ...idle,
    agents: 2,
    split,
    lid: 0,
    yaw:
      0.19 -
      0.33 * ease(0.45, 1.3, t) +
      0.62 * ease(1.5, 2.45, t) -
      0.29 * ease(2.55, 3.35, t),
    pitch: 0.19,
  };
  const rig = pose(Math.sin(inLoop ? loopPhase * 3 : (t * Math.PI) / 3), frame);
  const origin = {
    ...centre,
    y: centre.y - 9 + 4 * Math.sin(inLoop ? loopPhase * 3 : (t * Math.PI) / 3),
    radius: 58 - 9 * split,
    body: orbParts(rig, frame, inLoop ? loopPhase * 4 : t, jade),
  };
  // The buds dip to meet their own shadows just before they leave.
  for (const bud of origin.body.parts.slice(1)) {
    bud.y = mix(bud.y, -0.67, ease(0.78, 1, split));
  }

  const leftTip = cycle === 0 ? chartPoint(line) : kanbanPoint(line);
  const rightTip = cycle === 0 ? dialPoint(dial, 58) : barsPoint(dial);
  const targets: readonly [Point, Point, Point] = inLoop
    ? cyclePaths(u, cycle, leftTip, rightTip)
    : [homeTop, homeLeft, homeRight];

  const builders =
    split === 1
      ? origin.body.parts.map((part, i) =>
          fly(part, origin, targets[i] ?? centre, i, t, u, loopPhase)
        )
      : [origin];
  return { builders, cycle, fadeOut, line, dial, t, u };
};

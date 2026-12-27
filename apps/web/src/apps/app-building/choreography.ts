/** From 0 to 1 between two moments, softly at both ends. */
export const ease = (from: number, to: number, at: number): number => {
  const u = Math.max(0, Math.min(1, (at - from) / (to - from)));
  return u * u * (3 - 2 * u);
};
export const mix = (from: number, to: number, share: number): number =>
  from + (to - from) * share;

/** Two come out from behind Stephen, and the frame arrives (plays once), then loops endlessly across two crafting cycles. */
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
const turn = Math.PI * 2;

const homeTop: Point = { x: 142, y: 61 };
const homeLeft: Point = { x: 91, y: 236 };
const homeRight: Point = { x: 509, y: 236 };

// The pen and the chart share a curve. Its gentler bends let whoever
// draws it glide along without having to bob up and down over every point.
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

/** One of the three heads: Stephen, and the two who help him. */
export interface Builder extends Point {
  radius: number;
  /** How far it leans, in radians. */
  tilt: number;
}

/** How large each is at work: Stephen, and the two. */
const sizes: readonly number[] = [27, 22, 22];
/** How large they are in the middle, before they go to work. */
const GREETS = 58;
const GATHERED = 40;
const HELPER = 30;

/** How large each is at most, before they are at work and from then on. */
export const largest = (elapsed: number): readonly number[] =>
  elapsed < loopStart ? [GREETS, HELPER, HELPER] : sizes;

/** Where one is as `split` goes from 0 to 1: Stephen makes room, and the two come out from behind him. */
const together = (i: number, split: number, sway: number): Builder => {
  const y = centre.y - 9 + 4 * sway;
  if (i === 0) {
    return {
      x: centre.x,
      y: y - 12 * split,
      radius: mix(GREETS, GATHERED, split),
      tilt: 0,
    };
  }
  const side = i === 1 ? -1 : 1;
  return {
    x: centre.x + side * 86 * split,
    y: y + 10 - 26 * 4 * split * (1 - split) + 8 * split,
    radius: mix(HELPER * 0.7, HELPER, split),
    tilt: side * 0.5 * split * (1 - split),
  };
};

// From where they stand together each goes to its own place, and from there
// they are at work across every loop.
const fly = (
  origin: Builder,
  target: Point,
  i: number,
  t: number,
  u: number,
  loopPhase: number
): Builder => {
  const travel = ease(3.35, loopStart, t);
  const at = arc(origin, target, travel, i === 0 ? 28 : 0, i === 0 ? -30 : 34);
  // Integer multiples of 2*pi across loopSpan keep drift positions C1-smooth at the seam.
  const drift = loopPhase * 6 + i * 2.2;
  // Stephen leans the way he goes, the two towards what they make.
  const lean =
    i === 0
      ? 0.12 *
        (ease(0.05, 1.2, u) -
          2 * ease(2.6, 4.4, u) +
          ease(5.9, 7, u) -
          ease(8.5, 9.4, u) +
          ease(9.9, 10.85, u))
      : (300 - at.x) * 0.0007;
  return {
    x: at.x + travel * 2 * Math.cos(drift),
    y: at.y + travel * 3 * Math.sin(drift),
    radius: mix(origin.radius, sizes[i] ?? origin.radius, travel),
    tilt: origin.tilt + travel * lean,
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
  const sway = Math.sin(inLoop ? 0 : (t * Math.PI) / 3);

  const leftTip = cycle === 0 ? chartPoint(line) : kanbanPoint(line);
  const rightTip = cycle === 0 ? dialPoint(dial, 58) : barsPoint(dial);
  const targets: readonly [Point, Point, Point] = inLoop
    ? cyclePaths(u, cycle, leftTip, rightTip)
    : [homeTop, homeLeft, homeRight];
  const builders = targets.map((target, i) =>
    fly(together(i, split, sway), target, i, t, u, loopPhase)
  );
  /** The two are still behind him. */
  const hidden = split === 0;
  return { builders, hidden, cycle, fadeOut, line, dial, t, u };
};

import { nth } from "./numbers.ts";

// Keeps the page smooth where the computer cannot keep up, before frames are
// missed where it can tell. Two steps, each a little less work: drawn a little
// coarser when the graphics card is behind, and each Soul every other frame
// when the page's own thread is. It only ever goes down while Souls are in
// view, so nothing flips back and forth; it starts afresh once they have all
// left.
//
// Without a graphics card the browser works every picture out itself, and the
// page waits for each: a press can take seconds. Where so few frames come that
// it is no movement any more, and it isn't over in a moment, Souls stand still
// for a while.

/** So many gaps between frames are looked at together, or as many as come in `SPAN_MS`: `FEWEST` at least. */
const SPAN = 45;
const SPAN_MS = 1500;
const FEWEST = 6;
/** The longest a screen takes for a frame: what takes longer is late, however regular. */
const SCREEN_MS = 34;
/** Frames further apart than this are no movement any more, once so many spans in a row say so. */
const STUCK_MS = 120;
const STUCK_SPANS = 2;
/** How long Souls stand still then, until it is tried again. */
const STILL_MS = 600_000;
/** A gap this long is a pause, such as a hidden tab's, unless another follows it. */
const PAUSE_MS = 250;
const COARSER = [1, 0.85, 0.7];

let passed = 0;
let last = 0;
let paused = false;
/** Spans in a row that were no movement. */
let stuck = 0;
let late = 0;
let level = 0;
let refresh = 0;
let work = 0;
let gaps: number[] = [];

/** How much less is drawn where the computer can't keep up. */
export const pace = { half: false, quality: 1, still: false };

const heard = new Set<(still: boolean) => void>();
/** Tells when Souls are to stand still here, and when they may move again. */
export const onStill = (hear: (still: boolean) => void): void => {
  heard.add(hear);
};
const stand = (still: boolean) => {
  pace.still = still;
  for (const hear of heard) {
    hear(still);
  }
};

/** Adds to what the Souls take of the page's own thread this frame. */
export const spend = (milliseconds: number): void => {
  work += milliseconds;
};

const count = () => {
  passed = 0;
  late = 0;
  work = 0;
  gaps = [];
};

export const afresh = (): void => {
  count();
  level = 0;
  last = 0;
  stuck = 0;
  pace.half = false;
  pace.quality = 1;
};

/** Told once a frame, with when it began. */
export const frame = (now: number): void => {
  if (document.hidden) {
    // Whatever frames come here say nothing of the computer.
    count();
    last = 0;
    stuck = 0;
    return;
  }
  const gap = last === 0 ? 0 : now - last;
  last = now;
  const long = gap > PAUSE_MS;
  const pause = long && !paused;
  paused = long;
  if (gap === 0 || pause) {
    return;
  }
  gaps.push(gap);
  passed += gap;
  if (refresh > 0 && gap > refresh * 1.6) {
    late += 1;
  }
  const many = gaps.length;
  if (many < SPAN && (many < FEWEST || passed < SPAN_MS)) {
    return;
  }
  // The middle of the shortest half of them.
  const usual = nth(
    gaps.toSorted((a, b) => a - b),
    Math.floor(many / 4)
  );
  stuck = usual > STUCK_MS ? stuck + 1 : 0;
  if (stuck === STUCK_SPANS) {
    afresh();
    stand(true);
    setTimeout(stand, STILL_MS, false);
    return;
  }
  // The screen's own rhythm: the shortest that has been.
  refresh = Math.min(refresh > 0 ? refresh : SCREEN_MS, usual);
  const busy = work / many;
  const behind = late > many * 0.08;
  if (!pace.half && busy > refresh * (behind ? 0.3 : 0.5)) {
    pace.half = true;
  } else if (behind && busy < refresh * 0.3 && level < COARSER.length - 1) {
    level += 1;
    pace.quality = nth(COARSER, level);
  }
  count();
};

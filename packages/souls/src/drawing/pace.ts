import { nth } from "./numbers.ts";

// Keeps the page smooth where the computer cannot keep up, before frames are
// missed where it can tell. Two steps, each a little less work: drawn a little
// coarser when the graphics card is behind, and each Soul every other frame
// when the page's own thread is. It only ever goes down while Souls are in
// view, so nothing flips back and forth; it starts afresh once they have all
// left.

/** So many frames are looked at together. */
const SPAN = 45;
/** The middle of the shortest half of them. */
const USUAL = 11;
const COARSER = [1, 0.85, 0.7];

let frames = 0;
let last = 0;
let late = 0;
let level = 0;
let refresh = 0;
let work = 0;
let gaps: number[] = [];

/** How much less is drawn where the computer can't keep up. */
export const pace = { half: false, quality: 1 };

/** Adds to what the Souls take of the page's own thread this frame. */
export const spend = (milliseconds: number): void => {
  work += milliseconds;
};

const count = () => {
  frames = 0;
  late = 0;
  work = 0;
  gaps = [];
};

export const afresh = (): void => {
  count();
  level = 0;
  last = 0;
  pace.half = false;
  pace.quality = 1;
};

/** Told once a frame, with when it began. */
export const frame = (now: number): void => {
  const gap = now - last;
  last = now;
  if (gap === now || gap > 250) {
    return;
  }
  // The screen's own rhythm: the middle of the shortest frames there have been.
  gaps.push(gap);
  frames += 1;
  if (refresh > 0 && gap > refresh * 1.6) {
    late += 1;
  }
  if (frames < SPAN) {
    return;
  }
  const usual = nth(
    gaps.toSorted((a, b) => a - b),
    USUAL
  );
  refresh = refresh > 0 ? Math.min(refresh, usual) : usual;
  const busy = work / frames;
  const behind = late > SPAN * 0.08;
  if (!pace.half && busy > refresh * (behind ? 0.3 : 0.5)) {
    pace.half = true;
  } else if (behind && busy < refresh * 0.3 && level < COARSER.length - 1) {
    level += 1;
    pace.quality = nth(COARSER, level);
  }
  count();
};

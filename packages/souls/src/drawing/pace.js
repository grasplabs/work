// Keeps the page smooth where the computer cannot keep up, before frames are missed where it can tell.
// Two steps, each a little less work: drawn a little coarser when the graphics card is behind, and
// each Soul every other frame when the page's own thread is. It only ever goes down while Souls are in
// view, so nothing flips back and forth; it starts afresh once they have all left.
const SPAN = 45;
const COARSER = [1, 0.85, 0.7];
let frames = 0,
  last = 0,
  late = 0,
  level = 0,
  refresh = 0,
  work = 0,
  gaps = [];
export const pace = { half: false, quality: 1 };
/** Adds to what the Souls take of the page's own thread this frame. */
export const spend = (ms) => {
  work += ms;
};
export function afresh() {
  level = 0;
  last = 0;
  frames = late = work = 0;
  gaps = [];
  pace.half = false;
  pace.quality = 1;
}
/** Told once a frame, with when it began. */
export function frame(now) {
  const gap = now - last;
  last = now;
  if (gap === now || gap > 250) {
    return;
  }
  // The screen's own rhythm: the middle of the shortest frames there have been.
  gaps.push(gap);
  frames++;
  if (refresh && gap > refresh * 1.6) {
    late++;
  }
  if (frames < SPAN) {
    return;
  }
  gaps.sort((a, b) => a - b);
  const usual = gaps[SPAN >> 2];
  refresh = refresh ? Math.min(refresh, usual) : usual;
  const busy = work / frames;
  const behind = late > SPAN * 0.08;
  if (!pace.half && busy > refresh * (behind ? 0.3 : 0.5)) {
    pace.half = true;
  } else if (behind && busy < refresh * 0.3 && level < COARSER.length - 1) {
    pace.quality = COARSER[++level];
  }
  frames = late = work = 0;
  gaps = [];
}

import { nothing } from "@grasp-os/ui/lib/utils";

// How Stephen comes to his place on the edge of a card: he peeks over it,
// jumps up, says hello and hops to where he stays, beside his words. Only his
// way there is here; the head itself is any Soul's (souls/soul-head.tsx).

const { max, min, sqrt } = Math;

/** When he lands beside his words, when he stands still there, and how long he talks, in ms. */
const LANDS = 1400;
const SETTLED = 2100;
const SAYS = 600;
/** A keyframe so often, in ms. */
const STEP = 1000 / 60;

const clamp = (value: number) => max(0, min(1, value));
const ease = (from: number, to: number, t: number) => {
  const u = clamp((t - from) / (to - from));
  return u * u * (3 - 2 * u);
};
const arc = (u: number) => 4 * u * (1 - u);

/** Where he is at `t` ms, from his place, on the foot he stands on. */
const poseAt = (t: number): string => {
  const pulse = (start: number, peak: number, end: number) =>
    ease(start, peak, t) - ease(peak, end, t);
  // He peeks, holds the reader's gaze, then ducks a little to push off.
  const peek = ease(100, 350, t);
  const duck = pulse(405, 500, 575);
  const first = clamp((t - 500) / 280);
  const hello = pulse(785, 900, 1040);
  const crouch = pulse(995, 1090, 1150);
  const second = clamp((t - 1090) / (LANDS - 1090));
  const squash = 0.16 * pulse(780, 835, 920) + 0.13 * pulse(LANDS, 1460, 1550);
  const spring = 0.06 * pulse(835, 920, 1000) + 0.04 * pulse(1460, 1550, 1640);
  const stretch =
    1 + 0.09 * (arc(first) + arc(second)) - squash + spring - 0.11 * crouch;
  const x = -34 - 6 * peek - 19 * first + 59 * second;
  // Under 0 he is behind the edge.
  const lift =
    (-42 + 26 * peek - 5 * duck) * (1 - first) +
    26 * arc(first) +
    24 * arc(second);
  const tilt = -0.29 * (peek - first) + 0.14 * hello + 0.2 * arc(second);
  return `translate(${x.toFixed(2)}px, ${(-lift).toFixed(2)}px) rotate(${tilt.toFixed(4)}rad) scale(${(1 / sqrt(stretch)).toFixed(4)}, ${stretch.toFixed(4)})`;
};
const way: Keyframe[] = Array.from(
  { length: Math.round(SETTLED / STEP) + 1 },
  (_, i) => ({ transform: poseAt(i * STEP) })
);

/** Plays it once on `him`, and says his words, `say` told how many are out. `still`, he is there and has said them. */
export const perform = (
  him: HTMLElement,
  still: boolean,
  words: number,
  say: (count: number) => void
): (() => void) => {
  if (still) {
    say(words);
    return nothing;
  }
  say(0);
  const comes = him.animate(way, { duration: SETTLED });
  const timers = Array.from({ length: words }, (_, i) =>
    setTimeout(say, LANDS + (SAYS * i) / words, i + 1)
  );
  return () => {
    comes.cancel();
    for (const timer of timers) {
      clearTimeout(timer);
    }
  };
};

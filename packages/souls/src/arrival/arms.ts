// What arms do in an entrance, besides waving and clasping (drawing/arm.ts).
import { held } from "../drawing/arm.ts";
import type { Gesture } from "../drawing/arm.ts";
import { rise } from "../drawing/ease.ts";
import { mix, nth } from "../drawing/numbers.ts";

const { max, min, sin } = Math;
const ease = (t: number): number => rise(0, 1, t);

/** Thrown out, a hand open. */
export const fling = held(120, 330, 420, [0, -6, 4, 26, -16, 1, 0, 0.95, 1.06]);
/** Out a little, to weigh against the other. */
export const counter = held(
  330,
  1500,
  620,
  [-1, 0, 42, -40, -10, 0.3, 0.26, 0.45, 1]
);
export const droop = held(
  700,
  1900,
  800,
  [-5, 9, 73, -20, 4, 0.02, 0.55, 0.15, 1.02]
);

/**
 * One gesture in five: the hand comes up beside the shoulder, the elbow goes, the forearm unrolls over
 * the top, the hand drags and then flicks open at 600, and what it shows is held for `hold` ms more.
 * It stays outside the body all the way, and comes home low, elbow first.
 */
export const present =
  (hold: number): Gesture =>
  (ms, base, { reach, bounce, pace, time }) => {
    const at = ms / pace;
    const t = at - min(hold / pace, max(0, at - 1450));
    if (t >= 2010) {
      return [];
    }
    const k = min(1, max(0, (reach - 0.5) / 0.45));
    const load = ease(t / 285);
    const elbow = ease((t - 205) / 345);
    const unroll = ease((t - 262) / 345);
    const drag = ease((t - 250) / 170) - ease((t - 455) / 190);
    const flick = ease((t - 470) / 185);
    const over = ease((t - 560) / 130) - ease((t - 690) / 330);
    const home = ease((t - 1450) / 430);
    const late = ease((t - 1530) / 470);
    const last = ease((t - 1620) / 420);
    const live = flick * (1 - home);
    const slow = sin(time * 1.7);
    const goal = [
      -2 + 6 * elbow,
      -5 * load - 7 * elbow,
      mix(mix(66, 58, k), mix(33, 5, k), elbow) -
        5 * over * bounce +
        live * (1.6 * slow + 1.1 * sin(time * 2.9 + 1)),
      mix(mix(112, 126, k), mix(58, 28, k), unroll) -
        9 * over * bounce +
        live * 2.4 * sin(time * 1.7 - 0.7),
      -26 -
        34 * drag +
        (32 + mix(2, 8, k)) * flick +
        17 * over +
        live * 4.5 * sin(time * 1.7 - 1.5),
      0.1 + mix(0.6, 0.86, k) * flick + live * 0.05 * slow,
      0.62 * load - 0.6 * flick,
      0.2 + 0.42 * flick,
      1 - 0.03 * load + 0.03 * elbow + 0.05 * over * (0.4 + bounce),
    ];
    const goes = [load, load, load, ease((t - 20) / 285)];
    const leaves = [home, home, home, late];
    return goal.map((to, i) => {
      const from = nth(base, i);
      const go = goes[i] ?? ease((t - 45) / 265);
      return from + (to - from) * go * (1 - (leaves[i] ?? last));
    });
  };

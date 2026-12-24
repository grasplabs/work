// What a Soul does as it comes in: each act a small function of its own time that adds its share to
// how it stands, so that acts overlap. Its body decides how it arrives, its character what it does next.
import { bell, hold, rise } from "../drawing/ease.ts";
import type { Pose } from "../drawing/figure.ts";

const { exp, max, min, sin } = Math;

/** How it stands while it comes in, and what that does to the stage. */
export interface Coming extends Pose {
  gazeY: number;
  /** How high its coat stands up. */
  crest: number;
  /** It comes up from behind the stage's edge. */
  under: boolean;
  /** How light the dust in the air is. */
  light: number;
  /** How long ago it came down on the floor, in seconds. */
  ring: number;
  /** How much of a trail it leaves. */
  trail: number;
}
/** How this Soul does it. */
export interface Ways {
  bounce: number;
  size: number;
  beat: number;
  /** When its hand opens as it points. */
  flick: number;
  /** How far it is to beyond the stage's edges. */
  left: number;
  right: number;
}
export type Act = (p: Coming, t: number, ways: Ways) => void;

/** Rings out from 0, `f` fast, gone the sooner the larger `d`. */
const ring = (t: number, f: number, d: number): number =>
  t <= 0 ? 0 : rise(0, 0.09, t) * exp(-d * t) * sin(f * t);
/** The same, over by `end`. */
const spring = (t: number, f: number, d: number, end: number): number =>
  t <= 0 || t >= end
    ? 0
    : hold(t, 0, 0.065, end * 0.68, end) * exp(-d * t) * sin(f * t);
const energy = ({ bounce }: Ways): number =>
  0.65 + 0.5 * min(1, max(0, bounce - 0.3));
const lids = (p: Coming, by: number) => {
  p.openL *= by;
  p.openR *= by;
};

/** A drop of light falls, bounces once, gathers itself and springs up as a figure. */
export const drop: Act = (p, t, { bounce }) => {
  const land = 0.95;
  const touch = land + 0.085;
  const two = touch + 0.54;
  const up = two + 0.25;
  if (t < land) {
    p.y -= 640 * (1 - (max(0, t - 0.23) / 0.72) ** 2);
  } else if (t > touch && t < two) {
    const u = (t - touch) / 0.54;
    p.y -= 128 * bounce * 4 * u * (1 - u);
  }
  const fall = hold(t, 0.3, land - 0.04, land - 0.01, land + 0.06);
  const flat =
    0.36 * bell(t - land - 0.045, 0.05) +
    0.34 * hold(t, two, two + 0.1, up - 0.03, up + 0.09);
  p.sy *= 1 + 0.34 * fall - flat;
  p.sx *= 1 - 0.17 * fall + flat * 0.9;
  p.ball = 1 - rise(up, up + 0.42, t);
  const s = ring(t - up - 0.12, 10.5, 4.6) * bounce;
  p.sy *= 1 + 0.17 * s;
  p.sx *= 1 - 0.09 * s;
  p.y -= 46 * max(0, ring(t - up - 0.02, 6.2, 5));
  p.crest += hold(t, up, up + 0.2, up + 0.5, up + 1.2);
  p.light = 0.16 + 0.12 * rise(0.2, land, t) + 0.72 * rise(land, 1.3, t);
  p.ring = t - land;
  p.trail = 0.8 * hold(t, 0.35, 0.8, 0.93, 1.12);
};
/** Eyes shut, one opens, looks about, then the other: there you are. */
export const wake: Act = (p, t) => {
  const blink = 1 - bell(t - 1.95, 0.06);
  p.openL *=
    rise(0.5, 0.68, t) * (1 - 0.35 * hold(t, 0.6, 0.7, 1.12, 1.25)) * blink;
  p.openR *= rise(1.2, 1.33, t) * blink;
  p.lookY -= 0.16 * hold(t, 0, 0.3, 0.4, 1.3);
  p.gazeX +=
    -0.95 * hold(t, 0.72, 0.8, 0.94, 1) + 0.9 * hold(t, 0.96, 1.03, 1.15, 1.22);
  p.lookX +=
    -0.13 * hold(t, 0.74, 0.9, 0.95, 1.05) + 0.12 * hold(t, 1, 1.1, 1.16, 1.3);
  p.roll +=
    0.05 * hold(t, 0.5, 0.7, 1.2, 1.4) - 0.13 * hold(t, 1.42, 1.62, 2.1, 2.5);
  const take = ring(t - 1.28, 13, 6);
  p.sy *= 1 + 0.045 * take;
  p.sx *= 1 - 0.03 * take;
  p.crest += 0.7 * hold(t, 1.25, 1.34, 1.5, 2);
};
/** Eyes to the place first, then the body coils away from it, then all of it goes there at once. */
export const present: Act = (p, t, { size, flick }) => {
  const k = 0.45 + 0.55 * size;
  const hit = t - flick;
  const coil = hold(t, 0.03, flick * 0.5, flick * 0.5, flick * 0.98);
  const go = hold(t, flick * 0.42, flick + 0.06, flick + 1.7, flick + 2.6);
  const shake = ring(hit + 0.05, 11, 5.5);
  p.gazeX -= 0.8 * hold(t, 0, 0.09, flick + 0.45, flick + 0.6);
  p.lookX -= 0.7 * hold(t, 0.07, 0.32, flick + 0.55, flick + 0.98);
  p.lookY += 0.1 * coil - 0.03 * go - 0.1 * bell(hit - 1.15, 0.16);
  p.roll -= 0.05 * coil - 0.075 * go;
  p.bank += k * (0.034 * coil - 0.04 * go);
  p.x += k * (9 * coil - 13 * go);
  p.lean += k * (0.012 * coil - 0.024 * go);
  p.sy *= 1 - 0.045 * k * coil + 0.038 * k * shake;
  p.sx *= 1 + 0.028 * k * coil - 0.02 * k * shake;
  lids(p, 1 - bell(hit - 0.72, 0.065));
};
/** Eyes down for a moment, then back up at you. */
export const bashful: Act = (p, t) => {
  const n = hold(t, 0, 0.24, 0.62, 0.95);
  p.lookY -= 0.62 * n;
  p.lookX -= 0.2 * n;
  p.roll += 0.1 * n;
  p.gazeY -= 0.4 * n;
  lids(p, 1 - 0.4 * n);
};
/** From under the edge, a look left and right, seen, gone again. */
export const peek: Act = (p, t) => {
  p.under = true;
  p.y += 500 - 180 * hold(t, 0.35, 0.95, 2.2, 2.36);
  p.lookX +=
    0.62 * hold(t, 1, 1.2, 1.42, 1.6) - 0.7 * hold(t, 1.45, 1.7, 1.86, 2);
  p.gazeX +=
    0.7 * hold(t, 0.92, 1, 1.2, 1.3) - 0.8 * hold(t, 1.42, 1.5, 1.7, 1.84);
  p.crest += hold(t, 2, 2.08, 2.3, 2.4);
  p.sy *= 1 + 0.05 * hold(t, 2.02, 2.1, 2.2, 2.3);
  p.light = 0.5 + 0.12 * rise(0.2, 1, t);
};
/** The second time a little braver: tilted, a blink, then all the way up. */
export const venture: Act = (p, t) => {
  p.y -=
    150 * rise(0.55, 1.35, t) +
    350 * rise(2.1, 3.05, t) +
    16 * hold(t, 1.2, 2.3, 2.2, 3);
  p.x -= 26 * hold(t, 0.5, 1.2, 2.1, 2.9);
  p.bank += 0.1 * hold(t, 0.6, 1.3, 2.1, 2.8);
  p.roll +=
    0.2 * hold(t, 0.6, 1.3, 2.2, 2.9) + 0.07 * hold(t, 1.2, 2.2, 2.2, 3);
  p.gazeX += 0.5 * hold(t, 1.35, 1.45, 1.55, 1.68);
  lids(p, (1 - bell(t - 1.62, 0.055)) * (1 - bell(t - 1.86, 0.055)));
  const w = ring(t - 2.85, 8, 2.6);
  p.bank += 0.045 * w;
  p.sy *= 1 + 0.05 * w;
  p.sx *= 1 - 0.03 * w;
  p.light += 0.38 * rise(2.1, 3.1, t);
};
/** A spark, out, and then the flame. */
export const ignite: Act = (p, t, ways) => {
  const spark = hold(t, 0.03, 0.24, 0.28, 0.53);
  const flame = rise(0.49, 0.91, t);
  const lick = spring(t - 0.77, 16, 4.4, 1.03) * energy(ways);
  p.ball = 1 - rise(0.49, 0.82, t);
  p.sx *= 0.055 + 0.28 * spark + 0.945 * flame - 0.19 * lick;
  p.sy *=
    0.055 +
    0.77 * spark +
    0.945 * flame +
    0.09 * lick -
    0.066 * hold(t, 0.66, 0.85, 0.96, 1.48);
  p.bank +=
    -0.27 * spark + 0.13 * hold(t, 0.54, 0.75, 0.76, 1.16) - 0.08 * lick;
  p.crest += 0.77 * hold(t, 0.54, 0.92, 1, 1.8);
  p.light *= 0.08 + 0.39 * spark + 0.92 * rise(0.49, 0.94, t);
  p.lookY += 0.51 * hold(t, 0.71, 1, 1.08, 1.65);
  lids(p, rise(0.84, 1.11, t));
  p.ring = t - 0.62;
};
/** Behind its hand, out of the wind, and a peek past it. */
export const shield: Act = (p, t, ways) => {
  const cup = hold(t, 0, 0.32, 0.55, 1.09);
  const past = hold(t, 0.32, 0.51, 0.69, 1.15);
  p.bank -= 0.115 * cup * energy(ways);
  p.roll += 0.18 * past;
  p.lookX -= 0.66 * cup;
  p.lookY -= 0.48 * cup;
  p.sy *= 1 - 0.09 * cup;
  p.crest += 0.64 * past;
  p.openR *= 1 - 0.78 * cup;
  p.light *= 1 - 0.18 * cup;
};
/** The leaves first. They feel the air, then the eyes, then all of it, crookedly. */
export const sprout: Act = (p, t, ways) => {
  const pop = spring(t - 2, 12, 4, 1.1) * energy(ways);
  p.under = true;
  p.y +=
    470 -
    112 * rise(0.1, 0.42, t) -
    88 * rise(0.86, 1.14, t) -
    270 * rise(1.42, 2.12, t) -
    22 * pop;
  p.bank +=
    0.07 * sin((t - 0.4) * 11) * hold(t, 0.36, 0.46, 0.66, 0.84) -
    0.12 * hold(t, 1.45, 1.75, 1.8, 2.2) +
    0.05 * pop;
  const long = hold(t, 1.45, 1.8, 1.85, 2.1);
  p.sy *= 1 + 0.07 * long + 0.05 * pop;
  p.sx *= 1 - 0.05 * long - 0.04 * pop;
  p.gazeX +=
    0.85 * hold(t, 1.02, 1.1, 1.2, 1.26) - 0.85 * hold(t, 1.2, 1.28, 1.4, 1.48);
  p.crest += 0.8 * hold(t, 1.98, 2.1, 2.3, 2.7);
  lids(p, rise(0.92, 1.02, t));
  p.light *= 0.4 + 0.6 * rise(0.3, 2, t);
};
/** It finds the sun, up there. */
export const followSun: Act = (p, t, ways) => {
  const arc = hold(t, 0, 0.48, 0.53, 1.46);
  const late = hold(t, 0.12, 0.58, 0.64, 1.57);
  p.gazeX -= 0.93 * arc;
  p.lookX -= 0.72 * late;
  p.lookY += 0.56 * arc;
  p.bank -= 0.16 * late;
  p.roll += 0.26 * arc * energy(ways);
  p.crest += 0.75 * late;
};
/** Drifts in like a cloud, sinks into itself and fills up again. */
export const billow: Act = (p, t, ways) => {
  const sail = 1 - rise(-0.36, 1.38, t);
  const down = 1 - rise(0.22, 1.27, t);
  const sink = hold(t, 1.02, 1.36, 1.4, 1.84);
  const puff = hold(t, 1.5, 1.89, 1.96, 2.53) * energy(ways);
  p.x +=
    max(520, ways.right / 0.94) * sail - 24 * hold(t, 0.8, 1.35, 1.38, 2.11);
  p.y -= 75 * down + 31 * hold(t, 0.04, 0.5, 0.53, 1.17);
  p.sx *= 1 + 0.43 * down + 0.17 * sink + 0.17 * puff;
  p.sy *= 1 - 0.155 * down - 0.21 * sink + 0.061 * puff;
  p.bank += 0.19 * sail - 0.08 * sink + 0.037 * puff;
  p.roll -= 0.17 * hold(t, 0.25, 0.89, 1.14, 1.85);
  p.lookX -= 0.7 * (1 - rise(0.93, 1.77, t));
  lids(p, 1 - 0.86 * sink);
  p.light *= 0.62 + 0.38 * rise(0.25, 1.8, t);
};
export const exhale: Act = (p, t, ways) => {
  const breath = hold(t, 0, 0.42, 0.46, 0.78);
  const out = hold(t, 0.45, 0.69, 0.79, 1.48);
  p.sx *= 1 + (0.16 * breath - 0.08 * out) * energy(ways);
  p.sy *= 1 + 0.045 * breath - 0.07 * out;
  p.bank += 0.06 * breath - 0.13 * out;
  p.roll -= 0.07 * out;
  p.lookX -= 0.76 * out;
  lids(p, 1 - 0.86 * hold(t, 0.34, 0.57, 0.67, 1.03));
};
/** In on the wind, one tack against it, and folded up where it lands. */
export const sail: Act = (p, t, ways) => {
  const entry = 1 - rise(-0.31, 1.49, t);
  const tack = hold(t, 0.48, 1.25, 1.29, 1.95);
  const fold = hold(t, 1.38, 1.67, 1.71, 2.23);
  p.x -=
    max(1080, ways.left / 0.96) * entry - 76 * hold(t, 0.49, 1.13, 1.15, 1.59);
  p.y -= 229 * (1 - rise(-0.22, 1.59, t)) + 67 * hold(t, 0.62, 1, 1.03, 1.57);
  p.bank += -0.83 * entry + 0.48 * tack * energy(ways) - 0.085 * fold;
  p.sx *= 1 - 0.27 * entry + 0.18 * tack - 0.22 * fold;
  p.sy *= 1 - 0.46 * entry - 0.28 * tack - 0.13 * fold;
  p.roll += 0.23 * entry - 0.29 * tack + 0.09 * fold;
  p.gazeX += 0.93 * entry - 0.9 * tack;
  p.lookY -= 0.6 * hold(t, 0.7, 1.2, 1.48, 1.96);
  p.crest += 0.61 * fold;
  lids(p, 1 - 0.7 * hold(t, 1.53, 1.65, 1.69, 1.9));
  p.ring = t - 1.59;
};
export const trim: Act = (p, t, ways) => {
  const a = hold(t, 0, 0.35, 0.37, 0.84);
  const b = hold(t, 0.36, 0.78, 0.85, 1.47);
  p.bank += (0.23 * a - 0.11 * b) * energy(ways);
  p.roll += -0.33 * a + 0.24 * b;
  p.lookX += 0.62 * a - 0.45 * b;
  p.sx *= 1 - 0.16 * a + 0.06 * b;
  p.crest += 0.62 * b;
};
/** Straight out of the floor, past its own height, and a long whip to lose it. */
export const shoot: Act = (p, t, ways) => {
  const up = rise(0.3, 0.62, t);
  const over = hold(t, 0.42, 0.64, 0.68, 1.02);
  const whip = spring(t - 0.66, 10, 2.3, 1.7) * energy(ways);
  const long = hold(t, 0.32, 0.46, 0.5, 0.74);
  p.under = true;
  p.y +=
    480 * (1 - up) -
    74 * over +
    8 * max(0, whip) -
    16 * hold(t, 0.08, 0.24, 0.26, 0.4);
  p.sy *= 1 + 0.2 * long - 0.05 * whip;
  p.sx *= 1 - 0.16 * long + 0.04 * whip;
  p.bank += 0.19 * whip;
  p.roll -= 0.4 * spring(t - 0.72, 10, 2.1, 1.7) * energy(ways);
  p.crest += 0.84 * over;
  p.light *= 0.4 + 0.6 * rise(0.3, 0.7, t);
  p.ring = t - 0.36;
};
export const bow: Act = (p, t, ways) => {
  const bend = hold(t, 0.07, 0.63, 0.79, 1.57);
  const tip = hold(t, 0, 0.45, 0.84, 1.37);
  p.bank -= 0.34 * bend * energy(ways);
  p.roll -= 0.19 * tip;
  p.lookY -= 0.82 * tip;
  p.sy *= 1 - 0.08 * bend;
  p.crest += 0.53 * hold(t, 0.83, 1.24, 1.33, 1.68);
  lids(p, 1 - 0.96 * hold(t, 0.25, 0.48, 0.77, 1.12));
};
const skip = (t: number, start: number, end: number, peak: number): number => {
  const u = min(1, max(0, (t - start) / (end - start)));
  const h = 4 * peak * u * (1 - u);
  // The last of it is round, never below the floor.
  const v = h / 24;
  return v >= 1 ? h : 24 * v * v * (2 - v);
};
/** Skims in like a flat stone, three times down, and stands up where it stops. */
export const skim: Act = (p, t, ways) => {
  const stop = hold(t, 1.16, 1.74, 1.8, 2.32);
  const hit =
    hold(t, 0.515, 0.55, 0.56, 0.68) +
    0.82 * hold(t, 1.085, 1.12, 1.13, 1.23) +
    0.66 * hold(t, 1.485, 1.55, 1.56, 1.76);
  p.x += -max(1260, ways.left / 0.856) * (1 - rise(-0.71, 1.78, t)) + 83 * stop;
  p.y -=
    skip(t, -0.38, 0.52, 242) +
    skip(t, 0.57, 1.09, 108) +
    skip(t, 1.14, 1.49, 45);
  p.ball = 1 - rise(1.56, 2.12, t);
  p.sx *= 1 + 0.39 * hit * energy(ways) + 0.12 * (1 - rise(0.9, 1.6, t));
  p.sy *= 1 - 0.34 * hit - 0.24 * (1 - rise(1.45, 1.88, t));
  p.bank += 0.167 * stop * rise(1.84, 2.02, t);
  p.roll -= 0.33 * hold(t, 1.57, 1.98, 2.04, 2.44);
  p.gazeX -= 0.96 * hold(t, 1.67, 1.88, 2.03, 2.37);
  p.ring = t - 1.49;
};
/** Did it see that? Once more. */
export const doubleTake: Act = (p, t, ways) => {
  const first = hold(t, 0.03, 0.25, 0.29, 0.56);
  const second = hold(t, 0.47, 0.69, 0.92, 1.42);
  p.gazeX -= 0.95 * (first + second);
  p.lookX -= 0.42 * first + 0.91 * second;
  p.bank -= (0.06 * first + 0.145 * second) * energy(ways);
  p.roll += 0.25 * second;
  p.crest += 0.46 * second;
};

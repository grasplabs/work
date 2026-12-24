// The short acts of a head: up to one side, close to it, along a line, no, got
// it. The eyes go first, the head follows, the weight arrives last. Lengths are
// in heads: y -0.3 is up by a third of a head.
import { bell, hold, rise } from "./ease.ts";
import type { FeelingName } from "./feeling.ts";

const { PI, abs, exp, max, sin } = Math;

export type ActName =
  | "aha"
  | "bend"
  | "breathe"
  | "dots"
  | "doze"
  | "flicker"
  | "grow"
  | "inspect"
  | "lookout"
  | "no"
  | "notice"
  | "ponder"
  | "read"
  | "rock"
  | "stare"
  | "sway"
  | "swim"
  | "whirl";

/** How a head stands, for one frame. */
export interface HeadPose {
  x: number;
  y: number;
  sx: number;
  sy: number;
  rot: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** How open its left eye is, and its right. */
  L: number;
  R: number;
  gx: number;
  gy: number;
  size: number;
  uneven: number;
  smile: number;
  /** How far it is one round, that round a drop, and two more apart from it (dots.ts). */
  ball: number;
  drop: number;
  part: number;
  /** How long the light has run along the three, and how much of it there is. */
  bob: number;
  bobs: number;
}

/** To which side it goes, and how fast and how high this Soul does such things. */
export interface Ways {
  side: number;
  beat: number;
  bounce: number;
}

/** Its seconds, what it does to the pose at `t`, a feeling, how much of it, when. */
type Act = readonly [
  seconds: number,
  run: (pose: HeadPose, t: number, ways: Ways) => void,
  feeling?: FeelingName,
  amount?: number,
  when?: number,
];

/** Rings out from 0, `f` fast, gone the sooner the larger `d`. */
const ring = (t: number, f: number, d: number): number =>
  t <= 0 ? 0 : rise(0, 0.08, t) * exp(-d * t) * sin(f * t);

const lids = (p: HeadPose, by: number) => {
  p.L *= by;
  p.R *= by;
};
export const blink = (p: HeadPose, t: number, at: number, w = 0.06): void => {
  lids(p, 1 - bell(t - at, w));
};

export const acts: Record<ActName, Act> = {
  // Up and to one side, a tilt, a blink, then slowly across: where did I see that?
  ponder: [
    2.7,
    (p, t, { side }) => {
      const a = hold(t, 0.1, 0.42, 1.25, 1.7);
      const b = hold(t, 1.3, 1.75, 2.25, 2.65);
      p.gx +=
        side *
        (-0.03 * hold(t, 0, 0.1, 1.2, 1.32) +
          0.03 * hold(t, 1.25, 1.36, 2.2, 2.35));
      p.gy += 0.035 * hold(t, 0, 0.1, 2.2, 2.4);
      p.yaw += side * (-0.24 * a + 0.24 * b);
      p.pitch += 0.34 * a + 0.3 * b;
      p.rot += side * (-0.24 * a + 0.18 * b);
      p.x += side * (-0.03 * a + 0.03 * b);
      blink(p, t, 0.95);
    },
  ],
  // Eyes thin, close to it; then round to the other side with one eye big.
  inspect: [
    2.5,
    (p, t, { side }) => {
      const a = hold(t, 0.12, 0.4, 0.95, 1.2);
      const b = hold(t, 1, 1.3, 2, 2.4);
      p.yaw += side * (0.36 * a - 0.28 * b);
      p.x += side * (0.13 * a - 0.1 * b);
      p.rot += side * (0.12 * a + 0.2 * b);
      p.gx +=
        side *
        (0.022 * hold(t, 0, 0.1, 0.9, 1.02) - 0.014 * hold(t, 1, 1.1, 2, 2.2));
      lids(p, 1 - 0.5 * a);
      p.uneven += side * -0.5 * b;
      p.size *= 1 + 0.2 * b;
      p.sy *= 1 - 0.05 * a;
      p.pitch -= 0.1 * a;
    },
  ],
  // Along one line, down, along the next, and a nod: got it.
  read: [
    2.9,
    (p, t) => {
      for (let i = 0; i < 3; i += 1) {
        const a = 0.1 + i * 0.72;
        const on = hold(t, a - 0.12, a, a + 0.56, a + 0.72);
        p.gx += 0.026 * (2 * hold(t, a, a + 0.55, a + 0.56, a + 0.72) - on);
        p.yaw += 0.22 * (2 * rise(a + 0.05, a + 0.6, t) - 1) * on;
        p.gy -= 0.012 * i * on;
      }
      lids(p, 1 - 0.22 * hold(t, 0, 0.2, 2.2, 2.3));
      p.pitch -= 0.26 * hold(t, 0, 0.25, 2.2, 2.35) + 0.3 * bell(t - 2.5, 0.1);
      p.sy *= 1 - 0.07 * bell(t - 2.5, 0.1);
    },
  ],
  // Pleased with where this is going.
  rock: [
    3,
    (p, t, { beat }) => {
      const on = hold(t, 0.1, 0.55, 2.1, 2.8);
      const w = sin(t * beat);
      const late = sin(t * beat - 0.5);
      p.rot += 0.42 * on * w;
      p.x += 0.13 * on * w;
      p.y -= 0.09 * on * (1 - abs(w));
      p.roll += 0.1 * on * late;
      p.sy *= 1 - 0.06 * on * abs(w);
      p.sx *= 1 + 0.035 * on * abs(w);
      p.smile += on;
      p.yaw += 0.16 * on * late;
    },
    "happy",
    0.55,
  ],
  // Not that one. No. Then again from the start.
  no: [
    1.7,
    (p, t) => {
      const on = hold(t, 0.05, 0.2, 0.75, 1);
      p.yaw += 0.36 * on * sin(t * 15);
      lids(p, 1 - 0.55 * on);
      p.rot += 0.05 * on * sin(t * 15 - 0.6);
      blink(p, t, 1.2);
      p.pitch += 0.2 * hold(t, 1.1, 1.25, 1.35, 1.65);
    },
  ],
  // It has it: still, wide, and then up it goes.
  aha: [
    2,
    (p, t, { bounce }) => {
      const still = hold(t, 0.02, 0.1, 0.34, 0.46);
      p.sy *= 1 - 0.07 * still;
      p.sx *= 1 + 0.04 * still;
      p.size *= 1 + 0.26 * hold(t, 0.3, 0.42, 1.2, 1.7);
      p.pitch += 0.24 * hold(t, 0.3, 0.45, 1.1, 1.6);
      if (t > 0.46 && t < 0.82) {
        const u = (t - 0.46) / 0.36;
        p.y -= 0.3 * bounce * 4 * u * (1 - u);
      }
      const crouch = bell(t - 0.41, 0.07);
      const land = bell(t - 0.86, 0.06);
      p.sy *= 1 - 0.16 * crouch - 0.2 * land;
      p.sx *= 1 + 0.1 * crouch + 0.13 * land;
      p.rot += 0.12 * ring(t - 0.85, 13, 5);
    },
    "surprised",
    0.9,
    0.3,
  ],
  // Its lids sink, its head sinks, and it catches itself.
  doze: [
    3.6,
    (p, t, { side }) => {
      const n = rise(0.2, 1.9, t) * (1 - rise(2.05, 2.15, t));
      p.L *= 1 - 0.93 * n;
      p.R *= 1 - 0.9 * n;
      p.pitch -= 0.42 * n;
      p.rot += side * 0.2 * n;
      p.y += 0.05 * n - 0.13 * bell(t - 2.2, 0.08);
      p.sy *= 1 - 0.05 * n;
      p.size *= 1 + 0.3 * hold(t, 2.06, 2.16, 2.6, 3);
      p.yaw +=
        0.35 * (hold(t, 2.35, 2.45, 2.65, 2.8) - hold(t, 2.7, 2.85, 3.05, 3.3));
      blink(p, t, 3.2);
    },
  ],
  // A plant that finds the light: down small, then up, long, and a slow sway.
  grow: [
    3.4,
    (p, t) => {
      const c = hold(t, 0.05, 0.4, 0.5, 0.85);
      const g = hold(t, 0.55, 1.3, 2.5, 3.2);
      p.sy *= 1 - 0.17 * c + 0.17 * g;
      p.sx *= 1 + 0.1 * c - 0.09 * g;
      lids(p, 1 - 0.85 * c);
      p.pitch += 0.38 * g;
      p.gy += 0.03 * g;
      p.rot += 0.13 * g * sin((t - 0.9) * 3);
    },
    "curious",
    0.7,
    0.7,
  ],
  // Grows a little, looks straight at it, and blinks twice.
  stare: [
    2.4,
    (p, t) => {
      const a = hold(t, 0.1, 0.7, 1.6, 2.2);
      p.sx *= 1 + 0.1 * a;
      p.sy *= 1 + 0.1 * a;
      p.size *= 1 + 0.12 * a;
      blink(p, t, 0.95, 0.09);
      blink(p, t, 1.3, 0.07);
    },
  ],
  sway: [
    3.2,
    (p, t) => {
      const on = hold(t, 0, 0.7, 2.4, 3.1);
      p.rot += 0.2 * on * sin(t * 2.7);
      p.x += 0.05 * on * sin(t * 2.7 - 0.3);
      p.yaw += 0.3 * on * sin(t * 2.7 - 0.7);
      lids(p, 1 - 0.45 * on);
    },
  ],
  // A flame in a draught: licks to one side, nearly out, and up again higher.
  flicker: [
    2.6,
    (p, t, { side }) => {
      const f = hold(t, 0, 0.15, 0.8, 1);
      const o = hold(t, 0.8, 1.05, 1.2, 1.32);
      const b = hold(t, 1.24, 1.4, 1.6, 2.3);
      p.rot +=
        side * 0.3 * f * (1 + 0.35 * sin(t * 17)) +
        0.09 * ring(t - 1.35, 17, 3.5);
      p.sy *= 1 + 0.07 * f * sin(t * 23) - 0.3 * o + 0.24 * b;
      p.sx *= 1 - 0.04 * f * sin(t * 23) + 0.14 * o - 0.1 * b;
      lids(p, 1 - 0.8 * o);
      p.size *= 1 + 0.15 * b;
    },
    "happy",
    0.9,
    1.22,
  ],
  whirl: [
    1.8,
    (p, t, { side }) => {
      const w = bell(t - 0.2, 0.13);
      const tall = hold(t, 0.35, 0.55, 0.8, 1.15);
      p.yaw += side * (-0.5 * w + 4 * PI * rise(0.22, 1.2, t));
      p.sy *= 1 - 0.1 * w + 0.1 * tall;
      p.sx *= 1 + 0.06 * w - 0.06 * tall;
      p.rot +=
        side *
        (0.1 * hold(t, 0.3, 0.5, 0.9, 1.2) - 0.16 * ring(t - 1.15, 9, 3.6));
      blink(p, t, 1.42);
    },
  ],
  // Fills itself, holds it, lets it go, and is a little further off for it.
  breathe: [
    3.4,
    (p, t) => {
      const i = hold(t, 0.1, 1.3, 1.62, 1.86);
      const o = hold(t, 1.62, 1.8, 1.9, 2.6);
      p.sx *= (1 + 0.17 * i) * (1 - 0.09 * o);
      p.sy *= (1 + 0.13 * i) * (1 - 0.05 * o);
      p.size *= 1 + 0.16 * i;
      p.pitch += 0.18 * i;
      lids(p, 1 - 0.7 * o);
      p.x -= 0.1 * o;
      p.rot -= 0.1 * o;
    },
    "proud",
    0.5,
    1.5,
  ],
  // Bends right over in the wind and springs back, longer than you would think.
  bend: [
    3,
    (p, t, { side }) => {
      const b = hold(t, 0.1, 0.95, 0.98, 1.06);
      p.rot += side * (0.62 * b - 0.5 * ring(t - 1, 11, 1.9));
      p.sy *= 1 + 0.07 * b;
      p.yaw += side * 0.5 * b;
      lids(p, 1 - 0.3 * b);
      blink(p, t, 1.05);
    },
  ],
  // Up tall, a look all the way round in stops.
  lookout: [
    3.1,
    (p, t, { side }) => {
      const up = hold(t, 0.05, 0.35, 2.4, 2.8);
      p.sy *= 1 + 0.13 * up;
      p.sx *= 1 - 0.06 * up;
      p.y -= 0.08 * up;
      for (const at of [0.45, 0.95, 1.45, 1.95]) {
        p.yaw += (side * (1 - exp(-13 * max(0, t - at))) * PI) / 2;
      }
    },
  ],
  // Swims: closes, glides up; opens, sinks.
  swim: [
    3.6,
    (p, t) => {
      for (const a of [0.15, 1.15, 2.15]) {
        const c = hold(t, a, a + 0.2, a + 0.26, a + 0.75);
        p.sx *= 1 - 0.17 * c;
        p.sy *= 1 + 0.13 * c;
        p.y -= 0.17 * hold(t, a + 0.08, a + 0.42, a + 0.5, a + 1.25);
      }
      lids(p, 1 - 0.35 * hold(t, 0, 0.4, 2.9, 3.4));
      p.rot += 0.06 * sin(t * 2);
    },
  ],
  // The loading dots (dots.ts): its eyes shut, it draws itself round, and all
  // the way back.
  dots: [
    5.6,
    (p, t) => {
      const sink = bell(t - 0.16, 0.13);
      const land = ring(t - 4.8, 11, 5);
      p.sy *= (1 - 0.07 * sink) * (1 + 0.06 * land);
      p.sx *= (1 + 0.045 * sink) * (1 - 0.04 * land);
      lids(p, 1 - hold(t, 0.02, 0.26, 4.86, 5.12));
      p.size *= 1 - 0.8 * hold(t, 0.2, 0.5, 4.6, 4.95);
      p.ball = hold(t, 0.08, 0.78, 4, 4.95);
      p.drop = hold(t, 0.16, 1.1, 3.6, 4.75);
      p.part = hold(t, 0.92, 1.5, 3.2, 3.78);
      p.bob = t - 1.45;
      p.bobs = hold(t, 1.3, 1.7, 2.95, 3.35);
    },
  ],
  // Someone points at it, or says something new: a glance, a small start.
  notice: [
    1.3,
    (p, t) => {
      const a = hold(t, 0.05, 0.24, 0.75, 1.1);
      p.gx += 0.024 * hold(t, 0, 0.08, 0.7, 0.85);
      p.yaw += 0.3 * a;
      p.rot += 0.08 * a;
      p.sy *= 1 + 0.07 * ring(t - 0.05, 15, 7);
      blink(p, t, 0.92);
    },
  ],
};

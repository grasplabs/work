// One arm: shoulder, elbow, wrist and hand on springs, at rest or in a gesture.
// Angles turn clockwise from outward, before the left arm is mirrored.
import { rise } from "./ease.ts";
import { nth } from "./numbers.ts";
import type { Pair } from "./numbers.ts";
import type { ArmTemper } from "./temper.ts";

const ease = (t: number): number => rise(0, 1, t);
const RAD = Math.PI / 180;
const TICK = 1 / 120;
const UPPER = 60;
const FORE = 54;
/** How fast each of its springs is: those of the nine numbers it stands by, and of three fingers. */
const RATES = [47, 47, 40, 35, 29, 33, 30, 28, 38, 44, 35, 27];
/** Hands clasped: how long to go there, to stay, to let go, in ms, and the arm in it. */
const CLASP = {
  go: 360,
  stay: 1500,
  back: 520,
  to: [-2, 3, 58, -100, 14, 0.06, 0.42, 0.3, 1],
};

export type Gesture = "clasp" | "wave";

/** An arm as limbs.ts draws it. */
export interface ArmPose {
  shoulder: Pair;
  elbow: Pair;
  wrist: Pair;
  palm: number;
  open: number;
  curl: number;
  thumb: number;
  fingers: readonly number[];
  stretch: number;
  thick: number;
  flip: number;
}

const clasp = (t: number, base: readonly number[]): number[] =>
  CLASP.to.map((v, i) => {
    const from = nth(base, i);
    const late = [0, 0, 0, 45, 95][i] ?? 130;
    return (
      from +
      (v - from) *
        ease((t - late) / CLASP.go) *
        (1 - ease((t - late - CLASP.stay) / CLASP.back))
    );
  });

/** `sign`: -1 for the left arm, 1 for the right. */
export const createArm = (
  sign: -1 | 1,
  { energy, weight, bounce, size, shy }: ArmTemper
) => {
  const reach = 0.58 + 0.28 * size + 0.14 * energy - 0.32 * shy;
  const pace = 1 + 0.26 * weight + 0.13 * shy - 0.27 * energy;
  const rates = RATES.map((rate) => rate / (1 + 0.34 * weight));

  // x, y, upper arm, elbow, wrist, open, curl, thumb, stretch. An elbow below zero hangs in towards
  // the body, as a resting arm does, so that it is the arm's widest point; above zero it stands up.
  const idle = (t: number): number[] => {
    const breath = Math.sin(t * 1.81 + 0.09 * sign);
    const sway = Math.sin(t * 1.26 + sign * 1.2) + 0.35 * Math.sin(t * 2.19);
    return [
      1.4 * breath,
      -2.4 * breath + sign,
      57 - 5 * size + 7 * shy + 2.3 * sway - 1.4 * sign,
      -(33 + 6 * shy + 3 * sign + 2.5 * Math.sin(t * 1.81 - 0.6)),
      3 + 4 * Math.sin(t * 1.26 + sign - 0.7),
      0.06,
      0.38 + 0.06 * sway,
      0.27,
      1,
    ];
  };
  const wave = (t: number, base: readonly number[]): number[] => {
    const lift = ease((t - 123) / 420);
    const fold = ease((t - 216) / 369);
    const spread = ease((t - 324) / 269);
    // Each reversal has its own length. The wrist crosses after the forearm.
    const beats = (u: number) =>
      ease((u - 556) / 186) -
      1.89 * ease((u - 744) / 217) +
      1.7 * ease((u - 960) / 165) -
      1.02 * ease((u - 1128) / 187) +
      0.21 * ease((u - 1319) / 110);
    const swing = beats(t) * (0.44 + 0.56 * reach);
    const crest = bounce * (ease((t - 327) / 196) - ease((t - 523) / 185));
    const drop = ease((t - 1490) / 470);
    const release = ease((t - 1600) / 406);
    const high = 41 - 49 * reach;
    return [
      -3 + 2 * lift,
      6 - (12 + 10 * reach) * lift - 4 * crest,
      66 - (66 - high) * lift - 5 * crest + 5 * swing,
      -42 +
        (42 + 10 + high + 68 + 12 * reach) * fold -
        12 * spread -
        27 * swing,
      17 -
        21 * spread +
        30 * (lift - spread) +
        (15 + 13 * reach) * beats(t - 39) -
        48 * (drop - release),
      0.04 + (0.4 + 0.55 * reach) * spread,
      0.54 - 0.46 * spread,
      0.15 + 0.77 * spread,
      0.977 + 0.023 * lift + 0.053 * (lift - fold) + 0.027 * crest,
    ].map((v, i) => {
      const from = nth(base, i);
      return from + (v - from) * ease(t / 164) * (1 - (i < 3 ? drop : release));
    });
  };
  let time = 0;
  let owed = 0;
  let elapsed = 0;
  let action: Gesture | "rest" = "rest";
  let command = idle(0);
  let start = command;
  let lastAngle = nth(command, 2);
  const values = [...command, 0, 0, 0];
  const speed = values.map(() => 0);
  const goals = [...values];

  /** Where each spring is `dt` on; `keep`: it goes there. */
  const spring = (dt: number, keep: boolean): number[] =>
    values.map((value, i) => {
      const rate = nth(rates, i);
      const goal = nth(goals, i);
      const now = nth(speed, i);
      const decay = Math.exp(-rate * dt);
      const error = value - goal;
      const change = now + rate * error;
      const next = goal + (error + change * dt) * decay;
      if (keep) {
        speed[i] = (now - rate * change * dt) * decay;
        values[i] = next;
      }
      return next;
    });
  const goalOf = (base: readonly number[]): readonly number[] => {
    const ms = elapsed * 1000;
    if (action === "wave") {
      const t = ms / pace;
      const life = ease((t - 500) / 240) * (1 - ease((t - 1460) / 400));
      const goal = wave(t, base).map((v, i) => {
        if (i === 1) {
          return v + life * (nth(base, 1) - sign) * 0.55;
        }
        return i === 4 ? v + life * (nth(base, 4) - 3) * 0.42 : v;
      });
      if (t >= 2010) {
        action = "rest";
      }
      return goal;
    }
    if (action === "clasp") {
      if (ms > CLASP.stay + CLASP.back + 140) {
        action = "rest";
      }
      return clasp(ms, base);
    }
    return base;
  };
  const advance = () => {
    spring(TICK, true);
    time += TICK;
    elapsed += TICK;
    const goal = goalOf(idle(time));
    // The short way round, never back through a whole turn.
    const angle = nth(goal, 2);
    lastAngle = angle + 360 * Math.round((lastAngle - angle) / 360);
    const share = ease(elapsed / (action === "rest" ? 0.34 : 0.175));
    command = goal.map((v, i) => {
      const from = nth(start, i);
      return from + ((i === 2 ? lastAngle : v) - from) * share;
    });
    const spin = (nth(speed, 2) - nth(speed, 3) + nth(speed, 4)) * RAD;
    for (let i = 0; i < goals.length; i += 1) {
      goals[i] =
        i < 9
          ? nth(command, i)
          : -(0.048 + 0.018 * (i - 9)) * Math.tanh(spin / 6);
    }
  };
  return {
    /** Starts it; it comes back to rest by itself. */
    play: (name: Gesture): void => {
      action = name;
      start = command;
      lastAngle = nth(command, 2);
      elapsed = 0;
    },
    /** The arm `dt` seconds on. */
    step: (dt: number): ArmPose => {
      owed += dt;
      while (owed >= TICK - 1e-12) {
        advance();
        owed -= TICK;
      }
      const now = owed > 1e-12 ? spring(owed, false) : values;
      const x = nth(now, 0);
      const y = nth(now, 1);
      const flex = nth(now, 3);
      const stretch = nth(now, 8);
      const u = nth(now, 2) * RAD;
      const f = u - flex * RAD;
      const elbowX = x + UPPER * stretch * Math.cos(u);
      const elbowY = y + UPPER * stretch * Math.sin(u);
      // From hanging in to standing up the forearm swings towards you: it shortens on the way, and
      // never folds flat through straight.
      const swing =
        Math.tanh(Math.abs(nth(speed, 3)) / 260) *
        Math.exp(-(((flex - 14) / 46) ** 2));
      const near = FORE * stretch * Math.cos(62 * swing * RAD);
      const palm = f + nth(now, 4) * RAD + Math.PI / 2;
      return {
        shoulder: [x, y],
        elbow: [elbowX, elbowY],
        wrist: [elbowX + near * Math.cos(f), elbowY + near * Math.sin(f)],
        palm,
        open: nth(now, 5),
        curl: nth(now, 6),
        thumb: nth(now, 7),
        fingers: now.slice(9),
        stretch,
        thick: 1 / Math.sqrt(stretch),
        flip: Math.tanh(5 * Math.cos(palm)),
      };
    },
  };
};

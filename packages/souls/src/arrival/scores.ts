// How each Soul comes in: its acts, what it feels, what its arms do and how the camera follows, each by
// the second. The acts are shared (acts.ts); who they are is in how they do them.
import { clasp, wave } from "../drawing/arm.ts";
import type { Gesture } from "../drawing/arm.ts";
import type { HeadName } from "../drawing/build.ts";
import type { FeelingName } from "../drawing/feeling.ts";
import { acts } from "../drawing/figure.ts";
import * as act from "./acts.ts";
import type { Act, Ways } from "./acts.ts";
import { counter, droop, fling, present } from "./arms.ts";

/** It waves, and nods, as it does wherever it stands. */
const waves: Act = (p, t, { beat }) => {
  acts.wave.run(p, t, { beat, side: 1 });
};
const nods: Act = (p, t, { beat }) => {
  acts.nod.run(p, t, { beat, side: 1 });
};
/** The left arm, and the right. */
const L = 0;
const R = 1;

export type Key = readonly [
  at: number,
  /** The middle of the picture, down in the room, how near it is, and how far it leans. */
  y: number,
  near: number,
  roll?: number,
];
export interface Score {
  ways: Pick<Ways, "bounce" | "flick" | "size">;
  acts: readonly (readonly [at: number, act: Act])[];
  feels: readonly (readonly [at: number, name: FeelingName, much?: number])[];
  arms: readonly (readonly [
    at: number,
    arm: typeof L | typeof R,
    play: Gesture,
  ])[];
  camera: readonly Key[];
  /** When the camera is where it stays. */
  end: number;
  /** How high up in the room its head reaches where it stands. */
  top: number;
}

export const scores: Record<HeadName, Score> = {
  veil: {
    ways: { bounce: 1, size: 1, flick: 0.55 },
    acts: [
      [0, act.drop],
      [2.05, act.wake],
      [4, waves],
      [5.7, act.present],
      [7.75, nods],
    ],
    feels: [
      [0, "calm"],
      [0.98, "surprised", 0.55],
      [1.86, "happy", 0.8],
      [2.45, "calm"],
      [2.95, "curious", 0.7],
      [3.38, "surprised", 0.8],
      [3.95, "happy"],
      [6.16, "proud"],
      [8.6, "calm"],
    ],
    arms: [
      [1.92, L, fling],
      [1.95, R, fling],
      [4, R, wave],
      [5.7, L, present(1000)],
      [5.95, R, counter],
    ],
    camera: [
      [0, 292, 1.14],
      [1, 326, 1.3],
      [1.8, 300, 1.3],
      [2.25, 222, 1.4],
      [2.9, 112, 2.2, 0.012],
      [3.65, 100, 2.42, -0.01],
      [4.6, 186, 1.32, -0.004],
      [5.7, 226, 1.14, 0.004],
    ],
    end: 7.6,
    top: -0.8,
  },
  peach: {
    ways: { bounce: 0.6, size: 0.55, flick: 0.72 },
    acts: [
      [0, act.peek],
      [2.4, act.venture],
      [5.1, waves],
      [6.75, act.bashful],
      [7.3, act.present],
    ],
    feels: [
      [0, "unsure", 0.8],
      [2, "surprised"],
      [2.6, "unsure", 0.7],
      [3.7, "curious", 0.8],
      [5, "happy"],
      [6.7, "shy", 1.1],
      [7.95, "happy", 0.6],
      [10.2, "calm"],
    ],
    arms: [
      [4.25, L, clasp],
      [4.32, R, clasp],
      [5.35, R, wave],
      [7.3, L, present(900)],
      [7.55, R, counter],
    ],
    camera: [
      [0, 390, 1.95],
      [2.1, 374, 2.34],
      [2.9, 382, 2.2],
      [4.3, 360, 2.4],
      [5.4, 226, 1.13],
      [7.2, 232, 1.1],
    ],
    end: 9.1,
    top: 13.5,
  },
  flare: {
    ways: { bounce: 1.15, size: 0.9, flick: 0.5 },
    acts: [
      [0, act.ignite],
      [1.68, act.shield],
      [2.94, waves],
      [4.8, act.present],
      [6.91, nods],
    ],
    feels: [
      [0, "calm"],
      [0.38, "unsure", 0.7],
      [0.78, "surprised", 0.88],
      [1.53, "curious", 0.7],
      [2.8, "happy"],
      [4.72, "proud", 0.8],
      [7.54, "calm"],
    ],
    arms: [
      [0.73, R, fling],
      [1.64, L, clasp],
      [2.94, R, wave],
      [4.78, L, present(730)],
    ],
    camera: [
      [0, 406, 2.14],
      [0.38, 390, 1.98],
      [0.78, 241, 1],
      [1.2, 241, 1],
      [1.93, 141, 1.78],
      [3.1, 188, 1.29],
      [4.77, 225, 1.12],
    ],
    end: 7.65,
    top: -7.3,
  },
  bud: {
    ways: { bounce: 0.7, size: 0.9, flick: 0.68 },
    acts: [
      [0, act.sprout],
      [2.5, act.followSun],
      [3.91, act.bashful],
      [5.22, act.present],
      [7.43, nods],
    ],
    feels: [
      [0, "calm"],
      [0.95, "curious", 0.74],
      [1.98, "surprised", 0.58],
      [2.5, "happy", 0.68],
      [3.89, "shy", 0.84],
      [5.17, "proud", 0.68],
      [8, "calm"],
    ],
    arms: [
      [3.9, R, clasp],
      [5.2, L, present(790)],
    ],
    camera: [
      [0, 410, 1.95],
      [0.8, 402, 2.05],
      [1.4, 372, 1.8],
      [2.1, 236, 1.02],
      [2.95, 135, 1.72, -0.012],
      [4.09, 182, 1.36],
      [5.27, 230, 1.1],
    ],
    end: 8.1,
    top: 3,
  },
  puff: {
    ways: { bounce: 0.8, size: 0.9, flick: 0.7 },
    acts: [
      [0, act.billow],
      [2.46, act.exhale],
      [4.1, waves],
      [5.91, act.present],
    ],
    feels: [
      [0, "calm"],
      [1.11, "surprised", 0.54],
      [1.86, "happy", 0.8],
      [2.54, "curious", 0.63],
      [3.91, "happy", 0.92],
      [6.06, "proud", 0.68],
      [8.12, "calm"],
    ],
    arms: [
      [1.27, L, droop],
      [1.78, R, fling],
      [4.1, R, wave],
      [5.9, L, present(730)],
    ],
    camera: [
      [0, 224, 1],
      [0.71, 219, 1],
      [1.27, 260, 1.04],
      [1.97, 232, 1.04],
      [2.88, 141, 1.69],
      [4.1, 179, 1.27],
      [5.8, 224, 1.12],
    ],
    end: 8.15,
    top: -0.8,
  },
  kite: {
    ways: { bounce: 0.6, size: 0.9, flick: 0.5 },
    acts: [
      [0, act.sail],
      [2.1, act.trim],
      [3.76, act.present],
      [6.1, nods],
    ],
    feels: [
      [0, "curious", 0.58],
      [1.28, "unsure", 0.64],
      [1.81, "proud", 0.72],
      [2.57, "curious", 0.78],
      [3.78, "proud"],
      [6.04, "happy", 0.71],
      [7.14, "calm"],
    ],
    arms: [
      [0.49, L, fling],
      [1.01, R, fling],
      [2.47, R, droop],
      [3.74, L, present(1200)],
    ],
    camera: [
      [0, 250, 1],
      [0.89, 239, 1.02, -0.011],
      [1.54, 274, 1.1, 0.015],
      [2.28, 176, 1.36],
      [3.51, 188, 1.31],
      [5.13, 230, 1.11],
    ],
    end: 7.17,
    top: 15.2,
  },
  reed: {
    ways: { bounce: 0.8, size: 0.9, flick: 0 },
    acts: [
      [0, act.shoot],
      [2.16, act.bow],
      [4, act.wake],
      [6.32, nods],
    ],
    feels: [
      [0, "calm"],
      [0.59, "surprised", 0.81],
      [1.34, "unsure", 0.58],
      [2.04, "happy", 0.62],
      [3.73, "calm"],
      [4.97, "curious", 0.7],
      [6.21, "proud", 0.81],
      [7.44, "calm"],
    ],
    arms: [],
    camera: [
      [0, 378, 1.77],
      [0.65, 239, 1],
      [1.09, 205, 1.08],
      [2.08, 198, 1.21],
      [2.87, 211, 1.17],
      [4.64, 111, 1.86],
      [5.97, 170, 1.37],
    ],
    end: 7.46,
    top: 26.6,
  },
  drift: {
    ways: { bounce: 0.8, size: 0.9, flick: 0 },
    acts: [
      [0, act.skim],
      [2.29, act.doubleTake],
      [3.84, act.bashful],
      [5.38, nods],
    ],
    feels: [
      [0, "calm"],
      [1.66, "surprised", 0.94],
      [2.29, "curious", 0.64],
      [2.91, "surprised", 0.77],
      [3.86, "shy", 0.66],
      [5.33, "happy", 0.93],
      [6.96, "calm"],
    ],
    arms: [],
    camera: [
      [0, 250, 1],
      [0.55, 254, 1.01],
      [1.47, 322, 1.32],
      [2.1, 249, 1],
      [2.83, 129, 1.77],
      [3.97, 166, 1.42],
      [5.29, 217, 1.14],
    ],
    end: 7,
    top: 26.6,
  },
};

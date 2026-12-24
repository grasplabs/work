// What a Soul does while nothing is asked of it: it breathes, its colours drift, waves run through its
// coat, and a feeling passes over its face. One step gives every number its drawing needs.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { createBristles } from "./bristles.ts";
import { eyeRoom } from "./build.ts";
import type { Build } from "./build.ts";
import type { Numbers } from "./head.ts";
import type { Four, Rgb } from "./numbers.ts";

const { PI, abs, ceil, cos, exp, hypot, max, min, sign, sin, sqrt } = Math;
const clamp = (v: number): number => min(1, max(0, v));

// At rest, and what each feeling changes of it. Tilts in degrees, the rest as shares.
const REST = {
  eyeWide: 1,
  eyeTall: 1,
  eyeTilt: 0,
  eyeSize: 1,
  lidTop: 2,
  lidTopLean: 0,
  lidBottom: 2,
  lidBottomLean: 0,
  gazeY: 0,
  headWide: 1,
  headTall: 1,
  shoulders: 1,
  chin: 0,
  sag: 0,
  lift: 0,
  nod: 0,
  roll: 0,
  lean: 0,
  fur: 0.5,
  furPace: 0.6,
  furLength: 0.6,
  furUp: 0,
  furRag: 1,
  furFine: 1,
  furOften: 0.8,
  flowX: 0.5,
  flowY: 0.5,
  swirl: 0.2,
  bounce: 0,
  pop: 0,
  /** Whether hairs stand up on its crown: they do so on springs of their own (bristles.ts). */
  crest: 0,
};
type Feel = typeof REST;

const FEELINGS = {
  calm: REST,
  happy: {
    ...REST,
    eyeWide: 1.25,
    eyeTall: 1.1,
    eyeTilt: -25,
    eyeSize: 1.28,
    lidBottom: 0.05,
    lidBottomLean: 0.3,
    headWide: 1.1,
    headTall: 1.02,
    chin: 0.4,
    shoulders: 1.04,
    sag: -0.03,
    lift: 0.02,
    nod: -0.04,
    lean: 0.05,
    bounce: 1,
    pop: 1,
    fur: 1.2,
    furPace: 1.4,
    furRag: 1.2,
    furFine: 1.1,
    furOften: 1,
    furLength: 0.7,
    furUp: 1,
    flowX: 0.8,
    flowY: 1.4,
    swirl: 1.2,
  },
  shy: {
    ...REST,
    eyeTall: 0.84,
    eyeSize: 0.85,
    gazeY: 0.45,
    headWide: 0.99,
    headTall: 0.98,
    chin: 0.2,
    shoulders: 0.95,
    sag: 0.018,
    lift: -0.012,
    nod: 0.12,
    lean: -0.03,
    pop: -0.3,
    fur: 0.35,
    furPace: 0.35,
    furRag: 0.4,
    furFine: 1.1,
    furOften: 0.4,
    furLength: 1.1,
    flowX: 0.15,
    flowY: 0.3,
    swirl: 0.1,
  },
} satisfies Record<string, Feel>;
/** The feelings that show in how it stands. */
export type Bearing = keyof typeof FEELINGS;
/** Another one: what it changes of how it stands at rest. */
export type Face = Partial<Feel>;

// How fast each number eases: the eyes first, the head and shoulders loosely after them.
interface Easing {
  key: keyof Feel;
  pace: number;
  loose: boolean;
}
const eases = (
  keys: readonly (keyof Feel)[],
  pace: number,
  loose = false
): Easing[] => keys.map((key) => ({ key, pace, loose }));
const EASES: readonly Easing[] = [
  ...eases(
    [
      "eyeWide",
      "eyeTall",
      "eyeTilt",
      "eyeSize",
      "lidTop",
      "lidTopLean",
      "lidBottom",
      "lidBottomLean",
      "gazeY",
    ],
    1.5
  ),
  ...eases(
    [
      "headWide",
      "headTall",
      "shoulders",
      "chin",
      "sag",
      "lift",
      "nod",
      "roll",
      "lean",
    ],
    1.15,
    true
  ),
  ...eases(
    [
      "fur",
      "furPace",
      "furLength",
      "furUp",
      "furRag",
      "furFine",
      "furOften",
      "flowX",
      "flowY",
      "swirl",
      "bounce",
      "pop",
    ],
    1
  ),
];
const ease = (
  now: Feel,
  speeds: Map<keyof Feel, number>,
  to: Feel,
  dt: number,
  over: number
) => {
  const steps = max(1, ceil(dt * 240));
  const step = dt / steps;
  for (const { key, pace, loose } of EASES) {
    let speed = speeds.get(key) ?? 0;
    if (now[key] !== to[key] || speed !== 0) {
      const w = (4.74 / over) * pace;
      for (let i = 0; i < steps; i += 1) {
        speed =
          (speed + w * w * (to[key] - now[key]) * step) /
          (1 + 2 * (loose ? 0.7 : 1) * w * step);
        now[key] += speed * step;
      }
      speeds.set(key, speed);
    }
  }
};

// The colours of the head turn a little round the wheel, each at its own time.
const drift = (colours: readonly Rgb[], clock: number): number[] =>
  colours.flatMap(([r, g, b], n) => {
    const a =
      (24 *
        (sin(clock * 0.47 + n * 1.3) + 0.6 * sin(clock * 0.83 + n * 2.9)) *
        PI) /
      180;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const i = 0.596 * r - 0.274 * g - 0.322 * b;
    const q = 0.211 * r - 0.523 * g + 0.312 * b;
    const I = cos(a) * i - sin(a) * q;
    const Q = sin(a) * i + cos(a) * q;
    return [
      clamp(y + 0.956 * I + 0.621 * Q),
      clamp(y - 0.272 * I - 0.647 * Q),
      clamp(y - 1.106 * I + 1.703 * Q),
    ];
  });

// Waves of raised hair that run over it, one after the other, each from another side.
interface Wave {
  way: Rgb;
  front: number;
}
const wave = (heading: number, up: number, front: number): Wave => {
  const lean = 0.35 * sin(heading * 1.7);
  const flat = sqrt(1 - lean * lean);
  const bias = abs(up);
  const x = cos(heading) * flat * (1 - bias) + 0.18 * sin(heading) * bias;
  const y = sin(heading) * flat * (1 - bias) + sign(up) * bias;
  const z = lean * (1 - bias) + 0.1 * bias;
  const size = hypot(x, y, z);
  return { way: [x / size, y / size, z / size], front };
};
const waveOf = ({ way: [x, y, z], front }: Wave): Four => [x, y, z, front];
const START = -1.25;
/** Past all of it. */
const GONE = 99;

// Ten soft patches of colour on the body: across, how far down, how big.
const PATCHES: readonly (readonly [
  across: number,
  down: number,
  big: number,
])[] = [
  [0, 0.03, 0.05],
  [-0.25, 0.03, 0.035],
  [0.25, 0.03, 0.035],
  [0, 0.11, 0.085],
  [-0.62, 0.21, 0.12],
  [0.77, 0.22, 0.11],
  [0.3, 0.25, 0.085],
  [-0.53, 0.33, 0.13],
  [0.3, 0.35, 0.12],
  [0, 0.47, 0.16],
];

/**
 * `ramp`: the head's six colours from crown to chin. `spikiness`: how high its coat stands, 0 to 1.
 * `still`: nothing moves by itself, a feeling is simply there.
 */
export const createClock = (
  build: Build,
  {
    ramp,
    spikiness,
    still,
  }: { ramp: readonly Rgb[]; spikiness: number; still: boolean }
) => {
  const spikes = min(1, spikiness / 0.1);
  const feel: Feel = { ...REST };
  const speeds = new Map<keyof Feel, number>();
  let flowedX = 0;
  let flowedY = 0;
  let swirled = 0;
  let to: Feel = REST;
  let over = 0.7;
  let clock = 0;
  let pop = 0;
  let popSpeed = 0;
  let heading = 0.4;
  let first = wave(heading, 0, still ? 0.15 : START);
  let second = wave(heading, 0, GONE);
  const bristles = createBristles(build);

  const advance = (dt: number) => {
    clock += dt;
    ease(feel, speeds, to, dt, over);
    const w = 2 * PI * 3.1;
    const steps = max(1, ceil(dt * 120));
    for (let i = 0; i < steps; i += 1) {
      popSpeed += (-w * w * pop - 0.6 * w * popSpeed) * (dt / steps);
      pop += popSpeed * (dt / steps);
    }
    bristles.step(dt, clock, to.crest > 0);
    flowedX += dt * 0.2 * feel.flowX;
    flowedY += dt * 0.2 * feel.flowY;
    swirled += dt * 0.2 * (0.4 + feel.swirl);
    first.front += dt * feel.furPace;
    second.front += dt * feel.furPace;
    if (
      first.front >=
      max(0.2, 0.55 * feel.furLength + 0.02) + (1 - feel.furOften) * 1.8
    ) {
      heading += 2.4;
      second = first;
      first = wave(heading, feel.furUp, START);
    }
  };

  /** Everything as it is now, looking to (`lookX`, `lookY`), across and up from -1 to 1. */
  const numbers = (lookX: number, lookY: number): Numbers => {
    const bounce = feel.bounce * abs(sin(clock * 5.2));
    const stretch = exp(0.16 * pop + 0.05 * bounce);
    const range = (build.turn * PI) / 180;
    const { eyes, half, pivot, top, wide, widest } = build;
    const flowSize = hypot(feel.flowX, feel.flowY);
    const patch = sqrt(min(1.2, widest / 0.34));
    const headWide = feel.headWide / sqrt(stretch);
    const headTall = feel.headTall * stretch;
    return {
      ...bristles.numbers(headWide, headTall),
      uHead: [wide, half, pivot, 1.1],
      uTop: top,
      uTurn: [lookX * range, lookY * range * 0.6 - feel.nod, feel.roll],
      uOpen: [1, 1],
      uGaze: [0, feel.gazeY * 0.048 * half],
      uSway: lookX * 0.45 * 0.035,
      uReach: [
        lookX * 0.03,
        lookY * 0.022 + feel.lift + 0.016 * bounce + 0.02 * pop,
      ],
      uEye: [eyes.x, eyes.y, eyes.halfWide, eyes.halfTall],
      uEyeSize:
        feel.eyeSize * min(1, eyeRoom(build) / (feel.eyeSize * feel.eyeWide)),
      uEyeForm: [
        feel.eyeWide,
        feel.eyeTall,
        (eyes.swing * feel.eyeTilt * PI) / 180,
        0,
      ],
      uLids: [feel.lidTop, feel.lidTopLean, feel.lidBottom, feel.lidBottomLean],
      uFur: 0.0088 * feel.fur * spikiness,
      uSoft: 0,
      uShow: spikes,
      uRag: feel.furRag,
      uWide: [headWide, feel.shoulders],
      uChin: clamp(feel.chin / 0.55),
      uTall: headTall,
      uSag: feel.sag - 0.012 * bounce,
      uFlowed: [flowedX, flowedY, swirled],
      uFlow: [feel.flowX / flowSize, feel.flowY / flowSize, feel.swirl],
      uRamp: drift(ramp, clock),
      uPatch: PATCHES.flatMap(([x, depth, radius], i) => [
        x * widest + 0.1 * sin(flowedX * 1.3 + swirled * 0.8 + i * 2.1),
        top - depth + 0.1 * sin(flowedY * 1.3 + swirled * 0.8 + i * 1.7 + 1.57),
        radius * patch,
        0,
      ]),
      uPatchColor: [],
      uGlow: 0.7,
      uBreath: sin(clock * 1.3),
      uWaveA: waveOf(first),
      uWaveB: waveOf(second),
      uSpike: [0.0585 * feel.furFine, feel.furLength],
    };
  };
  return {
    /** Feels so from now on, there after `seconds`. */
    feel: (name: Bearing | Face, seconds: number): void => {
      over = seconds;
      const next =
        typeof name === "string" ? FEELINGS[name] : { ...REST, ...name };
      if (to === next) {
        return;
      }
      to = next;
      if (!still) {
        popSpeed += 9 * to.pop * min(1, 0.35 / over);
      }
    },
    /** `dt` seconds on, looking to `direction`. */
    step: (dt: number, direction?: { x: number; y: number }): Numbers => {
      if (still) {
        Object.assign(feel, to);
      } else if (dt > 0) {
        advance(dt);
      }
      return numbers(
        max(-1, min(1, direction?.x ?? 0)),
        max(-1, min(1, direction?.y ?? 0))
      );
    },
  };
};

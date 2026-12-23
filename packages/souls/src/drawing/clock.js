// What a Soul does while nothing is asked of it: it breathes, its colours drift, waves run through its
// coat, and a feeling passes over its face. One step gives every number its drawing needs.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { eyeRoom } from "./build.js";

const { PI, abs, ceil, cos, exp, hypot, max, min, sign, sin, sqrt } = Math;
const clamp = (v) => min(1, max(0, v));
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
};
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
};

// How fast each number eases: the eyes first, the head and shoulders loosely after them.
const EYES = new Set([
  "eyeWide",
  "eyeTall",
  "eyeTilt",
  "eyeSize",
  "lidTop",
  "lidTopLean",
  "lidBottom",
  "lidBottomLean",
  "gazeY",
]);
const LOOSE = new Set([
  "headWide",
  "headTall",
  "shoulders",
  "chin",
  "sag",
  "lift",
  "nod",
  "roll",
  "lean",
]);
function ease(now, speeds, to, dt, over) {
  const steps = max(1, ceil(dt * 240));
  const step = dt / steps;
  for (const key of Object.keys(to)) {
    let speed = speeds[key] ?? 0;
    if (now[key] === to[key] && !speed) {
      continue;
    }
    const loose = LOOSE.has(key);
    const w = (4.74 / over) * (EYES.has(key) ? 1.5 : loose ? 1.15 : 1);
    for (let i = 0; i < steps; i += 1) {
      speed =
        (speed + w * w * (to[key] - now[key]) * step) /
        (1 + 2 * (loose ? 0.7 : 1) * w * step);
      now[key] += speed * step;
    }
    speeds[key] = speed;
  }
}

// The colours of the head turn a little round the wheel, each at its own time.
function drift(colours, clock) {
  return colours.flatMap(([r, g, b], n) => {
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
}

// Waves of raised hair that run over it, one after the other, each from another side.
const START = -1.25;
function wave(heading, up = 0, front = START) {
  const lean = 0.35 * sin(heading * 1.7);
  const flat = sqrt(1 - lean * lean);
  const bias = abs(up);
  const x = cos(heading) * flat * (1 - bias) + 0.18 * sin(heading) * bias;
  const y = sin(heading) * flat * (1 - bias) + sign(up) * bias;
  const z = lean * (1 - bias) + 0.1 * bias;
  const size = hypot(x, y, z) || 1;
  return [x / size, y / size, z / size, front];
}

// Ten soft patches of colour on the body: across, how far down, how big.
const PATCHES = [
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
export function createClock(build, { ramp, spikiness, still }) {
  const spikes = min(1, spikiness / 0.1);
  const feel = { ...FEELINGS.calm };
  const speeds = {};
  const flowed = [0, 0, 0];
  let to = FEELINGS.calm;
  let over = 0.7;
  let clock = 0;
  let pop = 0;
  let popSpeed = 0;
  let heading = 0.4;
  let waves = still
    ? [wave(heading, 0, 0.15), wave(heading, 0, 99)]
    : [wave(heading), wave(heading, 0, 99)];
  return {
    /** Feels `name` from now on, there after `seconds`. */
    feel(name, seconds) {
      if (to === FEELINGS[name]) {
        over = seconds;
        return;
      }
      to = FEELINGS[name];
      over = seconds;
      if (!still) {
        popSpeed += 9 * to.pop * min(1, 0.35 / over);
      }
    },
    /** `dt` seconds on, looking to `direction`, across and up from -1 to 1. All numbers go into `u`. */
    step(dt, direction, u) {
      const lookX = max(-1, min(1, direction?.x ?? 0));
      const lookY = max(-1, min(1, direction?.y ?? 0));
      if (still) {
        Object.assign(feel, to);
      } else if (dt > 0) {
        clock += dt;
        ease(feel, speeds, to, dt, over);
        const w = 2 * PI * 3.1;
        const steps = max(1, ceil(dt * 120));
        for (let i = 0; i < steps; i += 1) {
          popSpeed += (-w * w * pop - 0.6 * w * popSpeed) * (dt / steps);
          pop += popSpeed * (dt / steps);
        }
        flowed[0] += dt * 0.2 * feel.flowX;
        flowed[1] += dt * 0.2 * feel.flowY;
        flowed[2] += dt * 0.2 * (0.4 + feel.swirl);
        for (const each of waves) {
          each[3] += dt * feel.furPace;
        }
        if (
          waves[0][3] >=
          max(0.2, 0.55 * feel.furLength + 0.02) + (1 - feel.furOften) * 1.8
        ) {
          heading += 2.4;
          waves = [wave(heading, feel.furUp), waves[0]];
        }
      }
      const bounce = feel.bounce * abs(sin(clock * 5.2));
      const stretch = exp(0.16 * pop + 0.05 * bounce);
      const broad = feel.headWide / sqrt(stretch);
      const tall = feel.headTall * stretch;
      const range = (build.turn * PI) / 180;
      const { eyes, half, pivot, top, wide, widest } = build;
      const flowSize = hypot(feel.flowX, feel.flowY) || 1;
      const patch = sqrt(min(1.2, widest / 0.34));
      u.uHead = [wide, half, pivot, 1.1];
      u.uTop = top;
      u.uTurn = [lookX * range, lookY * range * 0.6 - feel.nod, feel.roll];
      u.uOpen = [1, 1];
      u.uGaze = [0, feel.gazeY * 0.048 * half];
      u.uSway = lookX * 0.45 * 0.035;
      u.uReach = [
        lookX * 0.03,
        lookY * 0.022 + feel.lift + 0.016 * bounce + 0.02 * pop,
      ];
      u.uEye = [eyes.x, eyes.y, eyes.halfWide, eyes.halfTall];
      u.uEyeSize =
        feel.eyeSize * min(1, eyeRoom(build) / (feel.eyeSize * feel.eyeWide));
      u.uEyeForm = [
        feel.eyeWide,
        feel.eyeTall,
        (eyes.swing * feel.eyeTilt * PI) / 180,
        0,
      ];
      u.uLids = [
        feel.lidTop,
        feel.lidTopLean,
        feel.lidBottom,
        feel.lidBottomLean,
      ];
      u.uFur = 0.0088 * feel.fur * spikiness;
      u.uShow = spikes;
      u.uRag = feel.furRag;
      u.uWide = [broad, feel.shoulders];
      u.uChin = clamp(feel.chin / 0.55);
      u.uTall = tall;
      u.uSag = feel.sag - 0.012 * bounce;
      u.uFlowed = [...flowed];
      u.uFlow = [feel.flowX / flowSize, feel.flowY / flowSize, feel.swirl];
      u.uRamp = drift(ramp, clock);
      u.uPatch = PATCHES.flatMap(([x, depth, radius], i) => [
        x * widest + 0.1 * sin(flowed[0] * 1.3 + flowed[2] * 0.8 + i * 2.1),
        top -
          depth +
          0.1 * sin(flowed[1] * 1.3 + flowed[2] * 0.8 + i * 1.7 + 1.57),
        radius * patch,
        0,
      ]);
      u.uGlow = 0.7;
      u.uBreath = sin(clock * 1.3);
      [u.uWaveA, u.uWaveB] = waves.map((each) => [...each]);
      u.uSpike = [0.0585 * feel.furFine, feel.furLength];
    },
  };
}

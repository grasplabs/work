// One feeling, three voices. A feeling is not a colour or a face: it starts in the eyes, runs through
// the coat and floods the body. Each voice is a little later than the one before, and each leaves in
// its own time.
import { rise } from "./ease.js";

const { PI, abs, atan2, cbrt, ceil, cos, exp, hypot, max, min, sign, sin } =
  Math;
const TAU = PI * 2;
const RAD = PI / 180;
const clamp = (v, a = 0, b = 1) => min(b, max(a, v));

// hue: which light floods in, or null. take: how much of it, at the place it is strongest. full: how
// deep that colour is. light: brighter or darker. flood: where it starts and where it is strongest.
// smile: eyes from underneath. coat: stand = how high the spikes stay up, burst = how high they
// jump, waves = [seconds, direction, speed]. kick: how much it starts.
const FEELINGS = {
  calm: {
    hue: null,
    take: 0,
    full: 0,
    light: 0,
    flood: "up",
    stand: 0.1,
    burst: 0,
    waves: [],
  },
  curious: {
    hue: 236,
    take: 0.6,
    full: 0.13,
    light: 0.03,
    flood: "down",
    stand: 0.25,
    burst: 0.55,
    waves: [[0, [-0.9, 0.35, 0.2], 2.1]],
  },
  surprised: {
    hue: 350,
    take: 0.42,
    full: 0.07,
    light: 0.09,
    flood: "out",
    stand: 0.75,
    burst: 1.7,
    waves: [
      [0, [0.05, 0.2, 0.97], 5.2],
      [0.1, [0, 1, 0.1], 4.6],
    ],
    kick: 1,
  },
  happy: {
    hue: 40,
    take: 0.74,
    full: 0.155,
    light: 0.05,
    flood: "up",
    smile: 1,
    stand: 0.35,
    burst: 1.2,
    waves: [
      [0, [0.27, 0.96, 0.04], 2.6],
      [0.62, [-0.47, 0.87, 0.11], 2.4],
    ],
    kick: 0.5,
  },
  proud: {
    hue: 66,
    take: 0.62,
    full: 0.13,
    light: 0.06,
    flood: "up",
    smile: 0.75,
    stand: 0.6,
    burst: 0.5,
    waves: [[0.05, [0, 1, 0.05], 1.7]],
  },
  shy: {
    hue: 12,
    take: 0.85,
    full: 0.17,
    light: 0,
    flood: "face",
    stand: 0,
    burst: 0,
    waves: [],
  },
};
// Nineteen places on a Soul, by how high they are: six on the head from crown to chin, ten on the
// body, and the three colours of its arms.
const HIGH = [
  1, 0.93, 0.86, 0.79, 0.72, 0.64, 0.42, 0.44, 0.4, 0.38, 0.5, 0.54, 0.5, 0.14,
  0.1, 0.05, 0.5, 0.45, 0.4,
];
const WAIT = {
  up: (h) => h * 0.42,
  down: (h) => (1 - h) * 0.42,
  out: (h) => abs(h - 0.55) * 0.22,
  face: (h) => (h > 0.6 ? 0.04 : 0.4),
};
// How strong the light is there. The crown keeps the Soul's own colour, so you always know who it is.
const up = (h) =>
  [
    [0.9, 0.12],
    [0.8, 0.45],
    [0.7, 0.8],
    [0.6, 0.95],
  ].find(([from]) => h > from)?.[1] ?? 1 - abs(h - 0.35);
const SHARE = {
  up,
  down: (h) => (h > 0.6 ? 0.95 - (0.25 * (1 - h)) / 0.4 : 0.35 + 0.6 * h),
  out: () => 0.8,
  face: (h) =>
    [
      [0.9, 0.05],
      [0.84, 0.3],
      [0.6, 1],
    ].find(([from]) => h > from)?.[1] ?? 0.14,
};

// Oklab, where a turn of the hue keeps the brightness.
const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gamma = (v) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * max(v, 0) ** (1 / 2.4) - 0.055;
function toLab(rgb) {
  const [r, g, b] = rgb.map(linear);
  const l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function toRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => clamp(gamma(v)));
}
const hueOf = (rgb) => {
  const [, a, b] = toLab(rgb);
  return atan2(b, a);
};
// Colours travel round the wheel, never straight across it: straight across is grey. A shift is
// [turn, share, share times the new depth, change in brightness].
function flush(rgb, [turn, share, deep, light]) {
  const [L, a, b] = toLab(rgb);
  const h = atan2(b, a) + turn;
  const n = hypot(a, b) * (1 - share) + deep;
  const degrees = (((h / RAD) % 360) + 360) % 360;
  const yellow = share * exp(-(((degrees - 98) / 30) ** 2));
  return toRgb([
    clamp(L + light + max(0, 0.9 - L - light) * 0.85 * yellow),
    cos(h) * n,
    sin(h) * n,
  ]);
}

/**
 * `tint`: the Soul's own four colours, light to dark. `strength`: a shy one shows less. `depth`: how far
 * a colour goes. `onFeel(name)`: told what it feels now.
 */
export function createFeeling({ tint, strength = 1, depth = 1, onFeel }) {
  const [hi, mid, base, deep] = tint.map((hex) =>
    [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
  );
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const arms = [base, mid, hi];
  const body = [
    mid,
    mix(mid, hi, 0.4),
    mix(mid, hi, 0.3),
    mid,
    base,
    mix(base, mid, 0.3),
    mix(base, deep, 0.2),
    mix(base, deep, 0.6),
    mix(deep, base, 0.6),
    mix(base, deep, 0.6),
  ];
  const own = [
    hi,
    mid,
    base,
    base,
    mix(base, deep, 0.5),
    deep,
    ...body,
    ...arms,
  ];
  const home = hueOf(base);
  const wrap = (v) => ((((v + PI) % TAU) + TAU) % TAU) - PI;
  const slots = HIGH.map(() => ({ x: [0, 0, 0, 0], v: [0, 0, 0, 0] }));
  let now = FEELINGS.calm;
  let t = 99;
  let clock = 0;
  let amount = 1;
  let fur = 0.1;
  let furSpeed = 0;
  let smile = 0;
  let smileSpeed = 0;
  let queue = [];
  let waves = [];
  let still = true;
  // The whole body turns the same way round, at most a quarter and a bit, so it stays this Soul.
  const goalAt = (h, j) => {
    if (now.hue === null) {
      return [0, 0, 0, 0];
    }
    const share = clamp(
      now.take * depth * SHARE[now.flood](h) * (0.45 + 0.55 * amount)
    );
    const way = wrap(now.hue * RAD - home);
    let turn = wrap(now.hue * RAD - hueOf(own[j]));
    if (abs(turn) > 1.6 && turn * way < 0) {
      turn += TAU * sign(way);
    }
    return [
      clamp(turn * share, -1.75, 1.75),
      share,
      now.full * (h > 0.8 && now.flood !== "face" ? 0.8 : 1) * share,
      now.light * share * amount,
    ];
  };
  let goals = HIGH.map(goalAt);
  return {
    feel(name, much = 1) {
      now = FEELINGS[name];
      t = 0;
      amount = much * strength;
      goals = HIGH.map(goalAt);
      queue = [...now.waves];
      onFeel?.(name);
    },
    step(dt) {
      const steps = max(1, ceil(dt * 120));
      const h = dt / steps;
      for (let i = 0; i < steps; i += 1) {
        clock += h;
        t += h;
        const w = now.burst > 1.5 ? 11 : now.hue === null ? 3.1 : 6.2;
        slots.forEach(({ x, v }, j) => {
          if (t < 0.1 + WAIT[now.flood](HIGH[j])) {
            return;
          }
          for (let k = 0; k < 4; k += 1) {
            v[k] += (w * w * (goals[j][k] - x[k]) - 2 * w * v[k]) * h;
            x[k] += v[k] * h;
          }
        });
        const q = t - 0.05;
        const want =
          now.stand * (0.45 + 0.55 * amount) +
          now.burst * amount * rise(0, 0.07, q) * (1 - rise(0.16, 0.95, q));
        const f = want > fur ? 21 : 5.4;
        furSpeed += (f * f * (want - fur) - 1.5 * f * furSpeed) * h;
        fur = max(0, fur + furSpeed * h);
        const wide =
          t > 0.03 ? (now.smile ?? 0) * min(1, 0.4 + 0.6 * amount) : 0;
        smileSpeed += (196 * (wide - smile) - 24 * smileSpeed) * h;
        smile += smileSpeed * h;
        while (queue.length > 0 && t >= queue[0][0] + 0.05) {
          const [, way, speed] = queue.shift();
          const length = hypot(...way);
          waves = [
            { way: way.map((v) => v / length), speed, at: clock },
            ...waves,
          ].slice(0, 2);
        }
      }
      still = slots.every(({ x }) => x.every((v) => abs(v) < 5e-5));
    },
    /** Its arms' three colours, base, middle and light, or null while they are its own. */
    get tones() {
      return still
        ? null
        : arms.map((colour, i) => flush(colour, slots[16 + i].x));
    },
    /** How far it is coloured, 0 to 0.84. */
    get turned() {
      return clamp(
        max(...slots.slice(0, 16).map(({ x }) => x[1])) * 1.2,
        0,
        0.84
      );
    },
    /** What the body does with it: a start goes up and thin, then back past where it was. */
    pose(p) {
      const k = now.kick ?? 0;
      const e =
        t * k ? exp(-5 * t) * sin(15 * t) * rise(0, 0.05, t) * k * amount : 0;
      p.sy *= 1 + 0.075 * e;
      p.sx *= 1 - 0.045 * e;
      p.y -= 9 * max(0, e);
    },
    paint(u) {
      if (still) {
        u.uPatchColor = body.flat();
      } else {
        const ramp = u.uRamp;
        u.uRamp = slots
          .slice(0, 6)
          .flatMap(({ x }, i) => flush(ramp.slice(i * 3, i * 3 + 3), x));
        u.uPatchColor = body.flatMap((colour, i) =>
          flush(colour, slots[6 + i].x)
        );
      }
      const to = (v, w) => mix(v, w, clamp(smile));
      u.uEyeForm = to(u.uEyeForm, [1.42, 0.92, -9 * RAD, u.uEyeForm[3] * 0.3]);
      u.uLids = to(u.uLids, [2, 0, -0.02, 0]);
      u.uFur = 0.0045 + 0.0215 * fur;
      const live = waves.filter(
        ({ at, speed }) => clock - at < 3.6 / speed + 0.6
      );
      if (live.length > 0) {
        const [first, second = [0, 1, 0, -3]] = live.map(
          ({ way, speed, at }) => [...way, (clock - at) * speed - 1]
        );
        u.uWaveA = first;
        u.uWaveB = second;
        u.uSpike = [u.uSpike[0], 1.36];
        u.uRag = 0.67;
      }
    },
  };
}

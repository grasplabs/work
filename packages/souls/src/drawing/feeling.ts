// One feeling, three voices. A feeling is not a colour or a face: it starts in the eyes, runs through
// the coat and floods the body. Each voice is a little later than the one before, and each leaves in
// its own time.
import { rise } from "./ease.ts";
import type { Numbers } from "./head.ts";
import { blend, mix, nth, rgb } from "./numbers.ts";
import type { Colours, Four, Rgb } from "./numbers.ts";

const { PI, abs, atan2, cbrt, ceil, cos, exp, hypot, max, min, sign, sin } =
  Math;
const TAU = PI * 2;
const RAD = PI / 180;
const clamp = (v: number, a = 0, b = 1): number => min(b, max(a, v));

export type FeelingName =
  | "calm"
  | "curious"
  | "happy"
  | "proud"
  | "shy"
  | "surprised"
  | "unsure";
type Flood = "down" | "face" | "out" | "up";
interface Feeling {
  hue: number | null;
  take: number;
  full: number;
  light: number;
  flood: Flood;
  smile?: number;
  stand: number;
  burst: number;
  waves: readonly (readonly [seconds: number, way: Rgb, speed: number])[];
  kick?: number;
  /** How much its coat trembles. */
  shiver?: number;
}

// hue: which light floods in, or null. take: how much of it, at the place it is strongest. full: how
// deep that colour is. light: brighter or darker. flood: where it starts and where it is strongest.
// smile: eyes from underneath. coat: stand = how high the spikes stay up, burst = how high they
// jump, waves = [seconds, direction, speed]. kick: how much it starts.
const FEELINGS: Record<FeelingName, Feeling> = {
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
  unsure: {
    hue: 300,
    take: 0.45,
    full: 0.06,
    light: -0.04,
    flood: "down",
    stand: 0.2,
    burst: 0.25,
    waves: [[0, [0.8, -0.5, 0.2], 1.5]],
    shiver: 0.5,
  },
};
// Nineteen places on a Soul, by how high they are: six on the head from crown to chin, ten on the
// body, and the three colours of its arms.
const HEAD_HIGH = [1, 0.93, 0.86, 0.79, 0.72, 0.64];
const BODY_HIGH = [0.42, 0.44, 0.4, 0.38, 0.5, 0.54, 0.5, 0.14, 0.1, 0.05];
const ARM_HIGH = [0.5, 0.45, 0.4];

/** How long until a feeling is there, by how high that is. */
const WAIT: Record<Flood, (h: number) => number> = {
  up: (h) => h * 0.42,
  down: (h) => (1 - h) * 0.42,
  out: (h) => abs(h - 0.55) * 0.22,
  face: (h) => (h > 0.6 ? 0.04 : 0.4),
};

/** The share of the first of `steps` that `h` is above. */
const step = (
  h: number,
  steps: readonly (readonly [from: number, share: number])[]
): number | undefined => steps.find(([from]) => h > from)?.[1];
// How strong the light is there. The crown keeps the Soul's own colour, so you always know who it is.
const SHARE: Record<Flood, (h: number) => number> = {
  up: (h) =>
    step(h, [
      [0.9, 0.12],
      [0.8, 0.45],
      [0.7, 0.8],
      [0.6, 0.95],
    ]) ?? 1 - abs(h - 0.35),
  down: (h) => (h > 0.6 ? 0.95 - (0.25 * (1 - h)) / 0.4 : 0.35 + 0.6 * h),
  out: () => 0.8,
  face: (h) =>
    step(h, [
      [0.9, 0.05],
      [0.84, 0.3],
      [0.6, 1],
    ]) ?? 0.14,
};

// Oklab, where a turn of the hue keeps the brightness.
const linear = (v: number): number =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const gamma = (v: number): number =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * max(v, 0) ** (1 / 2.4) - 0.055;
const toLab = ([red, green, blue]: Rgb): Rgb => {
  const r = linear(red);
  const g = linear(green);
  const b = linear(blue);
  const l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const toRgb = ([L, a, b]: Rgb): Rgb => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    clamp(gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    clamp(gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    clamp(gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
  ];
};
const hueOf = (colour: Rgb): number => {
  const [, a, b] = toLab(colour);
  return atan2(b, a);
};
/** What a feeling does to a colour: its turn, the share of it, that times the new depth, and how much brighter it is. */
type Shift = readonly number[];
const NONE: Shift = [0, 0, 0, 0];
// Colours travel round the wheel, never straight across it: straight across is grey.
const flush = (colour: Rgb, shift: Shift): Rgb => {
  const share = nth(shift, 1);
  const light = nth(shift, 3);
  const [L, a, b] = toLab(colour);
  const h = atan2(b, a) + nth(shift, 0);
  const n = hypot(a, b) * (1 - share) + nth(shift, 2);
  const degrees = (((h / RAD) % 360) + 360) % 360;
  const yellow = share * exp(-(((degrees - 98) / 30) ** 2));
  return toRgb([
    clamp(L + light + max(0, 0.9 - L - light) * 0.85 * yellow),
    cos(h) * n,
    sin(h) * n,
  ]);
};
const wrap = (v: number): number => ((((v + PI) % TAU) + TAU) % TAU) - PI;
const between = (a: Four, b: Four, t: number): Four => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
  mix(a[3], b[3], t),
];

/** One place on a Soul: its own colour, and how far a feeling has shifted it. */
interface Place {
  own: Rgb;
  high: number;
  goal: Shift;
  shift: number[];
  speed: number[];
}
const placesOf = (
  colours: readonly Rgb[],
  heights: readonly number[]
): Place[] =>
  colours.map((own, i) => ({
    own,
    high: nth(heights, i),
    goal: NONE,
    shift: [...NONE],
    speed: [...NONE],
  }));
const flushed = ({ own, shift }: Place): Rgb => flush(own, shift);

/**
 * `tint`: the Soul's own four colours. `strength`: a shy one shows less. `depth`: how far a colour goes.
 */
export const createFeeling = ({
  tint,
  strength,
  depth = 1,
}: {
  tint: Colours;
  strength: number;
  depth?: number;
}) => {
  const [hi, mid, base, deep] = [
    rgb(tint[0]),
    rgb(tint[1]),
    rgb(tint[2]),
    rgb(tint[3]),
  ] as const;
  const head = placesOf(
    [hi, mid, base, base, blend(base, deep, 0.5), deep],
    HEAD_HIGH
  );
  const body = placesOf(
    [
      mid,
      blend(mid, hi, 0.4),
      blend(mid, hi, 0.3),
      mid,
      base,
      blend(base, mid, 0.3),
      blend(base, deep, 0.2),
      blend(base, deep, 0.6),
      blend(deep, base, 0.6),
      blend(base, deep, 0.6),
    ],
    BODY_HIGH
  );
  const arms = placesOf([base, mid, hi], ARM_HIGH);
  const places = [...head, ...body, ...arms];
  const plain = body.flatMap(({ own }) => [...own]);
  const home = hueOf(base);
  let now = FEELINGS.calm;
  let t = 99;
  let clock = 0;
  let amount = 1;
  let fur = 0.1;
  let furSpeed = 0;
  let smile = 0;
  let smileSpeed = 0;
  let queue: Feeling["waves"] = [];
  let waves: { way: Rgb; speed: number; at: number }[] = [];
  let still = true;
  // The whole body turns the same way round, at most a quarter and a bit, so it stays this Soul.
  const goalOf = ({ own, high: h }: Pick<Place, "high" | "own">): Shift => {
    if (now.hue === null) {
      return NONE;
    }
    const share = clamp(
      now.take * depth * SHARE[now.flood](h) * (0.45 + 0.55 * amount)
    );
    const way = wrap(now.hue * RAD - home);
    let turn = wrap(now.hue * RAD - hueOf(own));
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
  const settle = (h: number) => {
    let w = now.hue === null ? 3.1 : 6.2;
    if (now.burst > 1.5) {
      w = 11;
    }
    for (const { high, goal, shift, speed } of places) {
      if (t >= 0.1 + WAIT[now.flood](high)) {
        for (let k = 0; k < 4; k += 1) {
          const at = nth(shift, k);
          const fast =
            nth(speed, k) +
            (w * w * (nth(goal, k) - at) - 2 * w * nth(speed, k)) * h;
          speed[k] = fast;
          shift[k] = at + fast * h;
        }
      }
    }
  };
  const advance = (h: number) => {
    clock += h;
    t += h;
    settle(h);
    const q = t - 0.05;
    const want =
      now.stand * (0.45 + 0.55 * amount) +
      now.burst * amount * rise(0, 0.07, q) * (1 - rise(0.16, 0.95, q));
    const f = want > fur ? 21 : 5.4;
    furSpeed += (f * f * (want - fur) - 1.5 * f * furSpeed) * h;
    fur = max(0, fur + furSpeed * h);
    const wide = t > 0.03 ? (now.smile ?? 0) * min(1, 0.4 + 0.6 * amount) : 0;
    smileSpeed += (196 * (wide - smile) - 24 * smileSpeed) * h;
    smile += smileSpeed * h;
    const [next, ...later] = queue;
    if (next !== undefined && t >= next[0] + 0.05) {
      const [, [x, y, z], speed] = next;
      const length = hypot(x, y, z);
      queue = later;
      waves = [
        {
          way: [x / length, y / length, z / length] as const,
          speed,
          at: clock,
        },
        ...waves,
      ].slice(0, 2);
    }
  };
  return {
    feel: (name: FeelingName, much = 1): void => {
      now = FEELINGS[name];
      t = 0;
      amount = much * strength;
      for (const place of places) {
        place.goal = goalOf(place);
      }
      queue = now.waves;
    },
    step: (dt: number): void => {
      const steps = max(1, ceil(dt * 120));
      for (let i = 0; i < steps; i += 1) {
        advance(dt / steps);
      }
      still = places.every(({ shift }) => shift.every((v) => abs(v) < 5e-5));
    },
    /** Its arms' three colours, base, middle and light, or null while they are its own. */
    tones: (): readonly Rgb[] | null => (still ? null : arms.map(flushed)),
    /** The light it gives the room it is in: its middle colour, as the feeling turns it. */
    air: (): Rgb =>
      flush(
        blend(mid, base, 0.5),
        goalOf({ own: mid, high: nth(BODY_HIGH, 0) })
      ),
    /** How far it is coloured, 0 to 0.84. */
    turned: (): number =>
      clamp(
        max(...[...head, ...body].map(({ shift }) => nth(shift, 1))) * 1.2,
        0,
        0.84
      ),
    /** What the body does with it: a start goes up and thin, then back past where it was. */
    pose: (p: { y: number; sx: number; sy: number }): void => {
      const k = now.kick ?? 0;
      const e =
        k > 0 ? exp(-5 * t) * sin(15 * t) * rise(0, 0.05, t) * k * amount : 0;
      p.sy *= 1 + 0.075 * e;
      p.sx *= 1 - 0.045 * e;
      p.y -= 9 * max(0, e);
    },
    paint: (u: Numbers): void => {
      if (still) {
        u.uPatchColor = plain;
      } else {
        const ramp = u.uRamp;
        u.uRamp = head.flatMap(({ shift }, i) => {
          const at = i * 3;
          return [
            ...flush(
              [nth(ramp, at), nth(ramp, at + 1), nth(ramp, at + 2)],
              shift
            ),
          ];
        });
        u.uPatchColor = body.flatMap((place) => [...flushed(place)]);
      }
      const much = clamp(smile);
      u.uEyeForm = between(
        u.uEyeForm,
        [1.42, 0.92, -9 * RAD, u.uEyeForm[3] * 0.3],
        much
      );
      u.uLids = between(u.uLids, [2, 0, -0.02, 0], much);
      const shake =
        (now.shiver ?? 0) *
        amount *
        (0.13 * sin(clock * 47) + 0.09 * sin(clock * 31 + 1));
      u.uFur = (0.0045 + 0.0215 * fur) * (1 + shake);
      const [first, second] = waves
        .filter(({ at, speed }) => clock - at < 3.6 / speed + 0.6)
        .map(({ way: [x, y, z], speed, at }): Four => [
          x,
          y,
          z,
          (clock - at) * speed - 1,
        ]);
      if (first !== undefined) {
        u.uWaveA = first;
        u.uWaveB = second ?? [0, 1, 0, -3];
        u.uSpike = [u.uSpike[0], 1.36];
        u.uRag = 0.67;
      }
    },
  };
};

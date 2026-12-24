// What a Soul is built of: the shapes of its head and body and where its eyes
// sit. Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { mix, nth } from "./numbers.ts";
import type { Pair } from "./numbers.ts";

const { PI, asin, floor, max, min } = Math;
const SAMPLES = 512;

/** The Souls there are, by the name of their figure. */
export type SoulName =
  | "bud"
  | "cairn"
  | "drift"
  | "flare"
  | "kite"
  | "peach"
  | "puff"
  | "reed"
  | "sol"
  | "veil";
/** Those also shown by their head alone. */
export type HeadName = Exclude<SoulName, "sol">;
/** Those a stored look can be: Stephen is the only cairn. */
export type LookName = Exclude<HeadName, "cairn">;

/** What stands on a head, or what it is where nothing does. */
export type Crown =
  | "block"
  | "capsule"
  | "cloud"
  | "curl"
  | "facet"
  | "flame"
  | "pebble"
  | "small"
  | "sprig"
  | "wing";

/** The bodies that stand low and have arms. */
export type LowForm = "bell" | "orb" | "prism" | "puff" | "tail" | "taper";
/** Those that stand tall and have none. */
export type TallForm = "column" | "longneck" | "mountain" | "square";
export type Form = LowForm | TallForm;

type Model = "big" | "block" | "capsule" | "drop" | "pebble" | "small";

/** Each Soul: its crown, its body, the head under its crown, the head its eyes come from. */
export const souls: Record<
  SoulName,
  readonly [crown: Crown, form: Form, model: Model, eyed: Model]
> = {
  cairn: ["small", "mountain", "small", "small"],
  sol: ["block", "square", "block", "block"],
  reed: ["capsule", "column", "capsule", "capsule"],
  drift: ["pebble", "longneck", "pebble", "pebble"],
  peach: ["curl", "orb", "big", "big"],
  veil: ["wing", "taper", "big", "drop"],
  bud: ["sprig", "bell", "big", "capsule"],
  puff: ["cloud", "puff", "big", "small"],
  kite: ["facet", "prism", "block", "block"],
  flare: ["flame", "tail", "drop", "drop"],
};

const widthsFor = (
  wide: number,
  mid: number,
  low: number,
  high: number
): Float32Array =>
  Float32Array.from({ length: SAMPLES }, (_, i) => {
    const y = -1 + (2 * i) / (SAMPLES - 1);
    const below = y < mid;
    const u = min(1, below ? (mid - y) / (mid + 1) : (y - mid) / (1 - mid));
    const n = below ? low : high;
    return wide * max(0, 1 - u ** n) ** (1 / n);
  });

// Half its height and width, where it is widest, how full below and above, where it turns, and the
// eyes: how far out and up as shares of the head, how wide and tall, how much a feeling tilts them.
const head = (
  half: number,
  wide: number,
  mid: number,
  low: number,
  high: number,
  pivot: number,
  fx: number,
  fy: number,
  w: number,
  h: number,
  swing = 0
) => ({
  half,
  wide,
  pivot: pivot * half,
  widths: widthsFor(wide, mid, low, high),
  full: widthsFor(wide, mid, low + 1.1, high),
  eyes: { x: fx * wide, y: fy * half, halfWide: w / 2, halfTall: h / 2, swing },
});
type HeadShape = ReturnType<typeof head>;

const heads: Record<Model, HeadShape> = {
  small: head(0.105, 0.115, -0.1, 2.1, 2, -0.24, 0.58, -0.15, 0.022, 0.022),
  capsule: head(0.19, 0.105, 0, 3.2, 3.2, -0.42, 0.5, 0.15, 0.052, 0.1),
  big: head(0.17, 0.16, -0.15, 2.3, 2.1, -0.41, 0.42, -0.05, 0.058, 0.062),
  block: head(0.12, 0.125, 0.6, 2.6, 2.95, -0.3, 0.49, 0.15, 0.052, 0.036, 0.5),
  pebble: head(0.115, 0.16, -0.1, 1.9, 1.8, -0.26, 0.41, 0.05, 0.03, 0.052),
  drop: head(0.17, 0.12, -0.35, 2.2, 1.55, -0.42, 0.4, 0.05, 0.03, 0.052),
};

/** A smooth line through four of the points of a body's side, the first of them at `i`. */
const stretch = (points: readonly number[], i: number, t: number): number => {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    ((1 - 3 * t + 3 * t2 - t3) * nth(points, i) +
      (4 - 6 * t2 + 3 * t3) * nth(points, i + 1) +
      (1 + 3 * t + 3 * t2 - 3 * t3) * nth(points, i + 2) +
      t3 * nth(points, i + 3)) /
    6
  );
};

/** How wide a body is so far down, from its side's points: each how far down, and how wide there. */
const curve = (points: readonly Pair[]): ((down: number) => number) => {
  const n = points.length;
  const downs = points.map(([down]) => down);
  const outs = points.map(([, out]) => out);
  const down = [
    2 * nth(downs, 0) - nth(downs, 1),
    ...downs,
    2 * nth(downs, n - 1) - nth(downs, n - 2),
  ];
  const out = [nth(outs, 1), ...outs, 2 * nth(outs, n - 1) - nth(outs, n - 2)];
  const starts = downs.slice(1).map((_, i) => stretch(down, i, 0));
  return (x) => {
    if (x <= nth(starts, 0)) {
      return stretch(out, 0, 0);
    }
    if (x >= stretch(down, n - 2, 1)) {
      return stretch(out, n - 2, 1);
    }
    let i = 0;
    while (i < n - 2 && x > nth(starts, i + 1)) {
      i += 1;
    }
    let low = 0;
    let high = 1;
    for (let step = 0; step < 32; step += 1) {
      const middle = (low + high) / 2;
      if (stretch(down, i, middle) < x) {
        low = middle;
      } else {
        high = middle;
      }
    }
    return stretch(out, i, (low + high) / 2);
  };
};

const SPAN = 0.7;
/**
 * `neck`: how wide it is where the head stands, if not as wide as its first
 * point. `shoulders`: how much of its width beyond that it has.
 */
const body = (
  points: readonly Pair[],
  neck = points[0]?.[1] ?? 0,
  shoulders = 1
) => {
  const at = curve(points);
  const widths = Array.from({ length: SAMPLES }, (_, i) =>
    at(SPAN * (1 - i / (SAMPLES - 1)))
  );
  const drawn = nth(widths, SAMPLES - 1);
  const most = max(...widths);
  const own = widths.map((width) => {
    const moved =
      width +
      (neck - drawn) * (1 - min(1, max(0, (width - drawn) / (most - drawn))));
    return neck + (moved - neck) * shoulders;
  });
  return { widths: own, widest: max(...own) };
};
export type BodyShape = ReturnType<typeof body>;

export const bodies: Record<TallForm | "slight" | "taper", BodyShape> = {
  column: body(
    [
      [0, 0.06],
      [0.03, 0.13],
      [0.08, 0.165],
      [0.2, 0.175],
      [0.7, 0.18],
    ],
    0.045
  ),
  mountain: body(
    [
      [0, 0.058],
      [0.025, 0.066],
      [0.07, 0.24],
      [0.14, 0.335],
      [0.3, 0.385],
      [0.7, 0.4],
    ],
    0.058,
    0.9
  ),
  square: body(
    [
      [0, 0.05],
      [0.03, 0.05],
      [0.05, 0.085],
      [0.085, 0.29],
      [0.125, 0.338],
      [0.3, 0.35],
      [0.7, 0.35],
    ],
    0.047
  ),
  longneck: body([
    [0, 0.03],
    [0.1, 0.032],
    [0.16, 0.06],
    [0.26, 0.16],
    [0.45, 0.22],
    [0.7, 0.25],
  ]),
  slight: body([
    [0, 0.04],
    [0.04, 0.1],
    [0.12, 0.15],
    [0.6, 0.19],
  ]),
  taper: body([
    [0, 0.035],
    [0.05, 0.045],
    [0.1, 0.11],
    [0.2, 0.14],
    [0.45, 0.17],
    [0.7, 0.2],
  ]),
};
type Frame = keyof typeof bodies;
const isFrame = (form: string): form is Frame => form in bodies;
const frameOf = (form: Form): Frame => (isFrame(form) ? form : "slight");
/** How deep a head sinks into the body it was made with. */
const sinks: Partial<Record<Frame, Partial<Record<Model, number>>>> = {
  mountain: { small: 0.045 },
  slight: { big: 0.035 },
  square: { block: 0.01 },
};

const widthAt = (
  { half, widths }: Pick<HeadShape, "half" | "widths">,
  y: number
): number => {
  const at = min(1, max(0, (y + half) / (2 * half))) * (SAMPLES - 1);
  const low = min(SAMPLES - 2, floor(at));
  return mix(nth(widths, low), nth(widths, low + 1), at - low);
};

/** How big the eyes may be before they leave the face. */
export const eyeRoom = (
  built: Pick<HeadShape, "eyes" | "half" | "widths">
): number => {
  const { x, y, halfWide, halfTall } = built.eyes;
  const face = min(
    ...[y - halfTall, y, y + halfTall].map((at) => widthAt(built, at))
  );
  return max(0.3, min((face - 0.008 - x) / halfWide, (x - 0.004) / halfWide));
};

/** A Soul's build. `spacing`: how far apart its eyes stand, 1 as they were drawn. */
export const buildOf = (soul: SoulName, spacing: number) => {
  const [, form, model, eyed] = souls[soul];
  const own = heads[model];
  const frame = frameOf(form);
  const from = heads[eyed];
  const fit = min(own.wide / from.wide, own.half / from.half);
  const round =
    (asin(min(1, own.eyes.x / widthAt(own, own.eyes.y))) * 180) / PI;
  return {
    ...own,
    top: min(-own.half + (sinks[frame]?.[model] ?? 0.03), own.pivot),
    widest: bodies[frame].widest,
    /** How far it turns its head, in degrees: no eye goes out of sight. */
    turn: min(38, 63 - round),
    eyes: {
      x: (from.eyes.x / from.wide) * own.wide * spacing,
      y: (from.eyes.y / from.half) * own.half,
      halfWide: from.eyes.halfWide * fit,
      halfTall: from.eyes.halfTall * fit,
      swing: from.eyes.swing,
    },
  };
};
export type Build = ReturnType<typeof buildOf>;

/** The head's outline as a picture, 512 by 2: as it is, and with a full jaw; and what one is. */
export const outlineOf = ({
  widths,
  full,
}: Pick<HeadShape, "full" | "widths">) => {
  const both = Float32Array.of(...widths, ...full);
  const range = max(1e-6, ...both.map((width) => width * width));
  const bytes = new Uint8Array(both.length * 4);
  for (const [i, width] of both.entries()) {
    const packed = Math.round(min(max(width ** 2 / range, 0), 1) * 65_535);
    bytes.set([floor(packed / 256), packed % 256, 0, 255], i * 4);
  }
  return { range, picture: { width: SAMPLES, height: 2, bytes } };
};

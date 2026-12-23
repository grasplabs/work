// What a Soul is built of: the shapes of its head and body and where its eyes sit.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
const { PI, asin, floor, max, min } = Math;
const SAMPLES = 512;
const mix = (a, b, t) => a + (b - a) * t;

/** Each Soul: its crown, its body, the head under its crown, the head its eyes come from. */
export const souls = {
  cairn: ["small", "mountain", "small", "small"],
  reed: ["capsule", "column", "capsule", "capsule"],
  sol: ["block", "square", "block", "block"],
  drift: ["pebble", "longneck", "pebble", "pebble"],
  dew: ["sweep", "egg", "big", "pebble"],
  peach: ["curl", "orb", "big", "big"],
  veil: ["wing", "taper", "big", "drop"],
  bud: ["sprig", "bell", "big", "capsule"],
  puff: ["cloud", "puff", "big", "small"],
  kite: ["facet", "prism", "block", "block"],
  flare: ["flame", "tail", "drop", "drop"],
};

// Half its height and width, where it is widest, how full below and above, where it turns, and the
// eyes: how far out and up as shares of the head, how wide and tall, how much a feeling tilts them.
const head = (half, wide, mid, low, high, pivot, fx, fy, w, h, swing = 0) => ({
  half,
  wide,
  pivot: pivot * half,
  widths: widthsFor(wide, mid, low, high),
  full: widthsFor(wide, mid, low + 1.1, high),
  eyes: { x: fx * wide, y: fy * half, halfWide: w / 2, halfTall: h / 2, swing },
});
function widthsFor(wide, mid, low, high) {
  return Float32Array.from({ length: SAMPLES }, (_, i) => {
    const y = -1 + (2 * i) / (SAMPLES - 1);
    const below = y < mid;
    const u = min(1, below ? (mid - y) / (mid + 1) : (y - mid) / (1 - mid));
    const n = below ? low : high;
    return wide * max(0, 1 - u ** n) ** (1 / n);
  });
}
const heads = {
  small: head(0.105, 0.115, -0.1, 2.1, 2, -0.24, 0.58, -0.15, 0.022, 0.022),
  capsule: head(0.19, 0.105, 0, 3.2, 3.2, -0.42, 0.5, 0.15, 0.052, 0.1),
  big: head(0.17, 0.16, -0.15, 2.3, 2.1, -0.41, 0.42, -0.05, 0.058, 0.062),
  block: head(0.12, 0.125, 0.6, 2.6, 2.95, -0.3, 0.49, 0.15, 0.052, 0.036, 0.5),
  pebble: head(0.115, 0.16, -0.1, 1.9, 1.8, -0.26, 0.41, 0.05, 0.03, 0.052),
  drop: head(0.17, 0.12, -0.35, 2.2, 1.55, -0.42, 0.4, 0.05, 0.03, 0.052),
};

// A smooth line through the points of a body's side, from the neck down.
const stretch = (a, b, c, d, t) => {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    ((1 - 3 * t + 3 * t2 - t3) * a +
      (4 - 6 * t2 + 3 * t3) * b +
      (1 + 3 * t + 3 * t2 - 3 * t3) * c +
      t3 * d) /
    6
  );
};
function curve(points) {
  const n = points.length;
  const [first, second] = points;
  const last = points[n - 1];
  const near = points[n - 2];
  const guides = [
    [2 * first[0] - second[0], second[1]],
    ...points,
    [2 * last[0] - near[0], 2 * last[1] - near[1]],
  ];
  const at = (i, k, t) =>
    stretch(
      guides[i][k],
      guides[i + 1][k],
      guides[i + 2][k],
      guides[i + 3][k],
      t
    );
  const starts = points.slice(1).map((_, i) => at(i, 0, 0));
  return (x) => {
    if (x <= starts[0]) {
      return at(0, 1, 0);
    }
    if (x >= at(n - 2, 0, 1)) {
      return at(n - 2, 1, 1);
    }
    let i = 0;
    while (i < n - 2 && x > starts[i + 1]) {
      i += 1;
    }
    let low = 0;
    let high = 1;
    for (let step = 0; step < 32; step += 1) {
      const middle = (low + high) / 2;
      if (at(i, 0, middle) < x) {
        low = middle;
      } else {
        high = middle;
      }
    }
    return at(i, 1, (low + high) / 2);
  };
}
const SPAN = 0.7;
function body(points, { neck = points[0][1], shoulders = 1 } = {}) {
  const at = curve(points);
  const widths = Array.from({ length: SAMPLES }, (_, i) =>
    at(SPAN * (1 - i / (SAMPLES - 1)))
  );
  const drawn = widths[SAMPLES - 1];
  const most = max(...widths);
  const own = widths.map((width) => {
    const moved =
      width +
      (neck - drawn) * (1 - min(1, max(0, (width - drawn) / (most - drawn))));
    return neck + (moved - neck) * shoulders;
  });
  return { widths: own, widest: max(...own) };
}
export const bodies = {
  mountain: body(
    [
      [0, 0.058],
      [0.025, 0.066],
      [0.07, 0.24],
      [0.14, 0.335],
      [0.3, 0.385],
      [0.7, 0.4],
    ],
    { shoulders: 0.9 }
  ),
  column: body(
    [
      [0, 0.06],
      [0.03, 0.13],
      [0.08, 0.165],
      [0.2, 0.175],
      [0.7, 0.18],
    ],
    { neck: 0.045 }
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
    { neck: 0.047 }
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
// How deep a head sinks into the body it was made with.
const sinks = {
  "small mountain": 0.045,
  "big slight": 0.035,
  "block square": 0.01,
};

function widthAt({ half, widths }, y) {
  const at = min(1, max(0, (y + half) / (2 * half))) * (SAMPLES - 1);
  const low = min(SAMPLES - 2, floor(at));
  return mix(widths[low], widths[low + 1], at - low);
}
/** How big the eyes may be before they leave the face. */
export function eyeRoom(built) {
  const { x, y, halfWide, halfTall } = built.eyes;
  const face = min(
    ...[y - halfTall, y, y + halfTall].map((at) => widthAt(built, at))
  );
  return max(0.3, min((face - 0.008 - x) / halfWide, (x - 0.004) / halfWide));
}

/** A Soul's build. `spacing`: how far apart its eyes stand, 1 as they were drawn. */
export function buildOf(soul, spacing) {
  const [, form, model, eyed] = souls[soul];
  const own = heads[model];
  const frame = form in bodies ? form : "slight";
  const from = heads[eyed];
  const fit = min(own.wide / from.wide, own.half / from.half);
  const round =
    (asin(min(1, own.eyes.x / widthAt(own, own.eyes.y))) * 180) / PI;
  return {
    ...own,
    top: min(-own.half + (sinks[`${model} ${frame}`] ?? 0.03), own.pivot),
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
}
/** The head's outline as a picture, 512 by 2: as it is, and with a full jaw; and what one is. */
export function outlineOf({ widths, full }) {
  const range = max(
    1e-6,
    ...widths.map((w) => w * w),
    ...full.map((w) => w * w)
  );
  const bytes = new Uint8Array(SAMPLES * 2 * 4);
  [widths, full].forEach((values, row) => {
    values.forEach((value, i) => {
      const packed = Math.round(min(max(value ** 2 / range, 0), 1) * 65_535);
      bytes.set([packed >> 8, packed & 255, 0, 255], (row * SAMPLES + i) * 4);
    });
  });
  return { range, picture: [SAMPLES, 2, bytes] };
}

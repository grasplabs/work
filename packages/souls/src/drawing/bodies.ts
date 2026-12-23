// The soft bodies, painted once per look and kept as pictures.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { bodies } from "./build.ts";
import type { BodyShape, Form, LowForm, TallForm } from "./build.ts";
import { nth } from "./numbers.ts";
import type { Colours } from "./numbers.ts";

const { PI, max, min, round, ceil } = Math;

type Brush = CanvasRenderingContext2D;
type Stops = readonly (readonly [share: number, colour: string])[];

const canvasOf = (width: number, height: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};
const brushOf = (
  canvas: HTMLCanvasElement,
  settings?: CanvasRenderingContext2DSettings
): Brush => {
  const brush = canvas.getContext("2d", settings);
  if (brush === null) {
    throw new Error("This browser gives no canvas to paint on.");
  }
  return brush;
};

const grad = (
  c: Brush,
  [x, y, u, v]: readonly [number, number, number, number],
  stops: Stops
) => {
  const g = c.createLinearGradient(x, y, u, v);
  for (const [share, colour] of stops) {
    g.addColorStop(share, colour);
  }
  return g;
};

/** A soft light of half width `w` and half height `h`; `colour` as #rrggbbaa. */
const light = (
  c: Brush,
  x: number,
  y: number,
  w: number,
  h: number,
  colour: string
) => {
  const plain = colour.slice(0, 7);
  const less = round(Number.parseInt(colour.slice(7, 9), 16) * 0.67)
    .toString(16)
    .padStart(2, "0");
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, colour);
  g.addColorStop(0.4, `${plain}${less}`);
  g.addColorStop(1, `${plain}00`);
  c.fillStyle = g;
  c.beginPath();
  c.ellipse(0, 0, 1, 1, 0, 0, PI * 2);
  c.fill();
  c.restore();
};

const fill = (c: Brush, path: Path2D, colour: CanvasGradient | string) => {
  c.fillStyle = colour;
  c.fill(path);
};
const line = (
  c: Brush,
  path: string,
  colour: CanvasGradient | string,
  width: number
) => {
  c.lineWidth = width;
  c.strokeStyle = colour;
  c.lineCap = "round";
  c.lineJoin = "round";
  c.stroke(new Path2D(path));
};

/** A picture `w` by `h`, drawn round its middle, `s` pixels to each of its own. */
const layer = (
  w: number,
  h: number,
  s: number,
  draw: (c: Brush) => void
): HTMLCanvasElement => {
  const raw = canvasOf(ceil(w * s), ceil(h * s));
  const c = brushOf(raw);
  c.scale(s, s);
  c.translate(w / 2, h / 2);
  draw(c);
  return raw;
};

const SHARP = 1.5;
/** A body's picture, softened by `blur` and, wider and fainter, by `halo`. */
const softly = (
  w: number,
  h: number,
  { blur, halo }: { blur: number; halo: number },
  draw: (c: Brush) => void
): HTMLCanvasElement => {
  const raw = layer(w, h, SHARP, draw);
  const soft = canvasOf(raw.width, raw.height);
  const f = brushOf(soft);
  const blurs = Reflect.has(f, "filter");
  for (const [b, opacity] of [
    [halo, 0.62],
    [blur, 1],
  ] as const) {
    f.globalAlpha = opacity;
    if (blurs) {
      f.filter = `blur(${b * SHARP}px)`;
      f.drawImage(raw, 0, 0);
    } else {
      const small = canvasOf(
        max(3, round(w / (b * 1.6))),
        max(3, round(h / (b * 1.6)))
      );
      const g = brushOf(small);
      g.imageSmoothingQuality = "high";
      g.drawImage(raw, 0, 0, small.width, small.height);
      f.drawImage(small, 0, 0, soft.width, soft.height);
    }
  }
  return soft;
};

const low: Record<LowForm, string> = {
  orb: "M 0 -87 C 117 -87 114 72 0 72 C -114 72 -117 -87 0 -87Z",
  taper: "M -44 -88 C -100 -27 -36 84 0 102 C 36 84 100 -27 44 -88Z",
  bell: "M -44 -86 C -59 -38 -59 -12 -107 47 Q -130 85 -51 67 Q -5 109 50 67 Q 130 85 107 47 C 59 -12 59 -38 44 -86Z",
  puff: "M -59 -84 Q -85 -64 -67 -29 C -148 -8 -106 81 -52 54 Q -10 110 50 54 C 106 81 148 -8 67 -29 Q 85 -64 59 -84Z",
  prism:
    "M -47 -84 L -90 7 Q -95 17 -79 30 L -9 100 Q 0 108 9 100 L 79 30 Q 95 17 90 7 L 47 -84Z",
  tail: "M -47 -85 C -120 10 -24 108 116 93 Q 47 67 62 -8 Q 69 -52 42 -85Z",
};
const spans: Record<TallForm, number> = {
  column: 72,
  longneck: 105,
  mountain: 162,
  square: 124,
};
const isTall = (form: Form): form is TallForm => form in spans;
/** Where a low one's arms start. */
const roots: Record<LowForm, readonly [x: number, y: number]> = {
  bell: [36, 52],
  puff: [52, 46],
  orb: [62, 44],
  tail: [44, 50],
  taper: [46, 50],
  prism: [50, 50],
};

/** The outline of one that stands tall. */
const outline = (part: BodyShape, height: number, width: number): string => {
  const right = Array.from({ length: 97 }, (_, i): [number, number] => {
    const k = i / 96;
    return [
      (nth(part.widths, round(511 * (1 - k))) / part.widest) *
        width *
        (1 - max(0, (k - 0.66) / 0.34) ** 2 * 0.67),
      height * (k - 0.5),
    ];
  });
  const left = right.toReversed().map(([x, y]) => [-x, y]);
  return `M ${[...right, ...left].map((point) => point.join(" ")).join(" L ")} Z`;
};

/** A body: its form, its silhouette, how wide it is, and where its arms start, if it has any. */
export type Body = {
  shape: string;
  span: number;
} & (
  | { tall: false; form: LowForm; armX: number; armY: number }
  | { tall: true; form: TallForm }
);
export const bodyOf = (form: Form): Body => {
  if (isTall(form)) {
    const span = spans[form];
    return {
      tall: true,
      form,
      span,
      shape: outline(bodies[form], 310, span),
    };
  }
  const [armX, armY] = roots[form];
  return { tall: false, form, span: 88, armX, armY, shape: low[form] };
};

/** What marks one low body from another, over its colours. */
const marks: Partial<Record<LowForm, (c: Brush, colours: Colours) => void>> = {
  prism: (c, [gold, , blue]) => {
    fill(c, new Path2D("M -95 8 L -18 13 L 0 105 Z"), `${blue}ac`);
    fill(c, new Path2D("M 95 8 L -18 13 L 0 105 Z"), `${gold}ab`);
    fill(c, new Path2D("M -18 13 L 95 8 L 34 -81 Z"), "#efffff8d");
  },
  bell: (c) => {
    for (const side of [-1, 1]) {
      line(c, `M 0 -56 Q ${side * 28} 44 ${side * 57} 76`, "#ffffe5a0", 7);
    }
  },
  tail: (c, { 2: blue }) => {
    line(c, "M -51 -36 Q -30 78 110 89", `${blue}c0`, 13);
  },
};
const paintLow = (
  form: LowForm,
  shape: string,
  colours: Colours
): HTMLCanvasElement =>
  softly(304, 266, { blur: 7.6, halo: 15 }, (c) => {
    const [gold, mint, blue] = colours;
    c.clip(new Path2D(shape));
    c.fillStyle = grad(
      c,
      [-65, 36, 74, 0],
      [
        [0, blue],
        [0.44, mint],
        [1, gold],
      ]
    );
    c.fillRect(-148, -126, 296, 252);
    light(c, 19, -27, 80, 104, "#ffffefd5");
    light(c, 4, 43, 78, 56, `${mint}cc`);
    light(c, -8, 90, 82, 59, `${blue}b6`);
    light(c, -12, -81, 116, 47, `${blue}72`);
    marks[form]?.(c, colours);
  });

// Each tall silhouette is a luminous bust with a soft trailing base.
const paintTall = (
  form: TallForm,
  shape: string,
  [gold, mint, blue, violet]: Colours
): HTMLCanvasElement =>
  softly(424, 400, { blur: 5.5, halo: 17 }, (c) => {
    const path = new Path2D(shape);
    const span = spans[form];
    const neck = form === "longneck" ? -0.2 : -0.63;
    c.save();
    c.clip(path);
    c.fillStyle = grad(
      c,
      [-span * 0.8, 87, span * 0.7, -87],
      [
        [0, violet],
        [0.26, blue],
        [0.63, mint],
        [1, gold],
      ]
    );
    c.fillRect(-190, -160, 380, 320);
    light(c, 10, -16, span * 1.1, 172, `${mint}fc`);
    light(c, 0, -98, span * 0.83, 138, "#fffef3bb");
    light(c, -span * 0.62, 27, span * 0.75, 192, `${blue}eb`);
    light(c, span * 0.56, 31, span * 0.65, 203, `${gold}c5`);
    light(c, 0, 131, span * 1.6, 119, `${violet}d0`);
    for (const side of [-1, 1]) {
      const top = neck * 139;
      c.save();
      c.scale((side * span) / 100, 1);
      fill(
        c,
        new Path2D(
          `M 42 ${top} Q 70 48 30 157 Q 82 133 93 23 Q 79 -53 42 ${top}`
        ),
        `${side === 1 ? gold : blue}55`
      );
      line(c, `M 60 ${neck * 78} C 86 43 63 107 52 123`, "#fffefa78", 3);
      c.restore();
    }
    c.lineWidth = 12;
    c.strokeStyle = "#ffffff75";
    c.stroke(path);
    c.restore();
    c.globalCompositeOperation = "destination-in";
    c.fillStyle = grad(
      c,
      [0, 27, 0, 158],
      [
        [0, "#ffffff"],
        [0.47, "#ffffffea"],
        [0.76, "#ffffff90"],
        [1, "#ffffff00"],
      ]
    );
    c.fillRect(-202, -191, 404, 382);
  });

/** The body's picture, 304 by 266, or 424 by 400 for a tall one. */
export const paintBody = (body: Body, colours: Colours): HTMLCanvasElement =>
  body.tall
    ? paintTall(body.form, body.shape, colours)
    : paintLow(body.form, body.shape, colours);

/** The light round the head, 464 by 468: soft enough to keep small. */
export const paintAura = ([gold, , blue, violet]: Colours): HTMLCanvasElement =>
  layer(464, 468, 0.5, (c) => {
    light(c, -29, 5, 199, 192, `${blue}dc`);
    light(c, 31, -12, 187, 190, `${gold}c9`);
    light(c, -4, 40, 186, 170, `${violet}a1`);
  });

/** How far out a tall one's edge is. */
export const edges: Record<TallForm, number> = {
  column: 66,
  longneck: 66,
  mountain: 73,
  square: 78,
};
/** The thin light down its right side, 40 by 220 round (its edge + 5, 153); the left is its mirror. */
export const paintEdge = (form: TallForm): HTMLCanvasElement =>
  layer(40, 220, 2, (c) => {
    const a = edges[form];
    c.translate(-a - 5, -153);
    line(
      c,
      `M ${a} 52 Q ${a + 20} 151 ${a - 8} 254`,
      grad(
        c,
        [0, 50, 0, 250],
        [
          [0, "#ffffff00"],
          [0.47, "#ffffff78"],
          [1, "#ffffff00"],
        ]
      ),
      1.35
    );
  });

/** How far every point is from the silhouette, for the coat: two sweeps over 256 by 256. */
export const distances = ({ shape }: Body) => {
  const n = 256;
  const brush = brushOf(canvasOf(n, n), { willReadFrequently: true });
  brush.translate(n / 2, n / 2);
  brush.scale(n / 448, n / 448);
  fill(brush, new Path2D(shape), "#000");
  const bytes = brush.getImageData(0, 0, n, n).data;
  const far = new Float32Array(n * n).fill(32);
  const last = far.length - n - 1;
  const on = (i: number) => nth(bytes, 4 * i + 3) > 127;
  for (let i = n + 1; i < last; i += 1) {
    const here = on(i);
    if ([i - n, i - 1, i + 1, i + n].some((beside) => on(beside) !== here)) {
      far[i] = 0.5;
    }
  }
  const nearer = (i: number, way: -1 | 1) => {
    const row = way * n;
    far[i] = min(
      nth(far, i),
      nth(far, i - way) + 1,
      nth(far, i - row) + 1,
      nth(far, i - row - way) + Math.SQRT2,
      nth(far, i - row + way) + Math.SQRT2
    );
  };
  for (let i = n + 1; i < last; i += 1) {
    nearer(i, 1);
  }
  for (let i = last - 1; i > n; i -= 1) {
    nearer(i, -1);
  }
  for (let i = 0; i < far.length; i += 1) {
    bytes[4 * i] = round(127.5 + ((on(i) ? -1 : 1) * nth(far, i) * 255) / 64);
  }
  return { width: n, height: n, bytes: new Uint8Array(bytes.buffer) };
};

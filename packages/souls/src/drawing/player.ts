// One Soul, drawn on the shared sheet: the clock tells how it feels, the caller how it stands, and
// this puts body, arms and head where they belong. Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import type { ArmPose } from "./arm.ts";
import {
  edges,
  bodyOf,
  distances,
  paintAura,
  paintBody,
  paintEdge,
} from "./bodies.ts";
import { buildOf, outlineOf, souls } from "./build.ts";
import type { Crown, SoulName } from "./build.ts";
import { createClock } from "./clock.ts";
import type { Bearing, Face } from "./clock.ts";
import { BALL, LIST, packed } from "./head.ts";
import type { Numbers } from "./head.ts";
import { limb, newLimb } from "./limbs.ts";
import type { Limb } from "./limbs.ts";
import { blend, nth, rgb } from "./numbers.ts";
import type { Box, Colours, Four, Matrix, Pair, Rgb } from "./numbers.ts";
import { pace } from "./pace.ts";
import { has, light, room, run, shade, stamp, texture } from "./sheet.ts";

const { sin, cos, abs, max, min, sqrt, hypot, floor, ceil } = Math;
const clamp = (n: number, low: number, high: number): number =>
  max(low, min(high, n));
const pearl = rgb("#fffef6");
const shine = rgb("#fff9fa");
/** What the shader knows a crown by, where one stands on the head. */
const crowns: Partial<Record<Crown, number>> = {
  curl: 1,
  wing: 2,
  sprig: 3,
  cloud: 4,
  flame: 5,
};
/** How far above its middle a head reaches, its crown included. */
const tops: Partial<Record<Crown, number>> = {
  curl: 190,
  sprig: 189,
  flame: 205,
  cloud: 148,
  wing: 148,
};

/** Whether Souls hold still here: less motion is asked for, or the computer can't keep up with them. */
export const motionless = (): boolean =>
  pace.still || matchMedia("(prefers-reduced-motion: reduce)").matches;

// The head's six colours, crown to chin, out of a Soul's own four.
const rampOf = (gold: Rgb, mint: Rgb, blue: Rgb, violet: Rgb): Rgb[] => {
  const third = blend(mint, blue, 0.83);
  const parts = [
    [gold, blend(mint, blue, 0.16)],
    [blend(mint, blue, 0.16), third],
    [third, blend(blue, violet, 0.53)],
  ] as const;
  return Array.from({ length: 6 }, (_, i) => {
    const at = 0.6 * i;
    const k = min(2, floor(at));
    const [from, to] = parts[k] ?? parts[2];
    return blend(from, to, at - k);
  });
};

/** What a Soul is drawn as: whose shape it has, and its colours. */
export interface SoulDesign {
  soul: SoulName;
  /** From its light to its shade. */
  colours: Colours;
}

/** Tells a list the shader reads what each number is now. */
const fill = (
  list: Float32Array,
  numbers: Partial<Record<string, number | readonly number[]>>
) => {
  for (const { name, at, size, many } of packed) {
    const value = numbers[name];
    if (typeof value === "number") {
      list[at] = value;
    } else if (value !== undefined) {
      for (let j = 0; j < many; j += 1) {
        for (let k = 0; k < size; k += 1) {
          list[at + 4 * j + k] = nth(value, j * size + k);
        }
      }
    }
  }
};

/** The colour that begins at `i`. */
const colourAt = (list: readonly number[], i: number): Rgb => [
  nth(list, i),
  nth(list, i + 1),
  nth(list, i + 2),
];

const drawArm = (px: number, { list, box }: Limb) => {
  const k = px / 512;
  const [left, up, right, down] = box;
  list[2] = px;
  shade("limb", list, [left * k, up * k, (right - left) * k, (down - up) * k]);
};

/**
 * `aura`: how strong the light round its head is, 0 to 1. `spacing`: how far apart its eyes stand.
 * `pose(u)` changes the numbers of a frame. Where Souls hold still (`motionless`) it does by itself.
 */
export const createPlayer = (
  { soul, colours }: SoulDesign,
  {
    aura: mist,
    spacing,
    pose,
  }: { aura: number; spacing: number; pose: (u: Numbers) => void }
) => {
  const [crown, form] = souls[soul];
  const gold = rgb(colours[0]);
  const mint = rgb(colours[1]);
  const blue = rgb(colours[2]);
  const violet = rgb(colours[3]);
  const build = buildOf(soul, spacing);
  const { range, picture } = outlineOf(build);
  const clock = createClock(build, {
    ramp: rampOf(gold, mint, blue, violet),
    spikiness: 0.38,
    still: motionless(),
  });
  const body = bodyOf(form);
  const { tall, span } = body;
  const top = tops[crown] ?? 133;
  const sy = (408 * (soul === "cairn" ? 0.26 : 0.36)) / (top + 133);
  const headH = sy * 266;
  const faceY = -200 + sy * top;
  const widest = crown === "cloud" ? 169 : 184;
  const names = {
    body: `body ${form}${colours.join(",")}`,
    aura: `aura ${colours.join(",")}`,
    edge: `edge ${form}`,
    far: `far ${form}`,
    outline: `outline ${crown}`,
  };
  let u = clock.step(0);
  const list = new Float32Array(LIST);
  /** Where its body stands, and its head. */
  const B: Matrix = [0, 0, 0, 0, 0, 0];
  const H: Matrix = [0, 0, 0, 0, 0, 0];
  /** How far it is a ball, and how much of its body is still to be seen then. */
  let ball = 0;
  let solid = 1;
  /** Half as wide its head is, and half as high; and how many pixels one of the shader's units is. */
  let rr = 0;
  let hh = 0;
  let unit = 0;

  /** Where the head is and how big, in the Soul's own square of `px` pixels. */
  const layHead = (px: number) => {
    const s = px / 512;
    const [hx, hy, pivot] = u.uHead;
    const [, pitch, roll] = u.uTurn;
    ball = u.ball ?? 0;
    solid = clamp(1 - 1.22 * ball, 0, 1);
    const loose = 1 - ball;
    const z = tall ? 1 - 0.05 * loose : 1;
    const own = min((headH * 0.5) / hy, widest / hx) * loose;
    const size = own + (ball * 95) / BALL;
    const x = (u.uReach[0] * 362 + u.uSway * 380 * 0.58) * loose;
    const y =
      (faceY -
        u.uReach[1] * 380 -
        u.uBreath * 2 -
        hy * (u.uTall - 1) * size * 0.38 -
        pivot * size * (1 - cos(pitch) * cos(roll))) *
      loose;
    H[0] = s * z;
    H[3] = s * z;
    H[4] = s * (256 + z * x);
    H[5] = s * (256 + z * y);
    rr = hx * own + 95 * ball;
    hh = hy * own + 95 * ball;
    unit = size * s * z;
  };
  /** Nothing of the head reaches past this circle (the shader's own bound). */
  const reach = (): number => {
    const [hx, hy, hz, hw] = u.uHead;
    return (
      ceil(
        unit *
          (1.2 * hypot(hx * max(u.uWide[0], 1.04 * hw), hy * max(u.uTall, 1)) +
            0.4 * abs(hz) +
            u.uFur +
            (u.uBristles > 0 ? 0.24 : 0.04))
      ) + 2
    );
  };
  /** Where a point of the body is. */
  const onBody = (x: number, y: number): Pair => [
    B[0] * x + B[2] * y + B[4],
    B[3] * y + B[5],
  ];
  /** How the shader finds the body under the coat. */
  const coatOn = (px: number) => {
    const det = B[0] * B[3];
    const k = px / (448 * det);
    const across = B[3] * k;
    const down = -B[0] * k;
    return {
      uTorso: [across, B[2] * k, 0, down],
      uFit: [
        (448 * sqrt(abs((px / 448) ** 2 / (across * down)))) / unit,
        0.5 + (-B[3] * B[4] - B[2] * (px - B[5])) / (448 * det),
        0.5 + (B[0] * (px - B[5])) / (448 * det) - (tall ? 146 : 96) / 448,
        solid,
      ],
    };
  };
  /** The head, and with `coat` the fine hair on the body, over the rectangle given. */
  const drawHead = (px: number, over: Box, coat: boolean) => {
    fill(list, {
      ...u,
      ...(coat ? coatOn(px) : {}),
      uRes: [px, px],
      uUnit: unit,
      uCentre: [(H[4] - px / 2) / unit, (px / 2 - H[5]) / unit],
      uCrown: crowns[crown] ?? 0,
      uMist: mist,
      uRange: range,
    });
    shade(
      ball > 0 ? "ball" : "head",
      list,
      over,
      texture(names.outline, () => picture),
      coat ? texture(names.far, () => distances(body)) : null
    );
  };

  // Everything the figure needs, made one picture at a time as long as there is time in this frame.
  const needs = [
    [names.far, () => distances(body)] as const,
    [names.body, () => paintBody(body, colours)] as const,
    [names.aura, () => paintAura(colours)] as const,
    ...(body.tall ? [[names.edge, () => paintEdge(body.form)] as const] : []),
  ];
  const bodyReady = (): boolean =>
    needs.every(([name, make]) => {
      if (has(name)) {
        return true;
      }
      if (!room()) {
        return false;
      }
      texture(name, make);
      return true;
    });

  // The whole figure. First where everything is, so that only that part of the sheet is taken.
  const arms: readonly [Limb, Limb] = [newLimb(), newLimb()];
  let rect: Box = [0, 0, 0, 0];
  /** Its arms are to be seen. */
  let armed = !tall;
  const grow = (x: number, y: number, X: number, Y: number) => {
    rect = [min(rect[0], x), min(rect[1], y), max(rect[2], X), max(rect[3], Y)];
  };
  /** The rectangle, as the body stands. */
  const growBody = (x: number, y: number, w: number, h: number) => {
    const a = B[0] * x + B[2] * y;
    const b = B[0] * (x + w) + B[2] * y;
    const c = B[0] * x + B[2] * (y + h);
    const d = B[0] * (x + w) + B[2] * (y + h);
    grow(
      min(a, b, c, d) + B[4],
      B[3] * y + B[5],
      max(a, b, c, d) + B[4],
      B[3] * (y + h) + B[5]
    );
  };
  const layBody = (px: number) => {
    layHead(px);
    const s = px / 512;
    const z = H[0] / s;
    const [hx, hy] = u.uHead;
    const bodyX = u.uSway * 380;
    const deltaX = u.uReach[0] * 362;
    const deltaY = -u.uReach[1] * 380;
    const base =
      faceY +
      min(sy * 92, (141 * hy) / hx) +
      deltaY * 0.52 +
      u.uSag * 345 -
      u.uBreath * 1.5;
    const k = (bodyX - deltaX) * 0.0016;
    // It goes up into the ball: narrower, and lower still.
    const X = s * z * (1 - 0.7 * ball);
    const Y = s * z * (1 - 0.86 * ball);
    const Sx = clamp(u.uWide[1], 0.84, 1.12);
    const Sy = (218 - base) / (tall ? 306 : 194);
    B[0] = X * Sx;
    B[2] = X * k * Sy;
    B[3] = Y * Sy;
    B[4] = s * 256 + X * (bodyX + deltaX * 0.46 - bodyX * 0.7);
    B[5] = s * 256 + Y * base;
    rect = [1e4, 1e4, -1e4, -1e4];
    const r = reach();
    grow(H[4] - r, H[5] - r, H[4] + r, H[5] + r);
    const a = ((232 * rr) / 140) * H[0] * 1.1;
    grow(H[4] - a, H[5] - a, H[4] + a, H[5] + a);
    armed = !tall && ball < 0.6;
    if (solid === 0) {
      return;
    }
    if (tall) {
      growBody(-212, -54, 424, 400);
    } else {
      growBody(-152, -37, 304, 266);
    }
  };
  const layArm = (
    px: number,
    to: Limb,
    arm: ArmPose,
    side: -1 | 1,
    hue: readonly [Rgb, Rgb, Rgb]
  ) => {
    if (body.tall || !armed) {
      return;
    }
    const k = 512 / px;
    const [X, Y] = onBody(side * body.armX, 96 - body.armY);
    limb(
      to,
      arm,
      {
        x: X * k,
        y: Y * k,
        side,
        scale: H[0] * k * (1 - 0.7 * ball),
      },
      [...hue, pearl]
    );
    const [left, up, right, down] = to.box;
    grow(left / k, up / k, right / k, down / k);
  };
  /**
   * What of its square it fills, in whole pixels. `poses`: both arms as they stand. `tones`: the three
   * colours those have now.
   */
  const measureFigure = (
    px: number,
    poses: readonly [ArmPose, ArmPose],
    tones: readonly Rgb[]
  ): Box => {
    layBody(px);
    const [base = blue, middle = mint, tip = gold] = tones;
    layArm(px, arms[0], poses[0], -1, [base, base, base]);
    layArm(px, arms[1], poses[1], 1, [middle, middle, tip]);
    const x = clamp(floor(rect[0]), 0, px);
    const y = clamp(floor(rect[1]), 0, px);
    return [
      x,
      y,
      max(1, clamp(ceil(rect[2]), 0, px) - x),
      max(1, clamp(ceil(rect[3]), 0, px) - y),
    ];
  };
  /** `apart`: how far its arms have come off its sides. */
  const drawBody = (apart: number) => {
    const own = texture(names.body, () => paintBody(body, colours));
    if (!body.tall) {
      stamp(B, own, -152, -37, 304, 266, solid);
      return;
    }
    stamp(B, own, -212, -54, 424, 400, solid);
    // A narrow shoulder highlight moves behind the torso's main rhythm.
    const long = body.form === "longneck";
    const q = long ? 0.68 : 1;
    for (const side of [-1, 1]) {
      const up = (long ? 72 : 0) + q * side * (3 * u.uBreath + u.uTurn[2] * 18);
      const w = (side * span) / 100;
      const at: Matrix = [
        B[0] * w,
        0,
        B[2] * q,
        B[3] * q,
        B[4] + B[2] * up,
        B[5] + B[3] * up,
      ];
      stamp(
        at,
        texture(names.edge, () => paintEdge(body.form)),
        edges[body.form] - 15,
        43,
        40,
        220,
        solid * (1 - apart)
      );
    }
    light(
      B,
      8 * cos(u.uFlowed[0]),
      long ? 137 : 88,
      span * 0.56,
      113,
      mint,
      84 / 255,
      solid,
      "over"
    );
  };
  /** The colours a feeling floods the body with, out of those the head has now. */
  const floodOf = () => ({
    cap: colourAt(u.uRamp, 0),
    face: colourAt(u.uRamp, 9),
    chin: colourAt(u.uRamp, 15),
    foot: colourAt(u.uPatchColor, 27),
    low: colourAt(u.uPatchColor, 0),
    middle: colourAt(u.uPatchColor, 12),
  });
  const drawFlood = (
    { cap, face, chin, foot, low, middle }: ReturnType<typeof floodOf>,
    much: number
  ) => {
    const h = tall ? 302 : 196;
    const w = span;
    const slide = sin(u.uFlowed[0] * 1.3) * w * 0.15;
    const k = much * 0.78;
    run(
      B,
      [-w * 0.58 + slide, h, w * 0.52 + slide, 0],
      [
        [0, foot],
        [0.24, low],
        [0.53, middle],
        [0.79, face],
        [1, cap],
      ],
      -240,
      -105,
      480,
      500,
      much,
      "atop"
    );
    const soft = (
      x: number,
      y: number,
      wide: number,
      high: number,
      colour: Rgb,
      strength: number
    ) => {
      light(B, x, y, wide, high, colour, strength / 255, k, "atop");
    };
    soft(slide + 12, h * 0.27, 1.12 * w, h * 0.5, cap, 176);
    soft(-0.38 * w, h * 0.73, w, h * 0.48, chin, 206);
    soft(w * 0.27 + slide, h * 0.26, w * 0.76, h * 0.42, shine, 126);
    soft(w * 0.1, h * 0.08, w * 0.43, h * 0.19, chin, 229);
    soft(-w * 0.82, h * 0.53, w * 0.38, h * 0.61, foot, 192);
    soft(w * 0.86, h * 0.54, w * 0.32, h * 0.65, cap, 175);
  };
  return {
    /** Shows a feeling in how it stands. */
    feel: (name: Bearing | Face): void => {
      clock.feel(name, 0.38);
    },
    /** Runs its clock, looking to `direction`, and poses it. */
    step: (dt: number, direction?: { x: number; y: number }): void => {
      u = clock.step(dt, direction);
      pose(u);
    },
    /** Where its head is in a square of `px` pixels: its middle, its scale, half its size, and how far it reaches. */
    measureHead: (px: number) => {
      layHead(px);
      return { x: H[4], y: H[5], scale: H[0], rr, hh, reach: reach() };
    },
    drawHead: (px: number, over: Box): void => {
      layHead(px);
      drawHead(px, over, false);
    },
    bodyReady,
    measureFigure,
    /**
     * Where a tall one's arms lie along its sides, the left one first, and its middle at the shoulders and at the foot, in a
     * square of 512.
     */
    sides: () => {
      layBody(512);
      const w = span / 100;
      const arm = (side: -1 | 1) => ({
        shoulder: onBody(side * 62 * w, 100),
        elbow: onBody(side * 78 * w, 158),
        wrist: onBody(side * 70 * w, 214),
        thick: B[0] * 13 * w,
      });
      const trunk: Four = [...onBody(0, 96), ...onBody(0, 300)];
      return { arms: [arm(-1), arm(1)] as const, trunk };
    },
    /** `felt`: how far a feeling has coloured it. `apart`: how far a tall one's arms have come off its sides. */
    drawFigure: (px: number, box: Box, felt: number, apart = 0): void => {
      const on = felt > 0.004;
      const much = on ? felt : 0;
      const flood = floodOf();
      if (solid > 0) {
        drawBody(apart);
        if (on) {
          drawFlood(flood, much);
        }
      }
      light(
        H,
        -u.uTurn[0] * rr * 0.22,
        hh * 0.81,
        rr * 0.98,
        hh * 0.53,
        on ? flood.chin : violet,
        135 / 255,
        1,
        "atop"
      );
      const { 2: roll } = u.uTurn;
      const c = cos(-roll * (1 - ball)) * H[0];
      const s = sin(-roll * (1 - ball)) * H[0];
      const X = rr / 140;
      const Y = hh / 132;
      const E: Matrix = [c * X, s * X, -s * Y, c * Y, H[4], H[5]];
      stamp(
        E,
        texture(names.aura, () => paintAura(colours)),
        -232,
        -234,
        464,
        468,
        mist * 0.68 * (1 - much)
      );
      if (on) {
        const k = mist * much * 0.72;
        light(E, -21, 16, 194, 194, flood.face, 224 / 255, k, "over");
        light(E, 21, -24, 196, 184, flood.cap, 192 / 255, k, "over");
      }
      drawHead(px, box, true);
      if (armed) {
        for (const arm of arms) {
          drawArm(px, arm);
        }
      }
    },
  };
};
export type Player = ReturnType<typeof createPlayer>;

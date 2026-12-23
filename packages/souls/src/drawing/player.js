// One Soul, drawn on the shared sheet: the clock tells how it feels, the caller how it stands, and
// this puts body, arms and head where they belong. Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import {
  bodyOf,
  distances,
  edgeOf,
  paintAura,
  paintBody,
  paintEdge,
} from "./bodies.js";
import { buildOf, outlineOf, souls } from "./build.js";
import { createClock } from "./clock.js";
import { LIST, packed } from "./head.js";
import { limb, newLimb } from "./limbs.js";
import { has, light, room, run, shade, stamp, texture } from "./sheet.js";

const { sin, cos, abs, max, min, sqrt, hypot, floor, ceil } = Math;
const clamp = (n, lo = -1, hi = 1) => max(lo, min(hi, n));
const rgb = (hex) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
const blend = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const pearl = rgb("#fffef6");
const shine = rgb("#fff9fa");
const crowns = { sweep: 1, curl: 2, wing: 3, sprig: 4, cloud: 5, flame: 6 };
const tops = { curl: 190, sprig: 189, flame: 205, cloud: 148, wing: 148 };

export const reduced = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;
// The head's six colours, crown to chin, out of a Soul's own four.
function rampOf([gold, mint, blue, violet]) {
  const along = [
    gold,
    blend(mint, blue, 0.16),
    blend(mint, blue, 0.83),
    blend(blue, violet, 0.53),
  ];
  return Array.from({ length: 6 }, (_, i) => {
    const at = 0.6 * i;
    const k = min(2, floor(at));
    return blend(along[k], along[k + 1], at - k);
  });
}
/**
 * `soul`: whose shape it has. `tint`: its four colours, light to dark. `aura`: how strong the light round its head is, 0 to 1.
 * `spacing`: how far apart its eyes stand. `pose(u)` sets the numbers for this frame. Under reduced motion it holds still by itself.
 */
export function createPlayer(
  { soul, colours: tint, aura: mist, spacing },
  pose
) {
  const [crown, form] = souls[soul];
  const [gold, mint, blue, violet] = tint.map(rgb);
  const build = buildOf(soul, spacing);
  const { range, picture } = outlineOf(build);
  const clock = createClock(build, {
    ramp: rampOf([gold, mint, blue, violet]),
    spikiness: 0.38,
    still: reduced(),
  });
  const body = bodyOf(form);
  const { tall, span } = body;
  const top = tops[crown] ?? 133;
  const shape = crowns[crown] ?? 0;
  const sy = (408 * (soul === "cairn" ? 0.26 : 0.36)) / (top + 133);
  const headH = sy * 266;
  const faceY = -200 + sy * top;
  const names = {
    body: `body ${form}${tint}`,
    aura: `aura ${tint}`,
    edge: `edge ${form}`,
    far: `far ${form}`,
    outline: `outline ${crown}`,
  };
  const u = {};
  const list = new Float32Array(LIST);
  const B = [0, 0, 0, 0, 0, 0];
  const H = [0, 0, 0, 0, 0, 0];
  const T = [0, 0, 0, 0, 0, 0];
  const E = [0, 0, 0, 0, 0, 0];
  const me = {
    u,
    box: [0, 0, 0, 0],
    H,
    feel(f) {
      clock.feel(f, 0.38);
    },
    /** Runs its clock, and keeps its numbers, posed, in `u`. */
    step(dt, direction) {
      clock.step(dt, direction, u);
      pose(u);
    },
  };
  // Where the head is and how big, in the Soul's own square of `px` pixels.
  me.head = (px) => {
    const s = px / 512;
    const [hx, hy] = u.uHead;
    const [yaw, pitch, roll] = u.uTurn;
    const z = tall ? 0.95 : 1;
    const size = min((headH * 0.5) / hy, (crown === "cloud" ? 169 : 184) / hx);
    const x = u.uReach[0] * 362 + u.uSway * 380 * 0.58;
    const y =
      faceY -
      u.uReach[1] * 380 -
      u.uBreath * 2 -
      hy * (u.uTall - 1) * size * 0.38 -
      u.uHead[2] * size * (1 - cos(pitch) * cos(roll));
    H[0] = H[3] = s * z;
    H[4] = s * (256 + z * x);
    H[5] = s * (256 + z * y);
    me.rr = hx * size;
    me.hh = hy * size;
    me.unit = size * s * z;
    return me;
  };
  // Nothing of the head reaches past this circle (the shader's own bound).
  me.reach = () => {
    const [hx, hy, hz, hw] = u.uHead;
    return (
      ceil(
        me.unit *
          (1.2 * hypot(hx * max(u.uWide[0], 1.04 * hw), hy * max(u.uTall, 1)) +
            0.4 * abs(hz) +
            u.uFur +
            0.04)
      ) + 2
    );
  };
  // The head, and with `coat` the fine hair on the body, over the rectangle given.
  me.drawHead = (px, x, y, w, h, coat) => {
    u.uRes = [px, px];
    u.uUnit = me.unit;
    u.uCentre = [(H[4] - px / 2) / me.unit, (px / 2 - H[5]) / me.unit];
    u.uCrown = shape;
    u.uMist = mist;
    u.uRange = range;
    if (coat) {
      const det = B[0] * B[3];
      const k = px / (448 * det);
      u.uTorso = [B[3] * k, B[2] * k, 0, -B[0] * k];
      u.uFit = [
        (448 * sqrt(abs((px / 448) ** 2 / (u.uTorso[0] * u.uTorso[3])))) /
          me.unit,
        0.5 + (-B[3] * B[4] - B[2] * (px - B[5])) / (448 * det),
        0.5 + (B[0] * (px - B[5])) / (448 * det) - (tall ? 146 : 96) / 448,
        1,
      ];
    }
    for (let i = 1; i < packed.length; i++) {
      const [name, at, n, many] = packed[i];
      const v = u[name];
      if (v === undefined) {
        continue;
      }
      if (n === 1 && many === 1) {
        list[at] = v;
      } else {
        for (let j = 0; j < many; j++)
          for (let k = 0; k < n; k++) list[at + 4 * j + k] = v[j * n + k];
      }
    }
    shade(
      "head",
      list,
      x,
      y,
      w,
      h,
      texture(names.outline, () => picture),
      coat ? texture(names.far, () => distances(body)) : null
    );
  };
  // Everything it needs, made one picture at a time as long as there is time in this frame.
  const needs = [
    ["far", () => distances(body)],
    ["body", () => paintBody(body, tint)],
    ["aura", () => paintAura(tint)],
    ...(tall ? [["edge", () => paintEdge(form)]] : []),
  ];
  me.bodyReady = () => {
    for (const [k, make] of needs) {
      if (!has(names[k])) {
        if (!room()) return false;
        texture(names[k], make);
      }
    }
    return true;
  };

  // The whole figure. First where everything is, so that only that part of the sheet is taken.
  const arms = [newLimb(), newLimb()];
  const rect = [0, 0, 0, 0];
  const grow = (x, y, X, Y) => {
    if (x < rect[0]) {
      rect[0] = x;
    }
    if (y < rect[1]) {
      rect[1] = y;
    }
    if (X > rect[2]) {
      rect[2] = X;
    }
    if (Y > rect[3]) {
      rect[3] = Y;
    }
  };
  const span4 = (m, x, y, w, h) => {
    const a = m[0] * x + m[2] * y;
    const b = m[0] * (x + w) + m[2] * y;
    const c = m[0] * x + m[2] * (y + h);
    const d = m[0] * (x + w) + m[2] * (y + h);
    grow(
      min(a, b, c, d) + m[4],
      m[3] * y + m[5],
      max(a, b, c, d) + m[4],
      m[3] * (y + h) + m[5]
    );
  };
  me.layBody = (px) => {
    me.head(px);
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
    const Sx = clamp(u.uWide[1], 0.84, 1.12);
    const Sy = (218 - base) / (tall ? 306 : 194);
    B[0] = s * z * Sx;
    B[2] = s * z * k * Sy;
    B[3] = s * z * Sy;
    B[4] = s * (256 + z * (bodyX + deltaX * 0.46 - bodyX * 0.7));
    B[5] = s * (256 + z * base);
    rect[0] = rect[1] = 1e4;
    rect[2] = rect[3] = -1e4;
    const r = me.reach();
    grow(H[4] - r, H[5] - r, H[4] + r, H[5] + r);
    const a = ((232 * me.rr) / 140) * H[0] * 1.1;
    grow(H[4] - a, H[5] - a, H[4] + a, H[5] + a);
    if (tall) {
      span4(B, -212, -54, 424, 400);
    } else {
      span4(B, -152, -37, 304, 266);
    }
  };
  me.fold = (px) => {
    // the box: whole pixels, within the square
    const b = me.box;
    b[0] = clamp(floor(rect[0]), 0, px);
    b[1] = clamp(floor(rect[1]), 0, px);
    b[2] = max(1, clamp(ceil(rect[2]), 0, px) - b[0]);
    b[3] = max(1, clamp(ceil(rect[3]), 0, px) - b[1]);
  };
  /** `limbs`: both arms as they stand. `colours`: the three they have while a feeling turns them, else null. */
  me.measureFigure = (px, limbs, colours) => {
    me.layBody(px);
    if (!tall) {
      for (let i = 0; i < 2; i++) {
        const side = 2 * i - 1,
          k = 512 / px,
          x = side * body.armX,
          y = 96 - body.armY,
          l = limbs[i],
          [base, mid, hi] = colours ?? own;
        hue[0] = hue[1] = i ? mid : base;
        hue[2] = i ? hi : base;
        limb(
          arms[i],
          l,
          side,
          (B[0] * x + B[2] * y + B[4]) * k,
          (B[3] * y + B[5]) * k,
          H[0] * k,
          hue
        );
        const b = arms[i].box;
        grow(b[0] / k, b[1] / k, b[2] / k, b[3] / k);
      }
    }
    me.fold(px);
  };
  const own = [blue, mint, gold];
  const hue = [mint, mint, gold, pearl];
  function drawArm(px, i) {
    const { list: l, box: b } = arms[i];
    const k = px / 512;
    l[2] = px;
    shade("limb", l, b[0] * k, b[1] * k, (b[2] - b[0]) * k, (b[3] - b[1]) * k);
  }
  /** `felt`: how far a feeling has coloured it. */
  me.drawFigure = (px, felt) => {
    const on = felt > 0.004;
    const mixed = on ? felt : 0;
    const flow = u.uFlowed[0];
    const ramp = u.uRamp;
    const patch = u.uPatchColor;
    const at = (p, i) => [p[i], p[i + 1], p[i + 2]];
    const roll = u.uTurn[2];
    if (tall) {
      stamp(B, texture(names.body), -212, -54, 424, 400);
      // A narrow shoulder highlight moves behind the torso's main rhythm.
      const long = body.form === "longneck";
      const q = long ? 0.68 : 1;
      const a = edgeOf(body.form);
      for (const side of [-1, 1]) {
        const up = (long ? 72 : 0) + q * side * (3 * u.uBreath + roll * 18);
        const w = (side * span) / 100;
        T[0] = B[0] * w;
        T[2] = B[2] * q;
        T[3] = B[3] * q;
        T[4] = B[4] + B[2] * up;
        T[5] = B[5] + B[3] * up;
        stamp(T, texture(names.edge), a - 15, 43, 40, 220);
      }
      light(
        B,
        8 * cos(flow),
        long ? 137 : 88,
        span * 0.56,
        113,
        mint,
        84 / 255,
        1,
        "over"
      );
    } else {
      stamp(B, texture(names.body), -152, -37, 304, 266);
    }
    const cap = at(ramp, 0);
    const face = at(ramp, 9);
    const chin = at(ramp, 15);
    if (on) {
      const h = tall ? 302 : 196;
      const w = tall ? span : 88;
      const slide = sin(flow * 1.3) * w * 0.15;
      const foot = at(patch, 27);
      const k = mixed * 0.78;
      run(
        B,
        [-w * 0.58 + slide, h, w * 0.52 + slide, 0],
        [
          [0, foot],
          [0.24, at(patch, 0)],
          [0.53, at(patch, 12)],
          [0.79, face],
          [1, cap],
        ],
        -240,
        -105,
        480,
        500,
        mixed,
        "atop"
      );
      light(
        B,
        slide + 12,
        h * 0.27,
        1.12 * w,
        h * 0.5,
        cap,
        176 / 255,
        k,
        "atop"
      );
      light(B, -0.38 * w, h * 0.73, w, h * 0.48, chin, 206 / 255, k, "atop");
      light(
        B,
        w * 0.27 + slide,
        h * 0.26,
        w * 0.76,
        h * 0.42,
        shine,
        126 / 255,
        k,
        "atop"
      );
      light(
        B,
        w * 0.1,
        h * 0.08,
        w * 0.43,
        h * 0.19,
        chin,
        229 / 255,
        k,
        "atop"
      );
      light(
        B,
        -w * 0.82,
        h * 0.53,
        w * 0.38,
        h * 0.61,
        foot,
        192 / 255,
        k,
        "atop"
      );
      light(
        B,
        w * 0.86,
        h * 0.54,
        w * 0.32,
        h * 0.65,
        cap,
        175 / 255,
        k,
        "atop"
      );
    }
    const { rr, hh } = me;
    light(
      H,
      -u.uTurn[0] * rr * 0.22,
      hh * 0.81,
      rr * 0.98,
      hh * 0.53,
      on ? chin : violet,
      135 / 255,
      1,
      "atop"
    );
    if (mist > 0) {
      const c = cos(-roll) * H[0];
      const s = sin(-roll) * H[0];
      const X = rr / 140;
      const Y = hh / 132;
      E[0] = c * X;
      E[1] = s * X;
      E[2] = -s * Y;
      E[3] = c * Y;
      E[4] = H[4];
      E[5] = H[5];
      stamp(
        E,
        texture(names.aura),
        -232,
        -234,
        464,
        468,
        mist * 0.68 * (1 - mixed)
      );
      if (on) {
        light(
          E,
          -21,
          16,
          194,
          194,
          face,
          224 / 255,
          mist * mixed * 0.72,
          "over"
        );
        light(
          E,
          21,
          -24,
          196,
          184,
          cap,
          192 / 255,
          mist * mixed * 0.72,
          "over"
        );
      }
    }
    const b = me.box;
    me.drawHead(px, b[0], b[1], b[2], b[3], true);
    if (!tall) {
      drawArm(px, 0);
      drawArm(px, 1);
    }
  };
  return me;
}

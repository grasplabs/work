import { clamp, ease, ink, mix, preset } from "./engine.ts";
import type { Expression, Part, Parts, Rgb } from "./engine.ts";

// The Orb on a 2D canvas, pixel by pixel: the Orb kit's software renderer
// (Orb-Kit/Web/orb-agent.js, `orbPainter`), its maths as they are, in a
// few named steps. The stage uses it where a browser has no WebGL 2, or
// loses it.

const { sqrt, max, min, abs, floor, round } = Math;

const depth = preset.depth * 0.00055;
const glow = preset.glow * 0.01;
const rim = preset.rim * 0.01;
const spacing = preset.spacing * 0.00251;
const maxBlend = 0.31;

/** The surface under one pixel: the sphere it belongs to, blended at a seam. */
interface Surface {
  b: Part;
  tint: Rgb;
  mixColor: Rgb | null;
  amount: number;
  dx: number;
  dy: number;
  q: number;
  seam: number;
}

/** How far each sphere reaches across one row, left to right, in the Orb's units. */
const rowSpan = (
  parts: readonly Part[],
  qs: number[],
  py: number,
  aa: number
) => {
  let left = 3;
  let right = -3;
  for (const [j, b] of parts.entries()) {
    const dy = py - b.y;
    const q = b.rad - dy * dy;
    qs[j] = q;
    if (q >= -(maxBlend * 0.3 + aa * 3)) {
      const width = sqrt(max(0, q + maxBlend * 0.3 + aa * 3));
      left = min(left, b.x - width);
      right = max(right, b.x + width);
    }
  }
  return { left, right };
};

/** The sphere under a pixel, the main orb's blended smoothly into a sub-agent's. */
const surfaceAt = (
  parts: readonly Part[],
  qs: readonly number[],
  px: number,
  py: number
): Surface | undefined => {
  const [first] = parts;
  if (first === undefined) {
    return undefined;
  }
  const dx = px - first.x;
  const at: Surface = {
    b: first,
    tint: first.color,
    mixColor: null,
    amount: 0,
    dx,
    dy: py - first.y,
    q: (qs[0] ?? 0) - dx * dx,
    seam: 0,
  };
  let peak = at.q;
  for (const [i, c] of parts.entries()) {
    if (i === 0) {
      continue;
    }
    const u = px - c.x;
    const v = (qs[i] ?? 0) - u * u;
    const { blend } = c;
    if (v > peak) {
      peak = v;
      at.b = c;
    }
    if (abs(at.q - v) < blend) {
      const h = 0.5 + (0.5 * (v - at.q)) / blend;
      at.q += (v - at.q) * h + blend * h * (1 - h);
      at.mixColor = c.color;
      at.amount = h;
      at.dx += (u - at.dx) * h;
      at.dy += (py - c.y - at.dy) * h;
      at.seam = max(at.seam * (1 - h), 4 * h * (1 - h));
    } else if (v > at.q) {
      at.seam = 0;
      at.tint = c.color;
      at.mixColor = null;
      at.q = v;
      at.dx = u;
      at.dy = py - c.y;
    }
  }
  return at;
};

/** The shell's colour at a pixel: its pigment, shaded, with its sheen. */
const shellAt = (at: Surface, nx: number, ny: number, nz: number) => {
  // Saturated core, broad softbox, pink transmissive edge and a cool lower bounce.
  const diffuse = clamp(0.54 - 0.25 * nx + 0.39 * ny + 0.12 * nz);
  const l = clamp(0.53 * ny - 0.43 * nx + 0.716 * nz);
  const l8 = l ** 8;
  const fresnel = 1 - nz;
  const f2 = fresnel * fresnel;
  // The kit's matte finish; its glossy one, never used here, is left out.
  const shine =
    rim * (0.57 * f2 + 0.18 * fresnel + 0.11 * ny * fresnel) +
    (0.052 + 0.058 * preset.finish) * l8;
  const shade = 0.896 + 0.175 * diffuse - 0.072 * at.seam;
  const haze = 0.057 * (1 - diffuse) * rim;
  const { tint, mixColor, amount } = at;
  const base: Rgb =
    mixColor === null
      ? tint
      : [
          mix(tint[0], mixColor[0], amount),
          mix(tint[1], mixColor[1], amount),
          mix(tint[2], mixColor[2], amount),
        ];
  const red = base[0] * shade;
  const green = base[1] * shade;
  const blue = base[2] * shade;
  return {
    base,
    rgb: [
      red + (255 - red) * shine,
      green + (253 - green) * (shine + 0.41 * haze),
      blue + (255 - blue) * (shine + haze),
    ],
  };
};

/** One eye's slot under a pixel, in the eye's own frame. */
interface Slot {
  ex: number;
  ey: number;
  a: number;
  r: number;
  len: number;
  span: number;
  offset: number;
  d: number;
  u: number;
  v: number;
}

/** The eye slot nearest a pixel on the front of a sphere; none behind. */
const slotAt = (
  b: Part,
  expression: Expression,
  f: readonly [number, number, number]
): Slot | undefined => {
  const R = b.rotation;
  const at = (index: number) => R[index] ?? 0;
  const [fx, fy, fz] = f;
  const front = fx * at(2) + fy * at(5) + fz * at(8);
  if (front <= 0.48 || b.face <= 0.001) {
    return undefined;
  }
  const u = fx * at(0) + fy * at(3) + fz * at(6);
  const v = fx * at(1) + fy * at(4) + fz * at(7);
  const side = u < 0 ? -1 : 1;
  const ex = u - side * spacing;
  const ey = v - 0.047 - expression.shift + side * ex * expression.droop;
  const a = b.ew;
  const h = b.eh * (1 - side * expression.asym);
  const r = min(a, h);
  const len = h - r;
  const span = a - r;
  const offset = expression.bend * (1 - 2 * min(1, (ex * ex) / (a * a)));
  const yy = max(0, abs(ey - offset) - len);
  const xx = max(0, abs(ex) - span);
  return {
    ex,
    ey,
    a,
    r,
    len,
    span,
    offset,
    d: sqrt(xx * xx + yy * yy) - r,
    u,
    v,
  };
};

/** How an eye is lit at a pixel: how far it faces the camera, the pixel's size and the surface's. */
interface EyeShading {
  near: number;
  edge: number;
  nz: number;
  rotation: readonly number[];
  bend: number;
}

/** How far a pixel is round the socket's wall, -1 to 1: its bevel and lip shade by it. */
const wallOf = ({ ex, ey, r, len, span, offset }: Slot) =>
  (0.46 * (ex - clamp(ex, -span, span)) -
    0.82 * (ey - offset - clamp(ey - offset, -len, len))) /
  r;

/** The eye's glow and the socket's bevel over the shell's colour at a pixel. */
const glowOver = (rgb: readonly number[], slot: Slot, near: number) => {
  const { d } = slot;
  const [er, eg, eb] = ink;
  const aura =
    glow *
    near *
    (0.225 / (1 + 175 * d * d) + 0.107 / (1 + 39 * d * d)) *
    clamp(3.2 - 10 * d);
  const line = clamp(1 - abs(d - 0.017) / 0.029);
  const bevel = depth * near * line * line * (2.25 - 2.95 * wallOf(slot));
  return [
    (rgb[0] ?? 0) + (er - (rgb[0] ?? 0)) * aura,
    (rgb[1] ?? 0) + (eg - (rgb[1] ?? 0)) * aura,
    (rgb[2] ?? 0) + (eb - (rgb[2] ?? 0)) * aura,
  ].map((c) => c * (1 - bevel));
};

/** The eye's lip and recessed lens over what the glow left at a pixel inside it. */
const lensOver = (
  out: readonly number[],
  base: Rgb,
  slot: Slot,
  shading: EyeShading
) => {
  const { ex, ey, a, r, len, span, d, u, v } = slot;
  const { near, edge, nz, rotation, bend } = shading;
  const [er, eg, eb] = ink;
  const wall = wallOf(slot);
  const shift = depth / max(0.19, nz);
  const du = ex - shift * ((rotation[6] ?? 0) - u * nz);
  const dv = ey - shift * ((rotation[7] ?? 0) - v * nz);
  const iy = max(
    0,
    abs(dv - bend * (1 - 2 * min(1, (du * du) / (a * a)))) - len
  );
  const ix = max(0, abs(du) - span);
  const inside = sqrt(ix * ix + iy * iy) - r + depth * 0.46;
  const cut = 1 - ease(-edge, edge, d);
  const gap = max(inside, d + 0.21 * depth);
  const light =
    (1 - ease(-edge - depth * 0.19, edge + depth * 0.19, gap)) * near;
  const occlusion = clamp(0.4 + 0.34 * wall + 0.18 * glow);
  const lip = cut * near * (0.59 + 0.24 * glow);
  const lightness = 1 - (0.24 - 0.13 * glow) * clamp(1 + gap / 0.043) ** 2;
  const lipped = [
    (out[0] ?? 0) + (base[0] * 0.54 + er * occlusion - (out[0] ?? 0)) * lip,
    (out[1] ?? 0) + (base[1] * 0.44 + eg * occlusion - (out[1] ?? 0)) * lip,
    (out[2] ?? 0) + (base[2] * 0.54 + eb * occlusion - (out[2] ?? 0)) * lip,
  ];
  return [
    (lipped[0] ?? 0) + (er * lightness - (lipped[0] ?? 0)) * light,
    (lipped[1] ?? 0) + (eg * lightness - (lipped[1] ?? 0)) * light,
    (lipped[2] ?? 0) + (eb * lightness - (lipped[2] ?? 0)) * light,
  ];
};

/** The eye's glow, bevel, lip and lens over the shell's colour at a pixel. */
const eyeOver = (
  rgb: readonly number[],
  base: Rgb,
  slot: Slot,
  shading: EyeShading
) => {
  const out = glowOver(rgb, slot, shading.near);
  return slot.d >= shading.edge * 2 ? out : lensOver(out, base, slot, shading);
};

/** A pixel's colour and cover, or null where nothing covers it. */
const pixelAt = (
  frame: Parts,
  qs: readonly number[],
  px: number,
  py: number,
  aa: number
): { rgb: readonly number[]; alpha: number } | null => {
  const at = surfaceAt(frame.parts, qs, px, py);
  if (at === undefined) {
    return null;
  }
  const { b, seam, dx, dy, q } = at;
  const alpha = clamp(0.5 + q / (aa * 3.1 * b.r));
  if (alpha <= 0) {
    return null;
  }
  const z = sqrt(max(0, q));
  const inv =
    seam === 0 ? b.inv : 1 / sqrt(dx * dx + dy * dy + z * z + 0.000001);
  const nz = z * inv;
  const { base, rgb } = shellAt(at, dx * inv, dy * inv, nz);
  // Transform each camera ray into the eye's local frame. Both the mouth of
  // the socket and the recessed lens have to be visible along the ray.
  const fx = (px - b.x) * b.inv;
  const fy = (py - b.y) * b.inv;
  const fz = seam ? sqrt(max(0, 1 - fx * fx - fy * fy)) : nz;
  const slot = slotAt(b, frame.fx, [fx, fy, fz]);
  if (slot === undefined || slot.d >= 0.322) {
    return { rgb, alpha };
  }
  const front =
    fx * (b.rotation[2] ?? 0) +
    fy * (b.rotation[5] ?? 0) +
    fz * (b.rotation[8] ?? 0);
  const shading = {
    near: clamp((front - 0.48) * 5) * b.face * (1 - seam),
    edge: max(0.001, aa * b.inv),
    nz,
    rotation: b.rotation,
    bend: frame.fx.bend,
  };
  return { rgb: eyeOver(rgb, base, slot, shading), alpha };
};

/** Each sphere's soft fog round it and its shadow on the ground, under what is drawn. */
const fogAndShadow = (
  ctx: CanvasRenderingContext2D,
  frame: Parts,
  s: number,
  X: number,
  Y: number
) => {
  const { parts, sx, sy } = frame;
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  ctx.translate(X, Y);
  ctx.scale(s, -s);
  for (const b of parts) {
    ctx.save();
    ctx.translate(b.x * sx, b.y * sy);
    ctx.scale(b.r * sx, b.r * sy);
    const fog = ctx.createRadialGradient(0, 0, 0.91, 0, 0, 1.34);
    const hue = b.color.map((v) => round(v)).join(",");
    fog.addColorStop(0, `rgba(${hue},.275)`);
    fog.addColorStop(0.31, `rgba(${hue},.102)`);
    fog.addColorStop(1, `rgba(${hue},0)`);
    ctx.globalAlpha = rim * b.face;
    ctx.fillStyle = fog;
    ctx.fillRect(-1.35, -1.35, 2.7, 2.7);
    ctx.restore();
    if (!frame.shadow) {
      continue;
    }
    ctx.save();
    ctx.translate(
      b.x * sx,
      -1.205 * preset.height * 0.01 + (b.r < 1 ? 0.29 + 0.24 * b.y : 0)
    );
    ctx.scale((0.89 * b.r + 0.13) * sx, 0.127 * b.r + 0.022);
    const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    sh.addColorStop(0, "#2d2734");
    sh.addColorStop(0.42, "#42364185");
    sh.addColorStop(1, "#51455500");
    const lift = b.r === 1 ? 1 - b.y * 0.9 : 0.54 - 0.28 * b.y;
    ctx.globalAlpha = clamp(
      0.0037 * preset.shadow * b.face * lift * min(1, b.r * 2.9)
    );
    ctx.fillStyle = sh;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  ctx.restore();
};

/** A painter for one canvas: it keeps its pixel buffer between frames. */
export const orbPainter = (ctx: CanvasRenderingContext2D) => {
  let buffer: ImageData | undefined;
  return (frame: Parts, s: number, X: number, Y: number): void => {
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    if (buffer === undefined || W !== buffer.width || H !== buffer.height) {
      buffer = ctx.createImageData(W, H);
    }
    const pix = buffer.data;
    pix.fill(0);
    const aa = 0.69 / s;
    const qs = frame.parts.map(() => 0);
    for (
      let y = max(0, floor(Y - s * 1.72));
      y < min(H, Y + s * 1.55);
      y += 1
    ) {
      const py = (Y - y - 0.5) / s / frame.sy;
      const { left, right } = rowSpan(frame.parts, qs, py, aa);
      const end = min(W, X + s * frame.sx * right);
      for (let x = max(0, floor(X + s * frame.sx * left)); x < end; x += 1) {
        const shown = pixelAt(frame, qs, (x - X + 0.5) / s / frame.sx, py, aa);
        if (shown !== null) {
          const j = 4 * (y * W + x);
          pix[j] = shown.rgb[0] ?? 0;
          pix[j + 1] = shown.rgb[1] ?? 0;
          pix[j + 2] = shown.rgb[2] ?? 0;
          pix[j + 3] = 255 * shown.alpha;
        }
      }
    }
    ctx.putImageData(buffer, 0, 0);
    fogAndShadow(ctx, frame, s, X, Y);
  };
};

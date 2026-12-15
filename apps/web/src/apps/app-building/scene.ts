import { ease, mix } from "../../agents/orb/engine.ts";
import type { OrbStamp } from "../../agents/orb/stage.ts";
import {
  barsPoint,
  chartPoint,
  dialPoint,
  kanbanPoint,
  loopStart,
  sceneAt,
} from "./choreography.ts";
import type { Builder } from "./choreography.ts";

interface Palette {
  accent: string;
  ink: string;
  paper: string;
}

type Pen = CanvasRenderingContext2D;

const turn = Math.PI * 2;

const wash = (color: string, percent: number) =>
  `color-mix(in srgb, ${color} ${percent}%, transparent)`;

const box = (
  ctx: Pen,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string | CanvasGradient
) => {
  if (w <= 0 || h <= 0) {
    return;
  }
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
};

const dot = (ctx: Pen, x: number, y: number, r: number, color: string) => {
  if (r <= 0) {
    return;
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, turn);
  ctx.fill();
};

const panel = (
  ctx: Pen,
  x: number,
  y: number,
  w: number,
  h: number,
  progress: number,
  { ink, paper }: Palette
) => {
  if (progress <= 0) {
    return;
  }
  ctx.save();
  ctx.globalAlpha *= progress;
  const lift = 9 * (1 - progress);
  box(ctx, x, y + lift + 2, w, h, 13, wash(ink, 4));
  box(ctx, x, y + lift, w, h, 13, paper);
  ctx.strokeStyle = wash(ink, 11);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
};

const header = (ctx: Pen, u: number, { ink, accent }: Palette) => {
  for (let i = 0; i < 3; i += 1) {
    dot(
      ctx,
      137 + 12 * i,
      101,
      3.2 * ease(0.05 + i * 0.11, 0.55 + i * 0.11, u),
      wash(ink, 26 - i * 5)
    );
  }
  const title = ease(0.68, 2.25, u);
  box(ctx, 237, 94, 126 * title, 14, 7, wash(ink, 6));
  box(ctx, 268, 99, 64 * title, 4, 2, wash(ink, 20 * title));
  const button = ease(2.3, 3.13, u);
  box(
    ctx,
    455 - 19 * button,
    101 - 9 * button,
    38 * button,
    18 * button,
    9,
    wash(accent, 92)
  );
  box(
    ctx,
    455 - 6 * button,
    100,
    12 * button,
    2,
    1,
    wash("white", 92 * button)
  );
  box(
    ctx,
    454,
    101 - 6 * button,
    2,
    12 * button,
    1,
    wash("white", 92 * button)
  );
};

const chart = (ctx: Pen, line: number, { accent, ink, paper }: Palette) => {
  ctx.save();
  ctx.strokeStyle = wash(ink, 13);
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 4]);
  for (const y of [151, 175, 199]) {
    ctx.beginPath();
    ctx.moveTo(144, y);
    ctx.lineTo(318, y);
    ctx.stroke();
  }
  ctx.restore();
  if (line === 0) {
    return;
  }
  const end = chartPoint(line);
  ctx.beginPath();
  for (let k = 0; k < line * 120; k += 1) {
    const p = chartPoint(k / 120);
    ctx.lineTo(p.x, p.y);
  }
  ctx.lineTo(end.x, end.y);
  const fade = ctx.createLinearGradient(0, 146, 0, 206);
  fade.addColorStop(0, wash(accent, 28));
  fade.addColorStop(1, wash(accent, 0));
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  ctx.lineTo(end.x, 206);
  ctx.lineTo(144, 206);
  ctx.fillStyle = fade;
  ctx.fill();
  dot(ctx, end.x, end.y, 6, paper);
  dot(ctx, end.x, end.y, 4, accent);
};

const dial = (ctx: Pen, progress: number, { accent, ink }: Palette) => {
  ctx.lineWidth = 10;
  ctx.strokeStyle = wash(ink, 8);
  ctx.beginPath();
  ctx.arc(410, 175, 26, 0, turn);
  ctx.stroke();
  const tip = dialPoint(progress, 26);
  ctx.strokeStyle = accent;
  ctx.beginPath();
  ctx.arc(410, 175, 26, -turn / 4, -turn / 4 + turn * 0.775 * progress);
  ctx.stroke();
  dot(ctx, tip.x, tip.y, 3 * progress, wash("white", 68));
  for (let i = 0; i < 3; i += 1) {
    const h = (8 + 5 * i) * ease(0.35 + i * 0.12, 0.77 + i * 0.1, progress);
    box(ctx, 401 + i * 7, 184 - h, 4, h, 2, wash(ink, 48));
  }
};

const records = (ctx: Pen, u: number, { ink, accent }: Palette) => {
  for (const [i, width] of [96, 64, 83].entries()) {
    const y = 247 + i * 21;
    const start = 4.82 + i * 0.57;
    const row = ease(start, start + 0.74, u);
    const status = ease(start + 0.28, start + 0.88, u);
    dot(ctx, 147, y, 5.6 * row, wash(accent, 68 - 17 * i));
    box(ctx, 162, y - 3, width * row, 6, 3, wash(ink, 31));
    box(ctx, 288, y - 3, (49 + i * 13) * row, 6, 3, wash(ink, 14));
    box(ctx, 458 - status * 38, y - 6, 38 * status, 12, 6, wash(accent, 14));
    box(
      ctx,
      448 - 18 * status,
      y - 1.5,
      18 * status,
      3,
      1.5,
      wash(accent, 72 * status)
    );
  }
};

// Second crafting cycle: modular metric cards, bar comparison, and checklist blocks.
const metricCards = (ctx: Pen, progress: number, { ink, accent }: Palette) => {
  const columns = [
    { x: 140, bar: 52, pill: 28 },
    { x: 207, bar: 44, pill: 34 },
    { x: 274, bar: 48, pill: 24 },
  ];
  for (const [i, col] of columns.entries()) {
    const p = ease(i * 0.22, i * 0.22 + 0.55, progress);
    if (p <= 0) {
      continue;
    }
    ctx.save();
    ctx.globalAlpha *= p;
    const lift = 6 * (1 - p);
    box(ctx, col.x, 140 + lift, 56, 62, 9, wash(ink, 5));
    dot(ctx, col.x + 12, 154 + lift, 4.5, wash(accent, 78 - i * 16));
    box(ctx, col.x + 22, 151 + lift, col.pill * p, 6, 3, wash(ink, 24));
    box(ctx, col.x + 10, 170 + lift, 34 * p, 5, 2.5, wash(ink, 15));
    box(ctx, col.x + 10, 184 + lift, 36, 6, 3, wash(ink, 8));
    box(
      ctx,
      col.x + 10,
      184 + lift,
      col.bar * 0.68 * p,
      6,
      3,
      wash(accent, 84)
    );
    ctx.restore();
  }
};

const barChart = (ctx: Pen, progress: number, { ink, accent }: Palette) => {
  const bars = [26, 42, 34, 54, 46];
  for (const [i, height] of bars.entries()) {
    const p = ease(i * 0.14, i * 0.14 + 0.45, progress);
    const h = height * p;
    const x = 363 + i * 19;
    box(ctx, x, 198 - h, 11, h, 4, i === 3 ? accent : wash(ink, 20 + i * 4));
  }
  box(ctx, 360, 202, 100 * ease(0, 0.5, progress), 2, 1, wash(ink, 14));
};

const checklist = (ctx: Pen, u: number, { ink, accent }: Palette) => {
  const items = [
    { x: 144, w: 98, tag: 34 },
    { x: 144, w: 76, tag: 42 },
    { x: 304, w: 88, tag: 30 },
    { x: 304, w: 68, tag: 38 },
  ];
  for (const [i, item] of items.entries()) {
    const row = i % 2;
    const y = 252 + row * 28;
    const start = 4.75 + i * 0.42;
    const p = ease(start, start + 0.65, u);
    if (p <= 0) {
      continue;
    }
    box(
      ctx,
      item.x,
      y - 6,
      12 * p,
      12 * p,
      4,
      wash(accent, i % 2 === 0 ? 85 : 22)
    );
    box(ctx, item.x + 20, y - 3, item.w * p, 6, 3, wash(ink, 28));
    box(ctx, item.x + 20, y + 7, item.tag * p, 4, 2, wash(ink, 13));
  }
};

const dashboard = (
  ctx: Pen,
  colors: Palette,
  scene: ReturnType<typeof sceneAt>
) => {
  const { t, u, cycle, fadeOut, line, dial: ring } = scene;
  const arrive = ease(4.05, loopStart, t);
  if (!arrive) {
    return;
  }
  ctx.save();
  ctx.globalAlpha = arrive;
  ctx.translate(300, 200);
  ctx.scale(mix(0.43, 1, arrive), mix(0.17, 1, arrive));
  ctx.translate(-300, -200);
  const { ink, paper } = colors;
  ctx.save();
  const scale = ctx.getTransform().a;
  ctx.shadowColor = "rgb(0 0 0 / 0.13)";
  ctx.shadowOffsetY = 13 * scale;
  ctx.shadowBlur = 28 * scale;
  box(ctx, 111, 82, 378, 242, 22, paper);
  ctx.restore();
  box(ctx, 111, 82, 378, 242, 22, wash(ink, 13));
  box(ctx, 111, 79, 378, 242, 22, paper);
  ctx.strokeStyle = wash(ink, 16);
  ctx.lineWidth = 1.2;
  ctx.stroke();
  const surface = ctx.createLinearGradient(0, 79, 0, 321);
  surface.addColorStop(0, wash(ink, 1));
  surface.addColorStop(1, wash(ink, 5));
  box(ctx, 111, 79, 378, 242, 22, surface);
  // Subtle blueprint outline while each fresh set of blocks begins.
  const blueprint =
    t < loopStart ? 1 : 1 - ease(0.2, 1.4, u) + ease(9.2, 10.6, u);
  if (blueprint > 0.01) {
    ctx.save();
    ctx.strokeStyle = wash(colors.accent, 40 * Math.min(1, blueprint));
    ctx.lineWidth = 1.3;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.roundRect(104, 72, 392, 256, 27);
    ctx.stroke();
    ctx.restore();
  }

  // Only the inner blocks fade out smoothly at the end of a cycle; the frame stays alive.
  const contentAlpha = t < loopStart ? 0 : 1 - fadeOut;
  if (contentAlpha <= 0.001) {
    ctx.restore();
    return;
  }
  ctx.globalAlpha *= contentAlpha;
  header(ctx, u, colors);
  const left = ease(0.05, 1.05, u);
  const right = ease(0.42, 1.42, u);
  const bottom = ease(3.3, 4.36, u);
  panel(ctx, 126, 124, 210, 94, left, colors);
  panel(ctx, 347, 124, 127, 94, right, colors);
  panel(ctx, 126, 229, 348, 77, bottom, colors);
  ctx.save();
  ctx.globalAlpha *= left;
  if (cycle === 0) {
    chart(ctx, line, colors);
  } else {
    metricCards(ctx, line, colors);
  }
  ctx.restore();
  ctx.save();
  ctx.globalAlpha *= right;
  if (cycle === 0) {
    dial(ctx, ring, colors);
  } else {
    barChart(ctx, ring, colors);
  }
  ctx.restore();
  if (cycle === 0) {
    records(ctx, u, colors);
  } else {
    checklist(ctx, u, colors);
  }
  ctx.restore();
};

// A four-point glint opens when the pen touches down and trails off as
// the Orb lifts. Each glint follows the actual tip of its stroke.
const glint = (ctx: Pen, x: number, y: number, size: number, color: string) => {
  if (size <= 0) {
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.moveTo(0, -1.2);
  ctx.quadraticCurveTo(0.09, -0.08, 1, 0);
  ctx.quadraticCurveTo(0.09, 0.08, 0, 1.2);
  ctx.quadraticCurveTo(-0.09, 0.08, -1, 0);
  ctx.quadraticCurveTo(-0.09, -0.08, 0, -1.2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
};

const drawThread = (
  ctx: Pen,
  builder: Builder | undefined,
  tip: { x: number; y: number },
  share: number,
  accent: string
) => {
  if (!builder || share <= 0 || share >= 1) {
    return;
  }
  const { x, y } = builder;
  const strength = ease(0, 0.1, share) - ease(0.9, 1, share);
  ctx.strokeStyle = wash(accent, 44 * strength);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + (tip.x - x) * 0.8, (y + tip.y) / 2, tip.x, tip.y);
  ctx.stroke();
  glint(ctx, tip.x, tip.y, (7 + Math.sin(share * turn * 3)) * strength, accent);
};

const finishingTouches = (
  ctx: Pen,
  scene: ReturnType<typeof sceneAt>,
  { accent }: Palette
) => {
  const { builders, cycle, line, dial: ring, t, u } = scene;
  if (t < loopStart) {
    return;
  }
  const leftTip = cycle === 0 ? chartPoint(line) : kanbanPoint(line);
  const rightTip = cycle === 0 ? dialPoint(ring, 26) : barsPoint(ring);
  drawThread(ctx, builders[1], leftTip, line, accent);
  drawThread(ctx, builders[2], rightTip, ring, accent);
  const flash = (start: number) =>
    ease(start, start + 0.5, u) - ease(start + 0.5, start + 1.4, u);
  glint(ctx, leftTip.x, leftTip.y, 10 * flash(3.24), accent);
  glint(ctx, rightTip.x, rightTip.y, 10 * flash(3.63), accent);
  glint(ctx, 505, 95, 10 * flash(6.22), accent);
  glint(ctx, 518, 76, 5 * flash(6.43), accent);
  glint(ctx, 99, 138, 7 * flash(6.72), accent);
};

const paintBuilder = (
  ctx: Pen,
  stamp: OrbStamp,
  { x, y, radius, body }: Builder
) => {
  const span = body.parts.length > 1 ? 4.2 : 3.1;
  const side = span * radius;
  // Sample inside the stamp. At fractional positions the browser can
  // otherwise interpolate its edge with pixels from a larger, earlier Orb.
  const n = Math.ceil(
    side * Math.min(2.5, Math.max(1.75, ctx.getTransform().a))
  );
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - side / 2 + 1, y - side / 2 + 1, side - 2, side - 2);
  ctx.clip();
  stamp.paint(body, n / span, n, ctx, x - side / 2, y - side / 2, side, side);
  ctx.restore();
};

export const drawScene = (
  ctx: Pen,
  stamp: OrbStamp,
  t: number,
  colors: Palette
) => {
  const { width, height } = ctx.canvas;
  const scale = Math.min(width / 600, height / 400);
  if (!scale) {
    return;
  }
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.translate(width / 2, height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-300, -200);
  ctx.lineCap = "round";
  const scene = sceneAt(t);
  dashboard(ctx, colors, scene);
  finishingTouches(ctx, scene, colors);
  for (const builder of scene.builders) {
    paintBuilder(ctx, stamp, builder);
  }
  ctx.restore();
};

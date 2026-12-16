import { durations } from "@grasp-os/ui/lib/tokens.values";
import * as stylex from "@stylexjs/stylex";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { clamp, ease, faceRotation, mix } from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import type { OrbScene } from "../agents/orb/stage.ts";

type Context = CanvasRenderingContext2D;

const styles = stylex.create({
  portrait: {
    flexShrink: 0,
    width: "clamp(7rem, 26svh, 14rem)",
    height: "clamp(7rem, 26svh, 14rem)",
  },
});

const arrival = durations.open / 1000;
const lineTime = 1.45;
const lines = 3;
const pageTime = lines * lineTime;
const cycle = pageTime + 1.55;

// Both the ink and the nib travel this same little line of script on the curved page.
const scriptPoint = (row: number, progress: number) => {
  const phase = progress * Math.PI * (14 + row);
  const x = 14 + (row === 2 ? 39 : 55) * progress;
  const y = 81 + row * 11 - 0.21 * x + 0.0016 * x * x;
  return {
    x: x + 1.2 * Math.sin(phase),
    y: y + 2.2 * Math.cos(phase) + Math.sin(phase * 2.6),
  };
};

export const writingPose = (seconds: number, reduced: boolean) => {
  const entry = reduced ? 1 : clamp(seconds / arrival);
  const time = reduced ? 2.2 : Math.max(0, seconds - arrival) % cycle;
  const line = Math.min(lines - 1, Math.floor(time / lineTime));
  const phase = time / lineTime - line;
  const progress = clamp(phase / 0.8);
  const glance =
    ease(pageTime, pageTime + 0.28, time) - ease(cycle - 0.3, cycle, time);
  const turn = ease(cycle - 0.3, cycle, time);
  const returning = line === lines - 1 ? turn : ease(0.8, 1, phase);
  const tip = scriptPoint(line, progress);
  const next = scriptPoint((line + 1) % lines, 0);
  return {
    frames: ease(0, 0.78, entry),
    book: ease(0.24, 1, entry),
    glance,
    turn,
    line,
    progress,
    penX: mix(tip.x, next.x, returning),
    penY:
      mix(tip.y, next.y, returning) -
      9 * Math.sin(Math.PI * returning) -
      16 * glance,
    angle: 0.64 + 0.08 * Math.sin(progress * 28) + 0.19 * glance,
  };
};

type WritingPose = ReturnType<typeof writingPose>;

const brass = (ctx: Context, left: number, right: number) => {
  const metal = ctx.createLinearGradient(left, 0, right, 0);
  metal.addColorStop(0, "#79401c");
  metal.addColorStop(0.23, "#e0a14b");
  metal.addColorStop(0.44, "#fff3b3");
  metal.addColorStop(0.7, "#cc862f");
  metal.addColorStop(1, "#703719");
  return metal;
};

const glasses = (ctx: Context, frames: number) => {
  ctx.save();
  ctx.globalAlpha = frames;
  ctx.translate(0, (1 - frames) * 55);
  ctx.rotate((1 - frames) * -0.3);
  ctx.lineWidth = 5;
  ctx.strokeStyle = "#57321f";
  ctx.beginPath();
  ctx.moveTo(-9, -1);
  ctx.quadraticCurveTo(0, -9, 9, -1);
  ctx.stroke();
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.translate(34, 0);
    ctx.beginPath();
    ctx.moveTo(27, -4);
    ctx.lineTo(39, -6);
    ctx.lineTo(61, -22);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 28, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(244,255,255,0.12)";
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = brass(ctx, -28, 28);
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 21, 3.7, 4.26);
    ctx.strokeStyle = "rgba(255,255,255,0.63)";
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
};

const hand = (ctx: Context, x: number, y: number, angle: number) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const jade = ctx.createRadialGradient(-5, -8, 1, 0, 0, 19);
  jade.addColorStop(0, "#83e3ac");
  jade.addColorStop(0.5, orbColours[stephensPalette]);
  jade.addColorStop(1, "#157451");
  ctx.fillStyle = jade;
  ctx.beginPath();
  ctx.ellipse(0, 0, 14, 18, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
};

const pen = (ctx: Context, pose: WritingPose) => {
  ctx.save();
  ctx.translate(pose.penX, pose.penY);
  ctx.rotate(pose.angle);
  ctx.fillStyle = brass(ctx, -6, 6);
  ctx.strokeStyle = "#694220";
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.roundRect(-6, -89, 12, 72, 4);
  ctx.moveTo(-5, -17);
  ctx.lineTo(0, 0);
  ctx.lineTo(5, -17);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#3e3426";
  ctx.fillRect(-6, -82, 12, 2);
  ctx.fillRect(-6, -23, 12, 3);
  ctx.fillRect(-0.7, -9, 1.4, 9);
  ctx.fillStyle = "#ffe89c";
  ctx.fillRect(6, -82, 2, 22);
  hand(ctx, 7, -39, -0.28);
  ctx.restore();
};

const page = (ctx: Context, pose: WritingPose, left: boolean) => {
  ctx.save();
  if (left) {
    ctx.scale(-1, 1);
  }
  const sheet = () => {
    ctx.beginPath();
    ctx.moveTo(0, 68);
    ctx.quadraticCurveTo(29, 51, 84, 57);
    ctx.lineTo(100, 105);
    ctx.quadraticCurveTo(42, 101, 0, 119);
    ctx.closePath();
  };
  ctx.lineJoin = "round";
  ctx.save();
  ctx.translate(0, 6);
  ctx.lineWidth = 9;
  ctx.strokeStyle = "#865c39";
  sheet();
  ctx.stroke();
  ctx.strokeStyle = "#d2ae77";
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.setLineDash([1, 2]);
  ctx.strokeStyle = "#ffefc4";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.translate(0, -3);
  sheet();
  ctx.fillStyle = "#e2d2b0";
  ctx.fill();
  ctx.restore();
  const cream = ctx.createLinearGradient(0, 0, 94, 0);
  cream.addColorStop(0, "#c9b894");
  cream.addColorStop(0.17, "#f7eaca");
  cream.addColorStop(0.54, "#fffaf0");
  cream.addColorStop(1, "#f1e2c2");
  ctx.fillStyle = cream;
  sheet();
  ctx.fill();
  ctx.strokeStyle = "#af9364";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.strokeStyle = "#56675e";
  ctx.lineWidth = 1.8;
  ctx.globalAlpha *= left ? 0.64 : 1 - pose.turn;
  for (let row = 0; row < lines; row += 1) {
    const written = left || row < pose.line ? 1 : 0;
    const end = !left && row === pose.line ? pose.progress : written;
    ctx.beginPath();
    for (let i = 0; i <= 80 * end; i += 1) {
      const point = scriptPoint(row, i / 80);
      ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
  }
  ctx.restore();
};

const notebook = (ctx: Context, pose: WritingPose) => {
  ctx.save();
  ctx.globalAlpha = pose.book;
  ctx.translate(0, 64 * (1 - pose.book));
  ctx.rotate((pose.book - 1) * 0.12);
  page(ctx, pose, true);
  page(ctx, pose, false);
  ctx.fillStyle = "#ad5834";
  ctx.beginPath();
  ctx.moveTo(-28, 109);
  ctx.lineTo(-25, 133);
  ctx.lineTo(-19, 127);
  ctx.lineTo(-13, 131);
  ctx.lineTo(-17, 108);
  ctx.fill();
  if (pose.turn > 0) {
    ctx.save();
    ctx.scale(Math.cos(Math.PI * pose.turn), 1);
    ctx.fillStyle = "#fff8e4";
    ctx.beginPath();
    ctx.moveTo(0, 68);
    ctx.lineTo(84, 57 - 28 * Math.sin(Math.PI * pose.turn));
    ctx.lineTo(100, 105);
    ctx.lineTo(0, 119);
    ctx.fill();
    ctx.restore();
  }
  hand(ctx, -91, 83, -0.32);
  pen(ctx, pose);
  ctx.restore();
};

const writingScene: OrbScene = (parts, seconds, { reduced }) => {
  const [head] = parts.parts;
  if (!head) {
    return null;
  }
  const pose = writingPose(seconds, reduced);
  const pitch = mix(-0.05, 0.23, pose.book * (1 - pose.glance));
  const roll = 0.065 * pose.glance;
  head.rotation = faceRotation(pitch, roll);
  head.y += 0.18 * pose.book + 0.04 * pose.glance;
  head.eh *= 1 - 0.28 * pose.book - 0.4 * pose.glance;
  parts.fx.bend = 0.044 * pose.glance;
  return (ctx) => {
    // Props use hundredths of the Orb's radius. Follow the projected eye
    // centres through the nod so the rims never slide across his eyes.
    ctx.scale(0.01, 0.01);
    ctx.lineCap = "round";
    ctx.save();
    ctx.scale(parts.sx, parts.sy);
    ctx.translate(0, -100 * head.y);
    ctx.rotate(-roll);
    ctx.translate(0, 95 * Math.sin(pitch) - 4.7 * Math.cos(pitch));
    glasses(ctx, pose.frames);
    ctx.restore();
    notebook(ctx, pose);
  };
};

export const StephenSummaryOrb = () => (
  <AgentOrb
    live
    palette={stephensPalette}
    scene={writingScene}
    style={styles.portrait}
  />
);

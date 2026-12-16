import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { clamp, ease, faceRotation, mix } from "../agents/orb/engine.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import type { OrbScene } from "../agents/orb/stage.ts";
import notesUrl from "./assets/stephen-notes.png";

type Context = CanvasRenderingContext2D;

const styles = stylex.create({
  portrait: {
    flexShrink: 0,
    width: "clamp(7rem, 26svh, 14rem)",
    height: "clamp(7rem, 26svh, 14rem)",
  },
});

const ready = 1.4;
const lineTime = 1.45;
const lines = 3;
const pageTime = lines * lineTime;
const cycle = pageTime + 1.55;
const bookCentre = 0.84;

// Orthographic projection of the curved sheets in the Cycles render.
// The graphite tip and the ink share the same path, including the last sample.
const scriptPoint = (row: number, progress: number) => {
  const phase = progress * Math.PI * (14 + row);
  const u =
    0.15 + (row === 2 ? 0.43 : 0.66) * progress + 0.013 * Math.sin(phase);
  const v =
    0.26 + row * 0.24 + 0.04 * Math.cos(phase) + 0.019 * Math.sin(phase * 2.6);
  return {
    x: u * (0.87 + 0.13 * v),
    y: bookCentre - 0.24 + 0.46 * v - 0.135 * Math.sin(2.62 * u) - 0.014 * u,
  };
};

export const writingPose = (seconds: number, reduced: boolean) => {
  const elapsed = reduced ? ready + 2.2 : seconds;
  const frames = ease(0, 0.56, elapsed);
  const book = ease(0.52, 1.04, elapsed);
  const reach = ease(0.62, 1.02, elapsed);
  const pickup = ease(1.04, ready, elapsed);
  const time = Math.max(0, elapsed - ready) % cycle;
  const line = Math.min(lines - 1, Math.floor(time / lineTime));
  const phase = time / lineTime - line;
  const progress = clamp(phase / 0.8);
  const glance =
    ease(pageTime, pageTime + 0.38, time) - ease(cycle - 0.48, cycle, time);
  const turn = ease(cycle - 0.38, cycle, time);
  const returning = line === lines - 1 ? turn : ease(0.8, 1, phase);
  const tip = scriptPoint(line, progress);
  const next = scriptPoint((line + 1) % lines, 0);
  const resting = scriptPoint(2, 0.82);
  const angle =
    0.94 + 0.055 * Math.sin(progress * Math.PI * 10) + 0.16 * glance;
  return {
    frames,
    book,
    reach,
    glance,
    turn,
    line,
    progress,
    penX: mix(resting.x, mix(tip.x, next.x, returning), pickup),
    penY:
      mix(resting.y, mix(tip.y, next.y, returning), pickup) -
      0.16 * Math.sin(Math.PI * pickup) -
      0.09 * Math.sin(Math.PI * returning) -
      0.16 * glance,
    angle: mix(0.76, angle, pickup),
  };
};

type WritingPose = ReturnType<typeof writingPose>;

const writePage = (ctx: Context, pose: WritingPose, left: boolean) => {
  ctx.save();
  ctx.globalAlpha *= left ? 0.62 : 1 - pose.turn;
  ctx.lineWidth = 0.018;
  ctx.strokeStyle = "#49594f";
  ctx.lineCap = "round";
  for (let row = 0; row < lines; row += 1) {
    if (!left && row > pose.line) {
      break;
    }
    const end = left || row < pose.line ? 1 : pose.progress;
    ctx.beginPath();
    for (let i = 0; i <= 80; i += 1) {
      const t = Math.min(i / 80, end);
      const point = scriptPoint(row, t);
      ctx.lineTo(left ? -point.x : point.x, point.y);
      if (t === end) {
        break;
      }
    }
    ctx.stroke();
  }
  ctx.restore();
};

// One transparent 512px atlas, rendered at 200px per Orb radius. The
// glasses pivot at their bridge and the pencil pivots at its graphite tip.
const writingScene = (atlas: HTMLImageElement): OrbScene => {
  const scene: OrbScene = (parts, seconds, { reduced }) => {
    const [head] = parts.parts;
    if (!head) {
      return null;
    }
    const pose = writingPose(seconds, reduced);
    const { book, frames, glance, reach, angle, penX, penY } = pose;
    // Turn from Welcome's resting gaze to meet the frames as they rise.
    const pitch = mix(-0.196, -0.09, frames) + 0.34 * book * (1 - glance);
    const roll = 0.08 * glance - 0.017 * (1 - frames);
    head.rotation = faceRotation(pitch, roll, -0.19 * (1 - frames));
    head.y += 0.16 * book + 0.055 * glance;
    head.eh *= 1 - 0.26 * book - 0.32 * glance;
    parts.fx.bend = 0.054 * glance;
    return (ctx) => {
      const radius = ctx.getTransform().a;
      const lensY =
        parts.sy * (0.95 * Math.sin(pitch) - 0.047 * Math.cos(pitch) - head.y) +
        (1 - frames) * 1.16;
      const tilt = -roll - 0.24 * (1 - frames);
      ctx.shadowColor = "rgba(25,34,21,0.27)";
      ctx.shadowBlur = radius * 0.048;
      ctx.shadowOffsetY = radius * 0.043;
      ctx.save();
      ctx.globalAlpha = ease(0, 0.24, frames);
      ctx.translate(0, lensY);
      ctx.rotate(tilt);
      ctx.drawImage(atlas, 0, 0, 512, 192, -1.28, -0.48, 2.56, 0.96);
      ctx.restore();

      const lift = (1 - book) * 0.98;
      ctx.save();
      ctx.globalAlpha = book;
      ctx.translate(0, lift);
      ctx.drawImage(
        atlas,
        0,
        192,
        512,
        216,
        -1.28,
        bookCentre - 0.54,
        2.56,
        1.08
      );
      ctx.save();
      ctx.shadowColor = "transparent";
      writePage(ctx, pose, true);
      writePage(ctx, pose, false);
      ctx.restore();
      ctx.translate(penX, penY);
      ctx.rotate(-angle);
      ctx.drawImage(atlas, 0, 416, 264, 80, -0.16, -0.2, 1.32, 0.4);
      ctx.restore();

      // Hold the hinge until the frames sit on his face, then reach for
      // the barrel. From pickup on, the grip stays fixed in pencil space.
      const handX = mix(
        0.76 * Math.cos(tilt),
        penX + 0.44 * Math.cos(angle),
        reach
      );
      const handY = mix(
        lensY + 0.76 * Math.sin(tilt),
        lift + penY - 0.44 * Math.sin(angle),
        reach
      );
      ctx.globalAlpha = ease(0, 0.24, frames);
      ctx.translate(handX + 0.23 * Math.sin(Math.PI * reach), handY);
      ctx.rotate(mix(tilt, 0.94 - angle, reach));
      ctx.drawImage(atlas, 320, 408, 112, 104, -0.26, -0.24, 0.56, 0.52);
    };
  };
  return scene;
};

export const StephenSummaryOrb = () => {
  const [atlas, setAtlas] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    const image = new Image();
    const loaded = () => {
      setAtlas(image);
    };
    image.addEventListener("load", loaded);
    image.src = notesUrl;
    return () => {
      image.removeEventListener("load", loaded);
    };
  }, []);
  // The stage takes its scene on mount. Keep Stephen visible while the
  // image loads, then start the scene on its first frame, even in a still.
  return atlas === null ? (
    <AgentOrb palette={stephensPalette} style={styles.portrait} />
  ) : (
    <AgentOrb
      key="writing"
      live
      palette={stephensPalette}
      scene={writingScene(atlas)}
      style={styles.portrait}
    />
  );
};

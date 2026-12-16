import { colors, duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { faceRotation, mix, rgbOf } from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import type { OrbScene } from "../agents/orb/stage.ts";

export type StephenRating = 1 | 2 | 3 | 4 | 5;

const styles = stylex.create({
  size: (pixels: number) => ({ width: pixels, height: pixels }),
  fill: { width: "100%", height: "100%" },
  face: {
    display: "inline-flex",
    pointerEvents: "none",
    transitionProperty: { default: "filter", [media.reducedMotion]: "none" },
    transitionDuration: duration.hover,
  },
  lit: { filter: `drop-shadow(0 0 0.25rem ${colors.successGlow})` },
});

// The corners of his mouth, the middle of the curve and the tilt of his head.
const moods = {
  1: { roll: -0.07, corner: 0.48, middle: 0.14 },
  2: { roll: 0.17, corner: 0.37, middle: 0.27 },
  3: { roll: 0, corner: 0.36, middle: 0.36 },
  4: { roll: -0.06, corner: 0.29, middle: 0.61 },
  5: { roll: 0.08, corner: 0.21, middle: 0.76 },
};

const cool = rgbOf(orbColours.moon);
const warm = rgbOf(orbColours.meadow);

const glint = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number
) => {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(radius, radius);
  ctx.fillStyle = orbColours.amber;
  ctx.beginPath();
  ctx.moveTo(0, -1.2);
  for (let side = 0; side < 4; side += 1) {
    ctx.quadraticCurveTo(0.1, -0.1, 1.2, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.fill();
  ctx.restore();
};

const expression = (value: StephenRating): OrbScene => {
  const scene: OrbScene = (parts, t, { hop, wobble, blink }) => {
    const [head] = parts.parts;
    if (!head) {
      return null;
    }
    const mood = moods[value];
    const roll =
      mood.roll + (value === 1 ? 0.055 * Math.sin(t * 3) : 0.09 * wobble);
    head.rotation = faceRotation(0, roll);
    const tint = value < 3 ? cool : warm;
    const amount = value < 3 ? 0.22 * (3 - value) : 0.13 * (value - 3);
    const [r, g, b] = head.color;
    head.color = [
      mix(r, tint[0], amount),
      mix(g, tint[1], amount),
      mix(b, tint[2], amount),
    ];
    if (value === 1) {
      parts.sy *= 0.93;
      head.y -= 0.1;
      head.eh *= 0.59;
      parts.fx.shift = -0.12;
      parts.fx.bend = -0.035;
    } else if (value === 2) {
      parts.fx.asym = -0.36;
      head.eh *= 0.75;
    } else if (value >= 4) {
      head.y += hop * (value === 5 ? 0.24 : 0.12);
      parts.fx.bend = value === 5 ? 0.084 : 0.044;
      head.ew = value === 5 ? 0.209 : 0.17;
      head.eh = value === 5 ? 0.065 : 0.137 - 0.08 * blink;
    }
    return (ctx) => {
      if (value === 5) {
        glint(ctx, 0.89, -0.8 - hop * 0.15, 0.15 + hop * 0.09);
        glint(ctx, 1.16, -0.54, 0.08 + hop * 0.05);
      }
      ctx.scale(parts.sx, parts.sy);
      ctx.translate(0, -head.y);
      ctx.rotate(-roll);
      ctx.strokeStyle = "white";
      ctx.lineCap = "round";
      ctx.lineWidth = 0.098;
      ctx.beginPath();
      const width = value === 5 ? 0.29 : 0.2;
      ctx.moveTo(-width, mood.corner);
      ctx.quadraticCurveTo(
        0,
        mood.middle,
        width,
        mood.corner + (value === 2 ? 0.1 : 0)
      );
      if (value === 5) {
        ctx.closePath();
        ctx.fillStyle = "white";
        ctx.fill();
      }
      ctx.stroke();
      if (value <= 2) {
        ctx.lineWidth = 0.076;
        ctx.beginPath();
        ctx.moveTo(-0.49, -0.27);
        ctx.lineTo(-0.18, value === 1 ? -0.43 : -0.23);
        ctx.moveTo(0.18, -0.43);
        ctx.lineTo(0.49, value === 1 ? -0.27 : -0.5);
        ctx.stroke();
      }
    };
  };

  return scene;
};

export const ratingScenes = {
  1: expression(1),
  2: expression(2),
  3: expression(3),
  4: expression(4),
  5: expression(5),
};

/** Decorative. The rating button supplies its accessible name and pressed state. */
export const StephenRatingFace = ({
  value,
  selected,
  hovered,
  size,
}: {
  value: StephenRating;
  selected: boolean;
  hovered: boolean;
  size: number;
}) => {
  // A fresh nod when picked, even if the pointer is already over him.
  const [cue, setCue] = useState({ selected, hovered, count: 0 });
  if (cue.selected !== selected || cue.hovered !== hovered) {
    const entered = (selected && !cue.selected) || (hovered && !cue.hovered);
    setCue({ selected, hovered, count: cue.count + Number(entered) });
  }
  return (
    <span
      aria-hidden="true"
      {...stylex.props(
        styles.face,
        styles.size(size),
        (selected || hovered) && styles.lit
      )}
    >
      <AgentOrb
        key={value}
        live
        nodOn={String(cue.count)}
        palette={stephensPalette}
        scene={ratingScenes[value]}
        style={styles.fill}
      />
    </span>
  );
};

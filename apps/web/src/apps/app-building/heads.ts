import { designOf, stephen } from "@grasp-os/souls/design";
import type { HeadDesign } from "@grasp-os/souls/design";
import type { Head } from "@grasp-os/souls/draw";

import { loadDrawing } from "../../souls/drawing.ts";

// The heads of those who build an App (scene.ts): Stephen and two Souls who
// help him, each alive on a canvas of its own, from which the scene takes it.

/** Who they are: Stephen, and two that differ from him and each other. */
const team: readonly HeadDesign[] = [
  stephen,
  designOf({ shape: "oval", hue: "rose" }),
  designOf({ shape: "orb", hue: "amber" }),
];
/** So wide a head's canvas is, in heads (packages/souls/src/head.ts). */
const ROOM = 2.5;
/** The side of a head's box, in the radius of what it covers of that. */
const BOX = 2.1;

export interface BuilderHead {
  /** Draws it round the middle of `ctx`, as large as a ball of that radius. */
  paint: (ctx: CanvasRenderingContext2D, radius: number) => void;
}
export interface BuilderHeads {
  heads: readonly BuilderHead[];
  /** Whether each has its picture. */
  drawn: () => boolean;
  /** `seconds` go by, and each is drawn anew. */
  step: (seconds: number) => void;
  /** How large each is shown at most, as a radius in the page's pixels. */
  size: (radii: readonly number[]) => void;
  stop: () => void;
}

/** Where no head can be drawn: a ball in its colours, with two eyes (souls/plain-head.tsx). */
const plain = ({ colours }: HeadDesign): BuilderHead => ({
  paint: (ctx, radius) => {
    const [, light, middle] = colours;
    const fill = ctx.createLinearGradient(0, -radius, 0, radius);
    fill.addColorStop(0, light);
    fill.addColorStop(1, middle);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.92, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = "#fff";
    const wide = radius * 0.2;
    const high = radius * 0.48;
    for (const x of [-0.22, 0.22]) {
      ctx.beginPath();
      ctx.roundRect(x * radius - wide / 2, -high / 2, wide, high, wide / 2);
      ctx.fill();
    }
  },
});

const alive = (
  { head: { size, x, y } }: HeadDesign,
  canvas: HTMLCanvasElement
): BuilderHead => ({
  paint: (ctx, radius) => {
    if (canvas.width === 0) {
      return;
    }
    const side = radius * BOX;
    const wide = side * size * ROOM;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      canvas,
      -wide / 2 - x * side,
      -wide / 2 - y * side,
      wide,
      wide
    );
  },
});

/** `inPlain`: a plain head stands in for each Soul (usePlain in souls/drawing.ts). */
export const mountHeads = async (inPlain: boolean): Promise<BuilderHeads> => {
  const drawing = inPlain ? null : await loadDrawing();
  if (drawing === null) {
    return {
      heads: team.map(plain),
      drawn: () => true,
      step: () => {
        // They are one picture.
      },
      size: () => {
        // Drawn as large as they are asked for.
      },
      stop: () => {
        // Nothing runs.
      },
    };
  }
  const living = team.map((design, i) => {
    const canvas = document.createElement("canvas");
    const head: Head = drawing.mountHead(design, { seed: 3 + 4 * i });
    // No acts of its own: some sink through a floor, and here there is none.
    head.live(true, false);
    return { design, head, paper: { canvas, size: 0, drawn: false } };
  });
  return {
    heads: living.map(({ design, paper }) => alive(design, paper.canvas)),
    drawn: () => living.every(({ paper }) => paper.drawn),
    step: (seconds) => {
      for (const { head, paper } of living) {
        head.step(seconds);
        if (paper.size > 0) {
          head.draw(paper);
        }
      }
    },
    size: (radii) => {
      for (const [i, { design, paper }] of living.entries()) {
        paper.size = Math.round((radii[i] ?? 0) * BOX * design.head.size);
      }
    },
    stop: () => {
      for (const { head } of living) {
        head.stop();
      }
    },
  };
};

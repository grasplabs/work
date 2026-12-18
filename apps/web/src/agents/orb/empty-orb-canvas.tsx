import type { EmptyIllustration } from "@grasp-os/ui/components/empty";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";

import { ease, orbMotion, orbParts, pose, rgbOf } from "./engine.ts";
import type { Frame } from "./engine.ts";
import { orbColours, stephensPalette } from "./palette.ts";
import { createOrbStamp } from "./stage.ts";

const styles = stylex.create({
  canvas: { width: "100%", height: "100%" },
});

const evergreen = rgbOf(orbColours[stephensPalette]);
const idle = orbMotion(0).step(0, true).frame;
const side = 176;

// Each still is a moment from the same performance, held between blinks.
const stillAt = {
  lost: 1.2,
  search: 2.5,
  nothing: 0,
  done: 0.58,
  offline: 2,
  broken: 1.6,
  locked: 0,
} satisfies Record<EmptyIllustration, number>;

const expression = (mood: EmptyIllustration, t: number): Partial<Frame> => {
  const beat = t % 6;
  const blink = (at: number) =>
    ease(at, at + 0.09, beat) - ease(at + 0.09, at + 0.25, beat);
  if (mood === "lost") {
    const left = ease(0.2, 0.68, beat) - ease(1.63, 2.32, beat);
    const right = ease(1.83, 2.45, beat) - ease(3.55, 4.26, beat);
    return {
      yaw: 0.17 - 0.55 * left + 0.5 * right,
      roll: 0.2 * left - 0.14 * right,
      pitch: 0.1 - 0.18 * right,
      blink: blink(1.71) + blink(4.32),
    };
  }
  if (mood === "search") {
    const scan = ease(0.42, 2.65, beat);
    return {
      yaw:
        0.18 -
        0.63 * ease(0, 0.42, beat) +
        1.17 * scan -
        0.54 * ease(3.04, 3.68, beat),
      pitch: 0.24,
      lid: 0.13,
      blink: blink(3.12),
      wake: ease(3.3, 3.55, beat) - ease(3.55, 3.95, beat),
    };
  }
  if (mood === "done") {
    // The kit's completion gesture includes the push-off, nod and smile.
    const settle = ease(1.8, 2.6, beat);
    return {
      complete: 1 - settle,
      yaw: 0.17 * settle,
      doneAge: beat,
      pitch: 0.14,
      blink: blink(4),
    };
  }
  if (mood === "offline") {
    return { yaw: 0.19, pitch: 0.35, roll: 0.12, lid: 1 };
  }
  if (mood === "broken") {
    return { listen: 0.8, roll: 0.12, pitch: 0.24, blink: blink(3.3) };
  }
  if (mood === "locked") {
    return {
      yaw: 0.19,
      pitch: 0.18,
      lookX: 0.52 * Math.sin(t * 1.1),
      blink: blink(4.1),
    };
  }
  return { yaw: 0.17, pitch: 0.15, blink: blink(2.74) + blink(5.5) };
};

const play = (
  canvas: HTMLCanvasElement,
  mood: EmptyIllustration,
  still: boolean
) => {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return nothing;
  }
  const stamp = createOrbStamp();
  const draw = (t: number) => {
    const frame = {
      ...idle,
      reduced: false,
      phase: t,
      attentionAge: t,
      ...expression(mood, t),
    };
    const body = orbParts(pose(t, frame), frame, t, evergreen);
    ctx.clearRect(0, 0, side, side);
    stamp.paint(body, 64, side, ctx, 0, 0, side, side);
  };
  if (still) {
    draw(stillAt[mood]);
    stamp.dispose();
    return nothing;
  }

  let alive = true;
  let visible = typeof IntersectionObserver === "undefined";
  let id = 0;
  let elapsed = 0;
  let last: number | undefined;
  const tick = (now: number) => {
    if (!alive || !visible || document.hidden) {
      return;
    }
    elapsed += (now - (last ?? now)) / 1000;
    last = now;
    draw(elapsed);
    id = requestAnimationFrame(tick);
  };
  const update = () => {
    if (!alive) {
      return;
    }
    cancelAnimationFrame(id);
    last = undefined;
    if (visible && !document.hidden) {
      id = requestAnimationFrame(tick);
    }
  };
  const view =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(([entry]) => {
          visible = entry?.isIntersecting ?? false;
          update();
        });
  view?.observe(canvas);
  document.addEventListener("visibilitychange", update);
  if (!view) {
    update();
  }
  return () => {
    alive = false;
    cancelAnimationFrame(id);
    view?.disconnect();
    document.removeEventListener("visibilitychange", update);
    stamp.dispose();
  };
};

export const EmptyOrbCanvas = ({ mood }: { mood: EmptyIllustration }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  useLayoutEffect(
    () => (canvas.current ? play(canvas.current, mood, still) : nothing),
    [mood, still]
  );
  return (
    <canvas
      aria-hidden="true"
      ref={canvas}
      width={side}
      height={side}
      {...stylex.props(styles.canvas)}
    />
  );
};

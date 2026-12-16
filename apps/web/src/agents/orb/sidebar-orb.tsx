import { colors, media, radius, size } from "@grasp-os/ui/lib/tokens.stylex";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";

import {
  clamp,
  ease,
  mix,
  orbMotion,
  orbParts,
  pose,
  rgbOf,
} from "./engine.ts";
import { orbColours, stephensPalette } from "./palette.ts";
import { createOrbStamp } from "./stage.ts";
import type { OrbStamp } from "./stage.ts";

const styles = stylex.create({
  box: {
    display: "inline-grid",
    placeItems: "center",
    width: "20px",
    height: "20px",
    flexShrink: 0,
    forcedColorAdjust: "none",
    color: {
      default: colors.progressBg,
      [media.forcedColors]: "CanvasText",
    },
  },
  dot: {
    gridArea: "1 / 1",
    width: `calc(${size.agentIndicatorDot} * 2)`,
    height: `calc(${size.agentIndicatorDot} * 2)`,
    borderRadius: radius.full,
    backgroundColor: "currentColor",
  },
  canvas: {
    gridArea: "1 / 1",
    width: "20px",
    height: "20px",
    display: { default: "block", [media.forcedColors]: "none" },
  },
  contrast: {
    gridArea: "1 / 1",
    display: { default: "none", [media.forcedColors]: "block" },
  },
});

const jade = rgbOf(orbColours[stephensPalette]);
const idle = orbMotion(durations.open / 1000).step(0, true).frame;
// Twice the CSS size even at 1× so the narrow eye bevels survive downsampling.
const side = 40;
// Land on the CSS dot a frame before releasing the stamp at 300 ms.
const handoff = 0.94;

// Two little loops along the cheek, then the hand tucks in for a nod.
// A half-beat of rest lets the eyes meet the reader before the next stroke.
const sketch = (t: number, closed: number) => {
  const beat = t % 4.8;
  const rest = ease(2.45, 3.1, beat) - ease(3.8, 4.5, beat);
  const nod = ease(3.1, 3.34, beat) - ease(3.34, 3.73, beat);
  const blink = ease(3.2, 3.29, beat) - ease(3.29, 3.45, beat);
  const angle = (2 * Math.PI * beat) / 1.6;
  const stroke = Math.sin(angle);
  const reach = (1 - rest) * (1 - ease(0.03, 0.43, closed));
  const shrink = ease(0, handoff, closed);
  const offset = (1 - rest) * (1 - shrink);
  const inset = 0.29 * offset;
  const frame = {
    ...idle,
    reduced: false,
    agents: 1,
    split: 0.75 * reach,
    phase: t,
    attentionAge: t,
    listen: 0.8 * rest,
    blink: blink * (1 - shrink),
    roll: -(0.13 + 0.13 * stroke) * reach,
    yaw: Math.PI * shrink + (0.51 + 0.14 * stroke) * offset,
    pitch: 0.19 + 0.25 * nod + (0.32 - 0.14 * stroke) * reach,
  };
  const rig = pose(t, frame);
  rig.lift = inset + (0.035 * stroke - 0.075 * nod) * (1 - shrink);
  const body = orbParts(rig, frame, t, jade);
  body.sx = mix(body.sx, 1, shrink);
  body.sy = mix(body.sy, 1, shrink);
  const [head, hand] = body.parts;
  if (head) {
    head.x = -inset;
    if (hand) {
      // Keep the kit's budding radius, pigment and blended seam. At this
      // scale the satellite is a hand, too small for a second face.
      hand.face = 0;
      const along = 0.21 * stroke;
      const across = 0.075 * Math.sin(2 * angle);
      const distance = mix(0.48, 1, reach);
      hand.x = -inset + distance * (1.02 + along + across);
      hand.y = inset - distance * (1.02 - along + across);
    }
  }
  return { body, r: mix(14.5 + 3 * rest, 6, shrink) };
};

const paint = (
  ctx: CanvasRenderingContext2D,
  stamp: OrbStamp,
  t: number,
  closed: number
) => {
  const { body, r } = sketch(t, closed);
  ctx.clearRect(0, 0, side, side);
  ctx.save();
  // Crop out the ground shadow, leaving room for the blended seam.
  ctx.beginPath();
  for (const part of body.parts) {
    const x = side / 2 + part.x * r * body.sx;
    const y = side / 2 - part.y * r * body.sy;
    const extent = r * part.r + (part === body.parts[0] ? 0.6 : 1.5);
    ctx.moveTo(x + extent, y);
    ctx.arc(x, y, extent, 0, 2 * Math.PI);
  }
  ctx.clip();
  // Tint the shell itself before revealing the identical, centred CSS dot.
  // Both share the theme colour even when the accent changes mid-turn.
  ctx.globalAlpha = 1 - ease(0.75, handoff, closed);
  stamp.paint(body, r, side, ctx, 0, 0, side, side);
  if (closed > 0.45) {
    ctx.globalCompositeOperation = "source-atop";
    ctx.globalAlpha = ease(0.45, 0.8, closed);
    ctx.fillStyle = getComputedStyle(ctx.canvas).color;
    ctx.fillRect(0, 0, side, side);
  }
  ctx.restore();
};

// A settled dot needs neither a stamp nor observers. Keep its place in the
// turn so another answer can reverse it without restarting either clock.
const playback = (canvas: HTMLCanvasElement) => {
  let stamp: OrbStamp | undefined;
  let time = 0;
  let closed: number | undefined;
  // Keep the last observation across a reversal so its first frame
  // needn't wait for a new observer to report the very same position.
  let visible = false;
  let stopWatching = nothing;
  const stop = () => {
    stopWatching();
    stopWatching = nothing;
    stamp?.dispose();
    stamp = undefined;
  };
  const show = (working: boolean, reduced: boolean) => {
    stopWatching();
    stopWatching = nothing;
    const target = working ? 0 : durations.open;
    const instant = reduced || (!working && document.hidden);
    let position = instant ? target : (closed ?? target);
    if (!working && position === durations.open && !stamp) {
      closed = durations.open;
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    const draw = () => {
      closed = position;
      if (position === durations.open) {
        if (!working) {
          ctx.clearRect(0, 0, side, side);
          stop();
        }
        return;
      }
      stamp ??= createOrbStamp();
      paint(ctx, stamp, reduced ? 0 : time, position / durations.open);
    };
    if (instant) {
      draw();
      return;
    }

    let id = 0;
    let last: number | undefined = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0, now - (last ?? now));
      last = now;
      // Only the time beyond the turn belongs to the next stroke.
      if (working) {
        time += Math.max(0, dt - position) / 1000;
      }
      position = clamp(position + (working ? -dt : dt), 0, durations.open);
      draw();
      if (position < durations.open || working) {
        id = requestAnimationFrame(tick);
      }
    };
    const update = () => {
      cancelAnimationFrame(id);
      if (visible && !document.hidden) {
        id = requestAnimationFrame(tick);
      } else {
        last = undefined;
        position = target;
        draw();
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
    stopWatching = () => {
      cancelAnimationFrame(id);
      view?.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
    draw();
    if (!view || visible) {
      visible = true;
      update();
    }
  };
  return { show, stop };
};

// The row says Working or Unread. Only its picture changes here.
export const SidebarOrb = ({ state }: { state: "working" | "unread" }) => {
  const working = state === "working";
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof playback> | null>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    if (!canvas.current) {
      return nothing;
    }
    const mounted = playback(canvas.current);
    scene.current = mounted;
    return mounted.stop;
  }, []);
  useLayoutEffect(() => {
    scene.current?.show(working, reduced);
  }, [working, reduced]);
  return (
    <span aria-hidden="true" {...stylex.props(styles.box)}>
      <span {...stylex.props(styles.dot)} />
      <canvas
        ref={canvas}
        width={side}
        height={side}
        {...stylex.props(styles.canvas)}
      />
      {working && (
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          {...stylex.props(styles.contrast)}
        >
          <circle cx="9" cy="9" r="9" fill="CanvasText" />
          <path
            d="M6 6.5v5M12 6.5v5"
            stroke="Canvas"
            strokeLinecap="round"
            strokeWidth="2"
          />
        </svg>
      )}
    </span>
  );
};

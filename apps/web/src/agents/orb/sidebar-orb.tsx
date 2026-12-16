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
  },
  dot: {
    gridArea: "1 / 1",
    width: `calc(${size.agentIndicatorDot} * 2)`,
    height: `calc(${size.agentIndicatorDot} * 2)`,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.progressBg,
      [media.forcedColors]: "CanvasText",
    },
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

const paint = (
  ctx: CanvasRenderingContext2D,
  stamp: OrbStamp,
  t: number,
  closed: number
) => {
  // Dip into a blink and rise into a listening tilt. Every second peek
  // carries through into a barrel roll, with the softbox staying put.
  const beat = t % 4.8;
  const peek = ease(2.2, 2.65, beat) - ease(3.55, 4.35, beat);
  const blink = ease(2, 2.1, beat) - ease(2.1, 2.24, beat);
  const roll = 2 * Math.PI * ease(6.95, 8.35, t % 9.6);
  const turn = ease(0, 0.88, closed);
  const frame = {
    ...idle,
    reduced: false,
    phase: t,
    attentionAge: t,
    think: 0.66 * (1 - peek),
    listen: peek,
    blink: blink * (1 - turn),
    roll,
    yaw: Math.PI * turn + 0.22 * Math.sin(roll),
    pitch: 0.19 + 0.28 * blink - 0.08 * (1 - Math.cos(roll)),
  };
  const rig = pose(t, frame);
  const shrink = ease(0.16, 1, closed);
  rig.lift =
    (0.055 * Math.sin(t * 3) + 0.05 * peek - 0.07 * blink) * (1 - shrink);
  const body = orbParts(rig, frame, t, jade);
  const r = mix(17.5, 6, shrink);
  ctx.clearRect(0, 0, side, side);
  ctx.save();
  // Crop out the ground shadow. The eyes round the far side before
  // the last sliver of shell gives way to the theme's dot underneath.
  ctx.beginPath();
  ctx.arc(side / 2, side / 2 - rig.lift * r, r + 0.6, 0, 2 * Math.PI);
  ctx.clip();
  ctx.globalAlpha = 1 - ease(0.64, 1, closed);
  stamp.paint(body, r, side, ctx, 0, 0, side, side);
  ctx.restore();
};

// A settled dot needs neither a stamp nor observers. Keep its place in the
// turn so another answer can reverse it without restarting either clock.
const playback = (canvas: HTMLCanvasElement) => {
  let stamp: OrbStamp | undefined;
  let time = 0;
  let closed: number | undefined;
  let stopWatching = nothing;
  const stop = () => {
    stopWatching();
    stopWatching = nothing;
    stamp?.dispose();
    stamp = undefined;
  };
  const show = (working: boolean, reduced: boolean) => {
    stopWatching();
    const target = working ? 0 : durations.open;
    let position = reduced ? target : (closed ?? target);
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
    if (reduced) {
      draw();
      return;
    }

    let id = 0;
    let last: number | undefined = performance.now();
    let visible = false;
    const tick = (now: number) => {
      const dt = Math.max(0, now - (last ?? now));
      last = now;
      position = clamp(position + (working ? -dt : dt), 0, durations.open);
      if (position === 0) {
        time += dt / 1000;
      }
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
    const view = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      update();
    });
    view.observe(canvas);
    document.addEventListener("visibilitychange", update);
    stopWatching = () => {
      cancelAnimationFrame(id);
      view.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
    draw();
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

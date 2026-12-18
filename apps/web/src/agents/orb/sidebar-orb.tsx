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

/** What a chat's Orb shows: its agent answers, its answer needs the person's OK, or it has one they haven't read. */
type SidebarOrbState = "working" | "waiting" | "unread";

const jade = rgbOf(orbColours[stephensPalette]);
const amber = rgbOf(orbColours.amber);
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
  return { body, r: mix(14.5 + 3 * rest, 6, shrink), rings: [] };
};

// Two taps on the glass, then it waits with its hand up and a blink.
const taps = [0.58, 1.06] as const;
const tapLoop = 4.2;
// Reduced motion holds the first tap, its ring just out.
const heldTap = 0.82;

// Up from its own corner, it looks at the reader and taps the glass between
// them: the hand comes nearer at each tap, so it grows, and a ring leaves it.
const tapGlass = (t: number, closed: number) => {
  const beat = t % tapLoop;
  let press = 0;
  for (const at of taps) {
    press += ease(at - 0.2, at, beat) - ease(at, at + 0.26, beat);
  }
  const blink = ease(2.5, 2.59, beat) - ease(2.59, 2.75, beat);
  const shrink = ease(0, handoff, closed);
  const open = 1 - shrink;
  const frame = {
    ...idle,
    reduced: false,
    agents: 1,
    split: 0.75 * (1 - ease(0.03, 0.43, closed)),
    phase: t,
    listen: 0.7 * open,
    blink: blink * open,
    roll: -0.1 * open,
    yaw: Math.PI * shrink + 0.1 * open,
    pitch: (0.06 * press - 0.1) * open,
  };
  const rig = pose(t, frame);
  rig.lift = (0.04 * press - 0.24) * open;
  const body = orbParts(rig, frame, t, amber);
  body.sx = mix(body.sx, 1, shrink);
  body.sy = mix(body.sy, 1, shrink);
  const r = mix(13, 6, shrink);
  const [head, hand] = body.parts;
  if (head) {
    head.x = -0.28 * open;
  }
  if (!hand) {
    return { body, r, rings: [] };
  }
  hand.face = 0;
  // The kit would shade a sub-agent toward lime: the hand is its own.
  hand.color = amber;
  hand.x = (0.66 + 0.1 * press) * open;
  hand.y = (0.55 + 0.11 * press) * open;
  const rings = taps.flatMap((at) => {
    const age = (beat - at) / 0.7;
    return age > 0 && age < 1
      ? [
          {
            x: hand.x,
            y: hand.y,
            r: hand.r + 0.32 * (1 - (1 - age) ** 2),
            alpha: 0.8 * (1 - age) * open,
          },
        ]
      : [];
  });
  hand.r *= 1 + 0.16 * press;
  hand.rad = hand.r * hand.r;
  hand.inv = 1 / hand.r;
  return { body, r, rings };
};

type Act = Exclude<SidebarOrbState, "unread">;

const scenes = { working: sketch, waiting: tapGlass };

const paint = (
  ctx: CanvasRenderingContext2D,
  stamp: OrbStamp,
  act: Act,
  t: number,
  closed: number
) => {
  const { body, r, rings } = scenes[act](t, closed);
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
  if (rings.length === 0) {
    return;
  }
  // Behind the Orb, so a ring never crosses its face.
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  ctx.strokeStyle = orbColours.amber;
  ctx.lineWidth = 2;
  for (const ring of rings) {
    ctx.globalAlpha = ring.alpha;
    ctx.beginPath();
    ctx.arc(
      side / 2 + ring.x * r * body.sx,
      side / 2 - ring.y * r * body.sy,
      ring.r * r,
      0,
      2 * Math.PI
    );
    ctx.stroke();
  }
  ctx.restore();
};

// A settled dot needs neither a stamp nor observers. Keep its place in the
// turn so another answer can reverse it without restarting either clock.
const playback = (canvas: HTMLCanvasElement) => {
  let stamp: OrbStamp | undefined;
  let time = 0;
  // What it last did, which it still does as it closes to the dot.
  let act: Act = "working";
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
  const show = (state: SidebarOrbState, reduced: boolean) => {
    stopWatching();
    stopWatching = nothing;
    const active = state !== "unread";
    if (active && state !== act) {
      act = state;
      time = 0;
    }
    const target = active ? 0 : durations.open;
    const instant = reduced || (!active && document.hidden);
    let position = instant ? target : (closed ?? target);
    if (!active && position === durations.open && !stamp) {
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
        if (!active) {
          ctx.clearRect(0, 0, side, side);
          stop();
        }
        return;
      }
      stamp ??= createOrbStamp();
      const still = act === "waiting" ? heldTap : 0;
      paint(ctx, stamp, act, reduced ? still : time, position / durations.open);
    };
    if (instant) {
      draw();
      return;
    }

    let alive = true;
    let id = 0;
    let last: number | undefined = performance.now();
    const tick = (now: number) => {
      if (!alive) {
        return;
      }
      const dt = Math.max(0, now - (last ?? now));
      last = now;
      // Only the time beyond the turn belongs to the next stroke.
      if (active) {
        time += Math.max(0, dt - position) / 1000;
      }
      position = clamp(position + (active ? -dt : dt), 0, durations.open);
      draw();
      if (alive && (position < durations.open || active)) {
        id = requestAnimationFrame(tick);
      }
    };
    const update = () => {
      if (!alive) {
        return;
      }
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
            if (!alive) {
              return;
            }
            visible = entry?.isIntersecting ?? false;
            update();
          });
    view?.observe(canvas);
    document.addEventListener("visibilitychange", update);
    stopWatching = () => {
      alive = false;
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

// The row says Working, Waiting for you or Unread. Only its picture changes here.
export const SidebarOrb = ({ state }: { state: SidebarOrbState }) => {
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
    scene.current?.show(state, reduced);
  }, [state, reduced]);
  return (
    <span aria-hidden="true" {...stylex.props(styles.box)}>
      <span {...stylex.props(styles.dot)} />
      <canvas
        ref={canvas}
        width={side}
        height={side}
        {...stylex.props(styles.canvas)}
      />
      {state !== "unread" && (
        <svg
          aria-hidden="true"
          width="18"
          height="18"
          {...stylex.props(styles.contrast)}
        >
          {state === "working" ? (
            <circle cx="9" cy="9" r="9" fill="CanvasText" />
          ) : (
            <>
              <circle cx="7.5" cy="10.5" r="7.5" fill="CanvasText" />
              <circle cx="15.5" cy="2.5" r="2.5" fill="CanvasText" />
            </>
          )}
          <path
            d={state === "working" ? "M6 6.5v5M12 6.5v5" : "M5 8v5M10 8v5"}
            stroke="Canvas"
            strokeLinecap="round"
            strokeWidth="2"
          />
        </svg>
      )}
    </span>
  );
};

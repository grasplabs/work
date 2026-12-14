import { durations } from "@grasp-os/ui/lib/tokens.values";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";

import {
  clamp,
  mix,
  orbMotion,
  orbParts,
  rgbOf,
} from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import { createOrbStamp } from "../agents/orb/stage.ts";
import type { OrbStamp } from "../agents/orb/stage.ts";
import leftHandSrc from "../first-run-pictures/home/left.webp";
import rightHandSrc from "../first-run-pictures/home/right.webp";
import { shutterStyles } from "./home-done-shutter-styles.ts";
import {
  clearOrbPointer,
  createOrbLife,
  noteOrbPointer,
  pointerToOrbGaze,
  REST_GAZE_X,
  REST_GAZE_Y,
  REST_LIFE_FRAME,
  setOrbButtonHover,
  stepOrbLife,
} from "./home-orb-life.ts";
import type { OrbLifeFrame, OrbLifeState } from "./home-orb-life.ts";

// Home's roller shutter empty state (Round 5 design):
// - Empty Home arrival or just cleared the last task (`mode="closing"`):
//   the open well fades in, the Orb hangs on the center handle and pulls the
//   slatted shutter down with a subtle slat pulse, lets go as the handle
//   settles on the bottom rail, takes three light cushioned hops to the
//   bottom-right corner, turns back toward the person with a soft blink, and
//   keeps its speech bubble visible above it while closed.
// - Already settled (`mode="closed"`): closed in the corner pose with the
//   speech bubble visible immediately; while motion is allowed and the tab
//   is visible, the Orb tracks the pointer smoothly, relaxes into curious
//   idle glances, blinks organically with occasional double-blinks, and
//   responds softly to hover.
// - Pressing the settled Orb gives a playful poke/wiggle/squint reaction;
//   pressing it four times within a rolling 3 s window triggers a tickled
//   laugh reaction and switches the bubble to "Stop tickling me!" until 4 s
//   of calm pass.
// - New task arrives (`mode="opening"`): within 300 ms (`durations.open`)
//   the Orb glances up, nudges the bottom rail, hops off to the right, and
//   the shutter rolls straight up (counter-translating any narrow-screen
//   list shift so the rail stays locked in place).
// - Reduced motion or hidden tab: straight to closed in the settled pose
//   with the speech bubble visible (opacity-only transition, no canvas poke
//   motion under reduced motion) and straight to open.

/** Exact shutter timeline constants (ms), matching Round 5. */
const CLOSE_MS = 2480;
const RELEASE_MS = 2740;
const WALK_STOP_MS = 3640;
const WALK_END_MS = 3860;
const OPEN_MS = durations.open;
const POKE_MS = 460;
const TICKLE_ANIM_MS = 920;
const RETARGET_DECAY_MS = 120;
const PIVOT = -10;

/** Consecutive Orb presses within `TICKLE_WINDOW_MS` needed to trigger the tickle easter egg. */
const TICKLE_THRESHOLD = 4;
/** Rolling window (ms) for counting consecutive Orb presses. */
export const TICKLE_WINDOW_MS = 3000;
/** Calm duration (ms) before the tickled bubble returns to its resting line. */
export const TICKLE_COOLDOWN_MS = 4000;

const PIGMENT = rgbOf(orbColours[stephensPalette]);

export type ShutterMode = "closing" | "closed" | "opening";

const ease = (t: number, a: number, b: number): number => {
  const u = clamp((t - a) / (b - a));
  return u * u * (3 - 2 * u);
};

const mm = (
  t: number,
  keys: readonly (readonly [number, number])[]
): number => {
  for (let j = 1; j < keys.length; j += 1) {
    const prev = keys[j - 1];
    const curr = keys[j];
    if (prev !== undefined && curr !== undefined && t < curr[0]) {
      return mix(prev[1], curr[1], ease(t, prev[0], curr[0]));
    }
  }
  return keys.at(-1)?.[1] ?? 0;
};

const isDarkDocument = (): boolean =>
  document.documentElement.classList.contains("dark") ||
  document.documentElement.dataset.mode === "dark";

const mechanical = (t: number, K: number, H: number): number => {
  if (t < 700) {
    return (
      mm(t, [
        [0, -154],
        [115, -154],
        [495, 23],
        [620, 15],
        [700, 17],
      ]) * K
    );
  }
  if (t <= 1920) {
    const u = (t - 700) / 1220;
    const s = u * u * (2.44 - 1.44 * u);
    const raw = mix(17 * K, H, s);
    return (
      raw +
      0.48 *
        K *
        Math.sin((raw / (38 * K)) * Math.PI * 2) *
        Math.sin(Math.PI * u)
    );
  }
  return (
    H +
    K *
      mm(t, [
        [1920, 0],
        [1948, 1.8],
        [2024, -4.7],
        [2120, 0],
        [2186, -0.6],
        [2240, 0],
      ])
  );
};

interface WalkPose {
  orbX: number;
  bodyY: number;
  lift: number;
  angle: number;
  dx: number;
  dy: number;
  squish: number;
  blink: number;
}

const walkPose = (ms: number, targetX: number): WalkPose => {
  const hopScale = clamp((targetX - 80) / 170) * 0.35 + 0.65;
  if (ms <= RELEASE_MS) {
    const u = ease(ms, CLOSE_MS, RELEASE_MS);
    const pre = ease(ms, 2640, RELEASE_MS);
    return {
      orbX: 0,
      bodyY: -51 - 1.5 * Math.sin(Math.PI * u) + 2 * pre,
      lift: 0,
      angle: mix(-3, 0, ease(ms, CLOSE_MS, 2640)) + 2.5 * pre,
      dx: mix(-0.57, 0.86, ease(ms, 2490, 2700)),
      dy: mix(-0.46, 0.05, ease(ms, 2490, 2700)),
      squish: 0.042 * pre,
      blink: 0,
    };
  }
  if (ms <= WALK_STOP_MS) {
    const hops = [
      [RELEASE_MS, 3040, 0, 0.35, 14.5 * hopScale, 7.5, false],
      [3040, 3350, 0.35, 0.73, 15.5 * hopScale, 8, false],
      [3350, WALK_STOP_MS, 0.73, 1, 10 * hopScale, 5, true],
    ] as const;
    for (const [t0, t1, x0, x1, height, lean, lastHop] of hops) {
      if (ms <= t1) {
        const u = clamp((ms - t0) / (t1 - t0));
        const uAir = clamp((u - 0.08) / 0.84);
        const air = Math.sin(Math.PI * uAir);
        const lift = height * air ** 0.85;
        const touch = Math.cos(Math.PI * clamp(u / 0.14)) * 0.5 + 0.5;
        const landTouch = Math.cos(Math.PI * clamp((1 - u) / 0.14)) * 0.5 + 0.5;
        const contact = Math.max(touch, landTouch);
        const orbX = targetX * mix(x0, x1, ease(u, 0.05, 0.95));
        const bodyY = -51 - lift + 2 * contact;
        const squish = 0.042 * contact - 0.032 * air;
        const angle = lastHop
          ? mm(u, [
              [0, 2.5],
              [0.35, lean],
              [0.78, 0.5],
              [1, -3],
            ])
          : mix(2.5, lean, Math.sin(Math.PI * clamp(u / 0.78)));
        return {
          orbX,
          bodyY,
          lift,
          angle,
          dx: 0.86,
          dy: 0.05 - 0.14 * air,
          squish,
          blink: 0,
        };
      }
    }
  }
  if (ms < WALK_END_MS) {
    return {
      orbX:
        targetX +
        mm(ms, [
          [WALK_STOP_MS, 0],
          [3695, 2],
          [3775, -0.5],
          [WALK_END_MS, 0],
        ]),
      bodyY:
        -51 +
        mm(ms, [
          [WALK_STOP_MS, 2],
          [3690, 2.8],
          [3770, -0.8],
          [WALK_END_MS, 0],
        ]),
      lift: 0,
      squish: mm(ms, [
        [WALK_STOP_MS, 0.042],
        [3690, 0.05],
        [3770, -0.012],
        [WALK_END_MS, 0],
      ]),
      angle: mm(ms, [
        [WALK_STOP_MS, -3],
        [3700, -3.6],
        [3785, 0.8],
        [WALK_END_MS, 0],
      ]),
      dx: mix(0.86, -0.22, ease(ms, 3620, 3840)),
      dy: mix(0.05, -0.1, ease(ms, 3620, 3840)),
      blink: Math.sin(Math.PI * ease(ms, 3690, 3830)) ** 2,
    };
  }
  return {
    orbX: targetX,
    bodyY: -51,
    lift: 0,
    angle: 0,
    dx: -0.22,
    dy: -0.1,
    squish: 0,
    blink: 0,
  };
};

type ReactionKind = "poke" | "tickle";

interface ReactionState {
  kind: ReactionKind;
  dir: 1 | -1;
  elapsed: number;
  duration: number;
  carry: ReactionDelta;
  carryMix: number;
}

interface ReactionDelta {
  dx: number;
  dy: number;
  offsetX: number;
  lift: number;
  angle: number;
  squish: number;
  blink: number;
  smile: number;
}

const reactionDelta = (
  kind: ReactionKind,
  dir: 1 | -1,
  elapsed: number,
  duration: number
): ReactionDelta => {
  const u = clamp(elapsed / duration);
  if (u <= 0 || u >= 1) {
    return {
      dx: 0,
      dy: 0,
      offsetX: 0,
      lift: 0,
      angle: 0,
      squish: 0,
      blink: 0,
      smile: 0,
    };
  }
  if (kind === "poke") {
    const impact = Math.sin(Math.PI * ease(u, 0, 0.22));
    const air = Math.sin(Math.PI * ease(u, 0.12, 0.84));
    const land = Math.sin(Math.PI * ease(u, 0.78, 1));
    const decay = (1 - u) ** 1.35;
    return {
      dx: dir * 0.34 * Math.sin(Math.PI * u),
      dy: -0.34 * Math.sin(Math.PI * u),
      offsetX:
        -2 * Math.sin(Math.PI * u) +
        dir * 3.5 * Math.sin(u * Math.PI * 2) * decay,
      lift: 10.5 * air ** 0.9 - 2.2 * impact,
      angle: dir * 11 * Math.sin(u * Math.PI * 2.5) * decay,
      squish: 0.095 * impact - 0.055 * air + 0.04 * land,
      blink: Math.sin(Math.PI * ease(u, 0, 0.24)) ** 2,
      smile: 0.65 * Math.sin(Math.PI * ease(u, 0.16, 0.92)),
    };
  }
  const hop1 = Math.sin(Math.PI * ease(u, 0.04, 0.48));
  const hop2 = Math.sin(Math.PI * ease(u, 0.46, 0.92));
  const decay = (1 - u) ** 1.1;
  const smile = ease(u, 0.03, 0.15) * (1 - ease(u, 0.78, 1));
  const squishIn = ease(u, 0, 0.07);
  return {
    dx: 0.38 * Math.sin(u * Math.PI * 4) * decay,
    dy:
      -0.28 * Math.sin(Math.PI * u) - 0.18 * Math.sin(u * Math.PI * 2) * decay,
    offsetX:
      -3.5 * Math.sin(Math.PI * u) +
      dir * 5.5 * Math.sin(u * Math.PI * 4) * decay,
    lift: 14 * hop1 ** 0.85 + 11 * hop2 ** 0.85,
    angle: dir * 16 * Math.sin(u * Math.PI * 5.5) * decay,
    squish: 0.09 * Math.cos(u * Math.PI * 6) * decay * squishIn,
    blink: 0,
    smile: 0.95 * smile,
  };
};

interface CanvasKit {
  ctx: CanvasRenderingContext2D;
  stamp: OrbStamp;
  hands: { left: HTMLImageElement; right: HTMLImageElement };
}

interface EngineState {
  mode: ShutterMode;
  time: number;
  last: number;
  from: number;
  ride: number;
  scroll: number;
  launchSwing: number;
  curOrbX: number;
  openFromCorner: boolean;
  openStartX: number;
  mobileShift: number;
  W: number;
  H: number;
  K: number;
  dpr: number;
  targetX: number;
  orb: ReturnType<typeof orbMotion>;
  reaction: ReactionState | null;
  life: OrbLifeState;
  lifeFrame: OrbLifeFrame;
  pendingPointer: { clientX: number; clientY: number; dirty: boolean };
  idleLastNow: number | null;
  still: boolean;
  rafId: number;
  origin: number | null;
  dark: boolean;
}

const drawShadow = (
  ctx: CanvasRenderingContext2D,
  dark: boolean,
  x: number,
  y: number,
  w: number,
  h: number,
  alpha: number
) => {
  if (alpha <= 0.001) {
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w, h);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, dark ? "#020a08" : "#203d32");
  g.addColorStop(1, dark ? "#020a0800" : "#203d3200");
  ctx.globalAlpha *= clamp(alpha);
  ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
};

const drawBrackets = (
  ctx: CanvasRenderingContext2D,
  dark: boolean,
  pivot: number,
  gripX: number,
  bailY: number
) => {
  const hardware = dark ? "#83968f" : "#9ba6a2";
  const bright = dark ? "#b4c3bd" : "#f9fbfa";
  const low = dark ? "#566a61" : "#87928e";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const s of [-1, 1]) {
    const x = 45 * s;
    ctx.beginPath();
    ctx.roundRect(x - 6, pivot - 5, 12, 10, 3);
    ctx.fillStyle = dark ? "#53645e" : "#c6cdca";
    ctx.fill();
    ctx.strokeStyle = dark ? "#182e26" : "#b4bdb9";
    ctx.lineWidth = 0.8;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x, pivot);
    ctx.lineTo(x + gripX, bailY);
    ctx.lineTo(39 * s + gripX, bailY);
    ctx.strokeStyle = low;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = hardware;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, pivot, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = bright;
    ctx.fill();
    ctx.strokeStyle = low;
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }
};

const drawGrip = (
  ctx: CanvasRenderingContext2D,
  dark: boolean,
  gripX: number,
  bailY: number
) => {
  const hardware = dark ? "#83968f" : "#9ba6a2";
  const bright = dark ? "#b4c3bd" : "#f9fbfa";
  const low = dark ? "#566a61" : "#87928e";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.save();
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 3;
  ctx.shadowColor = "#122c213d";
  ctx.beginPath();
  ctx.moveTo(gripX - 45, bailY);
  ctx.lineTo(gripX + 45, bailY);
  ctx.strokeStyle = low;
  ctx.lineWidth = 7.3;
  ctx.stroke();
  ctx.restore();

  const finish = ctx.createLinearGradient(0, bailY - 3, 0, bailY + 3);
  finish.addColorStop(0, bright);
  finish.addColorStop(0.55, dark ? "#91a39d" : "#d7dedb");
  finish.addColorStop(1, hardware);
  ctx.beginPath();
  ctx.moveTo(gripX - 45, bailY);
  ctx.lineTo(gripX + 45, bailY);
  ctx.strokeStyle = finish;
  ctx.lineWidth = 5.8;
  ctx.stroke();
};

const drawHand = (
  ctx: CanvasRenderingContext2D,
  im: HTMLImageElement,
  x: number,
  y: number,
  theta: number,
  scale = 1,
  alpha = 1
) => {
  if (alpha <= 0.001 || !im.complete || im.naturalWidth === 0) {
    return;
  }
  const w = 22 * scale;
  const h = (w * im.naturalHeight) / im.naturalWidth;
  ctx.save();
  ctx.globalAlpha *= clamp(alpha);
  ctx.translate(x, y);
  ctx.rotate((theta * Math.PI) / 180);
  ctx.drawImage(im, -w / 2, -h / 2, w, h);
  ctx.restore();
};

const drawOrb = (
  kit: CanvasKit,
  orb: ReturnType<typeof orbMotion>,
  ox: number,
  oy: number,
  angle: number,
  dx: number,
  dy: number,
  squish: number,
  blink: number,
  quiet: boolean,
  dt: number,
  alpha = 1,
  smile = 0,
  aperture = 1,
  asym = 0
) => {
  orb.gaze({ x: dx, y: dy });
  const { rig, frame, t } = orb.step(dt, quiet);
  frame.blink = blink;
  if (smile > 0) {
    rig.gesture.smile = Math.max(rig.gesture.smile, smile);
  }
  if (!quiet) {
    rig.gesture.eye *= aperture;
    rig.gesture.asym += asym;
  }
  rig.stretch = [rig.stretch[0] * (1 + squish), rig.stretch[1] * (1 - squish)];
  rig.lift = 0;
  const parts = orbParts(rig, frame, t, PIGMENT);
  const orbSize = 90;
  const n = 258;
  kit.ctx.save();
  kit.ctx.globalAlpha *= clamp(alpha);
  kit.ctx.translate(ox, oy);
  kit.ctx.rotate((angle * Math.PI) / 180);
  kit.ctx.beginPath();
  kit.ctx.rect(-61, -61, 122, 107);
  kit.ctx.clip();
  kit.stamp.paint(parts, orbSize, n, kit.ctx, -n / 4, -n / 4, n / 2, n / 2);
  kit.ctx.restore();
};

const drawClosingPhase = (
  kit: CanvasKit,
  state: EngineState,
  ms: number,
  rail: number,
  dt: number
) => {
  const { ctx: c, hands } = kit;
  const { W, H, K, dark } = state;
  const offset = (H - rail) / K;
  const land = 1 - clamp((offset - 4) / 110);
  const settle =
    2.55 * Math.sin(Math.PI * land) +
    mm(ms, [
      [0, 0],
      [1805, 0],
      [1920, 3.8],
      [2010, -1.7],
      [2120, 0.8],
      [2250, 0],
    ]);
  const bodyY = Math.min(67, offset - 51) + settle;
  const bailY = mix(26, -29, land);
  const swing = mm(ms, [
    [0, -4],
    [470, 6.4],
    [760, -5.5],
    [1210, 3.8],
    [1600, -2.8],
    [1890, 1.6],
    [2110, -0.8],
    [2360, 0],
  ]);
  state.scroll = swing;
  const angle = mm(ms, [
    [0, -9],
    [477, 6],
    [805, -7],
    [1310, 5],
    [1760, -3],
    [1960, 2],
    [2180, -5],
    [2480, -3],
  ]);
  const gripX = swing * 0.34;
  const dx = mm(ms, [
    [0, -0.45],
    [430, 0.48],
    [740, 0.74],
    [1330, -0.4],
    [1770, 0.1],
    [2080, 0.07],
    [2370, -0.57],
  ]);
  const dy = mm(ms, [
    [0, 0.8],
    [510, 0.9],
    [800, -0.91],
    [1170, 0.75],
    [1790, 0.92],
    [2080, 0.32],
    [2370, -0.46],
  ]);
  const impact = Math.sin(Math.PI * ease(offset, 2, 122));
  const squish =
    0.064 * impact - 0.024 * Math.sin(Math.PI * ease(ms, 260, 660));
  const blink = Math.sin(Math.PI * ease(offset, 6, 111)) ** 2;
  state.curOrbX = swing;
  c.save();
  c.translate(W / 2, rail);
  c.scale(K, K);
  drawShadow(c, dark, swing + 1, bodyY + 6, 53, 49, dark ? 0.31 : 0.105);
  if (land > 0) {
    drawShadow(c, dark, 0, offset - 5, 68, 8, land * (dark ? 0.61 : 0.24));
  }
  drawBrackets(c, dark, PIVOT, gripX, bailY);
  drawOrb(
    kit,
    state.orb,
    swing,
    bodyY,
    angle,
    dx,
    dy,
    squish,
    blink,
    false,
    dt
  );
  drawGrip(c, dark, gripX, bailY);
  drawHand(c, hands.left, gripX - 25, bailY - 0.3, -13 - angle * 0.35);
  drawHand(c, hands.right, gripX + 25, bailY - 0.3, 12 - angle * 0.35);
  c.restore();
};

interface ComposedWalkPose extends WalkPose {
  smile: number;
  aperture: number;
  asym: number;
  quiet: boolean;
}

const ZERO_DELTA: ReactionDelta = {
  dx: 0,
  dy: 0,
  offsetX: 0,
  lift: 0,
  angle: 0,
  squish: 0,
  blink: 0,
  smile: 0,
};

const reactionCarryWeight = (elapsed: number): number =>
  (1 - clamp(elapsed / RETARGET_DECAY_MS)) ** 3;

/** Current reaction delta with smooth cubic-out decay of any prior rapid-press pose. */
const effectiveReactionDelta = (
  reaction: ReactionState | null
): ReactionDelta => {
  if (reaction === null) {
    return ZERO_DELTA;
  }
  const fresh = reactionDelta(
    reaction.kind,
    reaction.dir,
    reaction.elapsed,
    reaction.duration
  );
  const weight = reactionCarryWeight(reaction.elapsed);
  if (weight <= 0.0001) {
    return fresh;
  }
  const { carry } = reaction;
  return {
    dx: fresh.dx + carry.dx * weight,
    dy: fresh.dy + carry.dy * weight,
    offsetX: fresh.offsetX + carry.offsetX * weight,
    lift: fresh.lift + carry.lift * weight,
    angle: fresh.angle + carry.angle * weight,
    squish: fresh.squish + carry.squish * weight,
    blink: clamp(Math.max(fresh.blink, carry.blink * weight)),
    smile: clamp(Math.max(fresh.smile, carry.smile * weight)),
  };
};

const effectiveReactionMix = (reaction: ReactionState | null): number => {
  if (reaction === null) {
    return 0;
  }
  const freshMix = Math.sin(
    Math.PI * clamp(reaction.elapsed / reaction.duration)
  );
  return Math.max(
    freshMix,
    reaction.carryMix * reactionCarryWeight(reaction.elapsed)
  );
};

const composeWalkPose = (
  ms: number,
  targetX: number,
  done: boolean,
  still: boolean,
  lifeFrame: OrbLifeFrame,
  reaction: ReactionState | null
): ComposedWalkPose => {
  const base = walkPose(ms, targetX);
  const quiet = done && (still || document.hidden);
  const alive = done && !quiet;
  const life = alive ? lifeFrame : REST_LIFE_FRAME;
  const delta = effectiveReactionDelta(reaction);
  const reactionMix = effectiveReactionMix(reaction);
  const gazeDx = alive ? mix(life.dx, base.dx, reactionMix * 0.6) : base.dx;
  const gazeDy = alive ? mix(life.dy, base.dy, reactionMix * 0.6) : base.dy;
  const idleBlink = alive ? life.blink : 0;
  return {
    orbX: base.orbX + delta.offsetX,
    bodyY: base.bodyY + life.bodyYOffset - delta.lift,
    lift: Math.max(0, base.lift + delta.lift),
    angle: base.angle + life.angle + delta.angle,
    dx: clamp(gazeDx + delta.dx, -1, 1),
    dy: clamp(gazeDy + delta.dy, -1, 1),
    squish: base.squish + life.squish + delta.squish,
    blink: clamp(Math.max(base.blink, idleBlink, delta.blink)),
    smile: Math.max(life.smile, delta.smile),
    aperture: alive ? mix(life.aperture, 1, reactionMix) : 1,
    asym: alive ? mix(life.asym, 0, reactionMix) : 0,
    quiet,
  };
};

const drawWalkPhase = (
  kit: CanvasKit,
  state: EngineState,
  ms: number,
  done: boolean,
  dt: number
) => {
  const { ctx: c, hands } = kit;
  const { W, H, K, targetX, dark } = state;
  const bailY =
    ms <= RELEASE_MS
      ? mm(ms, [
          [2510, -29],
          [2640, -19.2],
          [2700, -20.2],
          [RELEASE_MS, -20],
        ])
      : -20;
  const p = composeWalkPose(
    ms,
    targetX,
    done,
    state.still,
    state.lifeFrame,
    state.reaction
  );
  state.curOrbX = p.orbX;
  state.scroll = 0;
  const orbInFront = ms >= 2785;
  const hProg = ease(ms, CLOSE_MS, 2680);
  const hAlpha = ms >= 2680 ? 0 : 1 - ease(ms, 2500, 2670);
  const hScale = mix(1, 0.32, hProg);
  const hX = mix(25, 13, hProg);
  const hY = mix(-29.3, -36, hProg);
  const floorAlpha = (dark ? 0.58 : 0.22) * (1 - clamp(p.lift / 22) * 0.42);
  const floorW = mix(52, 36, clamp(p.lift / 20));
  c.save();
  c.translate(W / 2, H);
  c.scale(K, K);
  drawBrackets(c, dark, PIVOT, 0, bailY);
  if (orbInFront) {
    drawGrip(c, dark, 0, bailY);
  }
  drawShadow(c, dark, p.orbX + 1, p.bodyY + 6, 50, 46, dark ? 0.29 : 0.095);
  drawShadow(c, dark, p.orbX, -5, floorW, 7.5, floorAlpha);
  drawOrb(
    kit,
    state.orb,
    p.orbX,
    p.bodyY,
    p.angle,
    p.dx,
    p.dy,
    p.squish,
    p.blink,
    p.quiet,
    dt,
    1,
    p.smile,
    p.aperture,
    p.asym
  );
  if (!orbInFront) {
    drawGrip(c, dark, 0, bailY);
    if (hAlpha > 0.001) {
      drawHand(c, hands.left, -hX, hY, -13 - p.angle * 0.35, hScale, hAlpha);
      drawHand(c, hands.right, hX, hY, 12 - p.angle * 0.35, hScale, hAlpha);
    }
  }
  c.restore();
};

const drawOpenFromCorner = (
  kit: CanvasKit,
  state: EngineState,
  ms: number,
  rail: number,
  dt: number
) => {
  const { ctx: c } = kit;
  const { W, H, K, targetX, dark } = state;
  c.save();
  c.translate(W / 2, rail);
  c.scale(K, K);
  drawBrackets(c, dark, PIVOT, 0, -20);
  drawGrip(c, dark, 0, -20);
  c.restore();
  const orbAlpha = 1 - ease(ms, 120, 210);
  if (orbAlpha <= 0.001) {
    return;
  }
  const nudgeP = Math.sin(Math.PI * ease(ms, 0, 62));
  const stepP = ease(ms, 45, 215);
  const orbX = mix(state.openStartX, targetX + 112, stepP);
  const lift = 8 * nudgeP + 12 * Math.sin(Math.PI * stepP);
  const bodyY = -51 - lift;
  const angle = mix(-5 * nudgeP, 11, stepP);
  const squish = -0.045 * nudgeP - 0.025 * Math.sin(Math.PI * stepP);
  const dx = mix(-0.12, 0.85, ease(ms, 40, 125));
  const dy = mix(-0.92, -0.18, ease(ms, 45, 135));
  c.save();
  c.translate(W / 2, H);
  c.scale(K, K);
  drawShadow(
    c,
    dark,
    orbX + 1,
    bodyY + 6,
    46,
    42,
    (dark ? 0.25 : 0.08) * orbAlpha
  );
  drawShadow(
    c,
    dark,
    orbX,
    -5,
    42,
    6.5,
    (dark ? 0.48 : 0.18) * orbAlpha * (1 - clamp(lift / 20) * 0.5)
  );
  drawOrb(
    kit,
    state.orb,
    orbX,
    bodyY,
    angle,
    dx,
    dy,
    squish,
    0,
    false,
    dt,
    orbAlpha
  );
  c.restore();
};

const drawOpenMidClose = (
  kit: CanvasKit,
  state: EngineState,
  ms: number,
  rail: number,
  climb: number,
  done: boolean,
  dt: number
) => {
  const { ctx: c, hands } = kit;
  const { W, H, K, dark } = state;
  const offset = (H - rail) / K;
  const land = 1 - clamp((offset - 4) / 110);
  const push = Math.sin(Math.PI * ease(ms, 0, 74));
  const bodyY = Math.min(67, offset - 51) + push * 3;
  const bailY = mix(26, -29, land) - push;
  const energy = 1 - climb;
  const swing = state.launchSwing * energy - 5 * Math.sin(Math.PI * climb);
  state.scroll = swing;
  const angle = -2 * energy - 5 * Math.sin(Math.PI * climb);
  const gripX = swing * 0.34;
  const squish = 0.04 * push - 0.035 * Math.sin(climb * Math.PI);
  c.save();
  c.translate(W / 2, rail);
  c.scale(K, K);
  drawShadow(c, dark, swing + 1, bodyY + 6, 53, 49, dark ? 0.31 : 0.105);
  if (land > 0) {
    drawShadow(c, dark, 0, offset - 5, 68, 8, land * (dark ? 0.61 : 0.24));
  }
  drawBrackets(c, dark, PIVOT, gripX, bailY);
  drawOrb(kit, state.orb, swing, bodyY, angle, -0.46, -1, squish, 0, done, dt);
  drawGrip(c, dark, gripX, bailY);
  drawHand(c, hands.left, gripX - 25, bailY - 0.3, -13 - angle * 0.35);
  drawHand(c, hands.right, gripX + 25, bailY - 0.3, 12 - angle * 0.35);
  c.restore();
};

const drawCanvasFrame = (
  kit: CanvasKit,
  state: EngineState,
  ms: number,
  rail: number,
  climb: number,
  done: boolean,
  dt: number
) => {
  const opening = state.mode === "opening";
  kit.ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  kit.ctx.clearRect(0, 0, state.W, state.H);
  kit.ctx.imageSmoothingQuality = "high";
  if (!opening && ms <= CLOSE_MS) {
    drawClosingPhase(kit, state, ms, rail, dt);
  } else if (!opening) {
    drawWalkPhase(kit, state, ms, done, dt);
  } else if (state.openFromCorner) {
    drawOpenFromCorner(kit, state, ms, rail, dt);
  } else {
    drawOpenMidClose(kit, state, ms, rail, climb, done, dt);
  }
};

const cancelEngineFrame = (state: EngineState): void => {
  cancelAnimationFrame(state.rafId);
  state.rafId = 0;
  state.idleLastNow = null;
};

const prepareEngineForMode = (
  state: EngineState,
  mode: ShutterMode,
  mobileShift: number
): void => {
  const fromClosing = state.mode === "closing";
  const pastClose = state.time >= CLOSE_MS;
  state.from = fromClosing ? state.ride : 1;
  state.launchSwing = state.scroll;
  state.openFromCorner = fromClosing ? pastClose : true;
  state.openStartX = fromClosing && pastClose ? state.curOrbX : state.targetX;
  state.mode = mode;
  state.mobileShift = mode === "opening" ? mobileShift : 0;
  state.time = 0;
  state.last = 0;
  state.origin = null;
  if (mode !== "opening") {
    state.orb = orbMotion(0.3, { externalBlink: true });
    state.life = createOrbLife();
    state.lifeFrame = REST_LIFE_FRAME;
    state.pendingPointer.dirty = false;
    if (mode === "closed") {
      state.orb.gaze({ x: REST_GAZE_X, y: REST_GAZE_Y });
      state.orb.step(0, true);
    }
  }
};

const shutterStateOf = (mode: ShutterMode, settled: boolean): ShutterMode => {
  if (mode === "opening") {
    return "opening";
  }
  return settled ? "closed" : "closing";
};

/**
 * Home's empty state: the roller shutter pulled down by Grasp's Orb.
 * - `mode="closing"` on empty Home arrival or when the last task just faded out
 *   (plays closing + walk, then settles with the speech bubble always visible).
 * - `mode="closed"` already settled in the corner pose with the speech bubble visible.
 * - `mode="opening"` when a new task arrives while shuttered (300 ms roll-up over the new card).
 */
export const HomeDoneShutter = ({
  mode,
  overlay = false,
  mobileShift = 0,
  onOpened,
}: {
  mode: ShutterMode;
  /** True while rolling up over arriving cards. */
  overlay?: boolean;
  /** Vertical px the card column shifted on narrow screens when a new row appeared above it. */
  mobileShift?: number;
  /** Called once the 300 ms opening animation finishes (or immediately under reduced motion). */
  onOpened?: () => void;
}) => {
  const { t } = useLingui();
  const still = useReducedMotion();
  const tipId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const bayRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLDivElement>(null);
  const doorRef = useRef<HTMLDivElement>(null);
  const shadeRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const orbHitRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLOutputElement>(null);
  const tipArrowRef = useRef<HTMLSpanElement>(null);
  const onOpenedRef = useRef(onOpened);

  useEffect(() => {
    onOpenedRef.current = onOpened;
  }, [onOpened]);

  const [settled, setSettled] = useState(
    () => mode === "closed" || still || document.hidden
  );
  const [tickled, setTickled] = useState(false);
  const pressTimesRef = useRef<number[]>([]);
  const pokeDirRef = useRef<1 | -1>(1);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Sync settled and tickle state whenever `mode` or `still` changes.
  const [syncedMode, setSyncedMode] = useState(mode);
  if (syncedMode !== mode) {
    setSyncedMode(mode);
    setTickled(false);
    if (mode === "opening") {
      setSettled(false);
    } else {
      setSettled(mode === "closed" || still || document.hidden);
    }
  } else if (still && mode !== "opening" && !settled) {
    setSettled(true);
  }

  const tipOpen = mode !== "opening" && settled;

  // Persistent animation state across mode transitions (closing -> opening mid-flight).
  const engineRef = useRef<EngineState | null>(null);
  const kitRef = useRef<CanvasKit | null>(null);
  const drawRef = useRef<((ms: number, dtOverride?: number) => void) | null>(
    null
  );
  const startIdleRef = useRef<(() => void) | null>(null);
  const triggerReactionRef = useRef<
    ((kind: ReactionKind, dir: 1 | -1) => void) | null
  >(null);

  // Set up shared WebGL Orb stamp, hand images, resize observer and theme observer once.
  useEffect(() => {
    const canvas = canvasRef.current;
    const bay = bayRef.current;
    const stage = stageRef.current;
    const back = backRef.current;
    const door = doorRef.current;
    const shade = shadeRef.current;
    const orbHit = orbHitRef.current;
    const tip = tipRef.current;
    const tipArrow = tipArrowRef.current;
    if (
      canvas === null ||
      bay === null ||
      stage === null ||
      back === null ||
      door === null ||
      shade === null
    ) {
      return nothing;
    }

    const left = new Image();
    left.src = leftHandSrc;
    const right = new Image();
    right.src = rightHandSrc;
    const ctx = canvas.getContext("2d");
    const stamp = ctx === null ? null : createOrbStamp();
    if (ctx !== null && stamp !== null) {
      kitRef.current = { ctx, stamp, hands: { left, right } };
    }

    const state: EngineState = {
      mode: "closed",
      time: 0,
      last: 0,
      from: 1,
      ride: 1,
      scroll: 0,
      launchSwing: 0,
      curOrbX: 250,
      openFromCorner: true,
      openStartX: 250,
      mobileShift: 0,
      W: 616,
      H: 640,
      K: 1,
      dpr: 2,
      targetX: 250,
      orb: orbMotion(0.3, { externalBlink: true }),
      reaction: null,
      life: createOrbLife(),
      lifeFrame: REST_LIFE_FRAME,
      pendingPointer: { clientX: 0, clientY: 0, dirty: false },
      idleLastNow: null,
      still: false,
      rafId: 0,
      origin: null,
      dark: isDarkDocument(),
    };
    engineRef.current = state;

    const positionOrbUI = () => {
      if (orbHit === null || tip === null || tipArrow === null) {
        return;
      }
      const { W, H, K, targetX } = state;
      const cx = W / 2 + targetX * K;
      const cy = H - 51 * K;
      const r = 43 * K;
      orbHit.style.left = `${Math.round(cx - r)}px`;
      orbHit.style.top = `${Math.round(cy - r)}px`;
      orbHit.style.width = `${Math.round(r * 2)}px`;
      orbHit.style.height = `${Math.round(r * 2)}px`;
      const rightPad = W < 440 ? 10 : 12;
      const tipBottom = Math.round(H - (cy - r) + 13);
      const arrowRight = Math.max(16, Math.round(W - cx - rightPad));
      tip.style.right = `${rightPad}px`;
      tip.style.bottom = `${tipBottom}px`;
      tip.style.setProperty(
        "--shutter-tip-origin",
        `calc(100% - ${arrowRight}px)`
      );
      tipArrow.style.right = `${arrowRight}px`;
    };

    const measure = () => {
      const W = bay.clientWidth || stage.clientWidth || 616;
      const H = bay.clientHeight || stage.clientHeight || 320;
      const K = clamp((W - 320) / 270) * 0.23 + 0.77;
      const shoe = Math.round(20 * K);
      const pitch = Math.round(38 * K);
      const targetX = Math.max(96, W / (2 * K) - 58);
      const dpr = Math.min(2, window.devicePixelRatio || 2);
      state.W = W;
      state.H = H;
      state.K = K;
      state.targetX = targetX;
      state.dpr = dpr;
      const cw = Math.max(1, Math.round(W * dpr));
      const ch = Math.max(1, Math.round(H * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      bay.style.setProperty("--shutter-rail", `${shoe}px`);
      bay.style.setProperty("--shutter-pitch", `${pitch}px`);
      positionOrbUI();
    };

    const draw = (ms: number, dtOverride?: number) => {
      state.time = ms;
      const opening = state.mode === "opening";
      const dt =
        dtOverride ?? Math.max(0, Math.min(0.045, (ms - state.last) / 1000));
      state.last = ms;
      const end = opening ? OPEN_MS : WALK_END_MS;
      const done = ms >= end;
      const { H, K } = state;

      let climb = 0;
      let rail = H;
      if (opening) {
        if (state.openFromCorner) {
          climb = ease(ms, 24, OPEN_MS);
          const nudge = 3 * K * ease(ms, 0, 32) * (1 - climb);
          rail = mix(H - nudge, -154 * K, climb);
        } else {
          climb = ease(ms, 6, OPEN_MS);
          rail = mix(state.from * (H + 154 * K) - 154 * K, -154 * K, climb);
        }
      } else {
        rail = ms <= CLOSE_MS ? mechanical(ms, K, H) : H;
      }
      state.ride = (rail + 154 * K) / (H + 154 * K);

      const opacity = opening ? 0 : ease(ms, 0, 195);
      bay.hidden = opening && done;
      back.style.opacity = String(opacity);
      shade.style.opacity = String(opening ? 1 - climb : opacity);
      door.style.transform = `translate3d(0,${rail - H}px,0)`;

      // On narrow single-column screens, the arriving list pushes the card
      // column down by `mobileShift` immediately; start shifted up by
      // `-mobileShift` to cancel the jump and ease back to 0 as the door opens.
      if (opening && state.mobileShift > 0.5 && !done) {
        const offset = state.mobileShift * (1 - ease(ms, 0, OPEN_MS));
        bay.style.transform = `translate3d(0,${-offset}px,0)`;
      } else {
        bay.style.transform = "";
      }

      const kit = kitRef.current;
      if (!bay.hidden && kit !== null) {
        drawCanvasFrame(kit, state, ms, rail, climb, done, dt);
      }
    };
    drawRef.current = draw;

    const flushPendingPointer = () => {
      if (!state.pendingPointer.dirty) {
        return;
      }
      state.pendingPointer.dirty = false;
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) {
        return;
      }
      const scaleX = rect.width / state.W;
      const scaleY = rect.height / state.H;
      const orbScreenX =
        rect.left + (state.W / 2 + state.targetX * state.K) * scaleX;
      const orbScreenY = rect.top + (state.H - 51 * state.K) * scaleY;
      noteOrbPointer(
        state.life,
        pointerToOrbGaze(
          state.pendingPointer.clientX,
          state.pendingPointer.clientY,
          orbScreenX,
          orbScreenY,
          state.K * Math.min(scaleX, scaleY)
        )
      );
    };

    const startIdle = () => {
      if (
        state.rafId !== 0 ||
        state.still ||
        document.hidden ||
        state.mode === "opening"
      ) {
        return;
      }
      state.idleLastNow = null;
      const stepIdle = (now: number) => {
        if (state.still || document.hidden || state.mode === "opening") {
          state.rafId = 0;
          state.idleLastNow = null;
          return;
        }
        const prevNow = state.idleLastNow;
        state.idleLastNow = now;
        const dt =
          prevNow === null
            ? 0
            : Math.max(0, Math.min(0.045, (now - prevNow) / 1000));
        flushPendingPointer();
        state.lifeFrame = stepOrbLife(
          state.life,
          dt,
          false,
          state.orb.time + dt
        );
        if (state.reaction !== null) {
          state.reaction.elapsed += dt * 1000;
          if (state.reaction.elapsed >= state.reaction.duration) {
            state.reaction = null;
          }
        }
        draw(WALK_END_MS, dt);
        state.rafId = requestAnimationFrame(stepIdle);
      };
      state.rafId = requestAnimationFrame(stepIdle);
    };
    startIdleRef.current = startIdle;

    const triggerReaction = (kind: ReactionKind, dir: 1 | -1) => {
      const duration = kind === "tickle" ? TICKLE_ANIM_MS : POKE_MS;
      const carry = effectiveReactionDelta(state.reaction);
      const carryMix = effectiveReactionMix(state.reaction);
      state.reaction = { kind, dir, elapsed: 0, duration, carry, carryMix };
      draw(WALK_END_MS, 0);
      if (state.rafId === 0) {
        startIdle();
      }
    };
    triggerReactionRef.current = triggerReaction;

    const onPointerMove = (event: PointerEvent) => {
      if (
        event.pointerType === "touch" ||
        state.still ||
        document.hidden ||
        state.mode === "opening" ||
        state.time < WALK_END_MS
      ) {
        return;
      }
      state.pendingPointer.clientX = event.clientX;
      state.pendingPointer.clientY = event.clientY;
      state.pendingPointer.dirty = true;
    };
    const onPointerAway = () => {
      state.pendingPointer.dirty = false;
      clearOrbPointer(state.life);
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerAway);
    window.addEventListener("blur", onPointerAway);

    const repaint = () => {
      measure();
      draw(state.time, 0);
    };
    const onHandReady = () => {
      draw(state.time, 0);
    };
    left.addEventListener("load", onHandReady);
    right.addEventListener("load", onHandReady);

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(repaint);
    resizeObserver?.observe(stage);
    window.addEventListener("resize", repaint);

    const themeObserver = new MutationObserver(() => {
      const next = isDarkDocument();
      if (next !== state.dark) {
        state.dark = next;
        draw(state.time, 0);
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-mode", "data-theme"],
    });

    const onVisibility = () => {
      if (document.hidden) {
        if (state.rafId !== 0) {
          cancelAnimationFrame(state.rafId);
          state.rafId = 0;
        }
        state.idleLastNow = null;
        state.reaction = null;
        state.pendingPointer.dirty = false;
        if (state.mode === "opening") {
          draw(OPEN_MS, 0);
          onOpenedRef.current?.();
        } else if (state.time < WALK_END_MS) {
          draw(WALK_END_MS, 0);
          setSettled(true);
        }
        return;
      }
      if (
        !state.still &&
        state.mode !== "opening" &&
        state.time >= WALK_END_MS
      ) {
        startIdle();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    measure();

    return () => {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
      state.idleLastNow = null;
      state.reaction = null;
      clearTimeout(cooldownTimerRef.current);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerAway);
      window.removeEventListener("blur", onPointerAway);
      left.removeEventListener("load", onHandReady);
      right.removeEventListener("load", onHandReady);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", repaint);
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      stamp?.dispose();
      kitRef.current = null;
      drawRef.current = null;
      startIdleRef.current = null;
      triggerReactionRef.current = null;
      engineRef.current = null;
    };
  }, []);

  // Drive mode transitions (`closed`, `closing`, `opening`) and reduced motion.
  useEffect(() => {
    const state = engineRef.current;
    const draw = drawRef.current;
    const startIdle = startIdleRef.current;
    if (state === null || draw === null || startIdle === null) {
      return nothing;
    }
    const stopFrame = () => {
      cancelEngineFrame(state);
    };
    stopFrame();
    state.reaction = null;
    state.still = still;

    const prevMode = state.mode;
    const prevTime = state.time;
    if (prevMode !== mode || mode === "opening") {
      clearTimeout(cooldownTimerRef.current);
      pressTimesRef.current = [];
    }

    // Already settled in this mode (e.g. reduced-motion toggled after landing):
    // stay settled, and run or stop the idle eye loop according to `still`.
    if (prevMode === mode && mode !== "opening" && prevTime >= WALK_END_MS) {
      if (still || document.hidden) {
        state.life = createOrbLife();
        state.lifeFrame = REST_LIFE_FRAME;
        state.pendingPointer.dirty = false;
        draw(WALK_END_MS, 0);
        return nothing;
      }
      draw(WALK_END_MS, 0);
      startIdle();
      return stopFrame;
    }

    prepareEngineForMode(state, mode, mobileShift);

    if (still || document.hidden) {
      if (mode === "opening") {
        draw(OPEN_MS, 0);
        onOpenedRef.current?.();
      } else {
        draw(WALK_END_MS, 0);
      }
      return nothing;
    }

    if (mode === "closed") {
      draw(WALK_END_MS, 0);
      startIdle();
      return stopFrame;
    }

    const end = mode === "opening" ? OPEN_MS : WALK_END_MS;
    draw(0);
    const step = (now: number) => {
      const start = state.origin ?? now;
      state.origin = start;
      const elapsed = Math.max(0, Math.min(end, now - start));
      draw(elapsed);
      if (elapsed < end) {
        state.rafId = requestAnimationFrame(step);
        return;
      }
      state.rafId = 0;
      if (mode === "opening") {
        onOpenedRef.current?.();
      } else {
        setSettled(true);
        startIdle();
      }
    };
    state.rafId = requestAnimationFrame(step);
    return stopFrame;
  }, [mode, still, mobileShift]);

  const handleOrbPress = () => {
    if (!settled || mode === "opening") {
      return;
    }
    const now = Date.now();
    const recent = pressTimesRef.current.filter(
      (ts) => now - ts <= TICKLE_WINDOW_MS
    );
    recent.push(now);
    const nextDir: 1 | -1 = pokeDirRef.current === 1 ? -1 : 1;
    pokeDirRef.current = nextDir;

    const isTickle = tickled || recent.length >= TICKLE_THRESHOLD;
    if (isTickle) {
      pressTimesRef.current = [];
      setTickled(true);
      clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = setTimeout(() => {
        setTickled(false);
        pressTimesRef.current = [];
      }, TICKLE_COOLDOWN_MS);
    } else {
      pressTimesRef.current = recent;
    }

    if (!still && !document.hidden) {
      triggerReactionRef.current?.(isTickle ? "tickle" : "poke", nextDir);
    }
  };

  const handleOrbHover = (hovered: boolean) => {
    const state = engineRef.current;
    if (state !== null) {
      setOrbButtonHover(state.life, hovered);
    }
  };

  const shutterState = shutterStateOf(mode, settled);

  return (
    <div
      data-shutter-state={shutterState}
      data-slot="home-done-shutter"
      ref={stageRef}
      {...stylex.props(shutterStyles.stage, overlay && shutterStyles.overlay)}
    >
      <div ref={bayRef} {...stylex.props(shutterStyles.bay)}>
        <div
          aria-hidden="true"
          ref={backRef}
          {...stylex.props(shutterStyles.back)}
        />
        <div
          aria-hidden="true"
          ref={doorRef}
          {...stylex.props(shutterStyles.door)}
        >
          <div {...stylex.props(shutterStyles.slats)} />
          <div {...stylex.props(shutterStyles.rail)} />
        </div>
        <div
          aria-hidden="true"
          ref={shadeRef}
          {...stylex.props(shutterStyles.shade)}
        />
        <canvas
          aria-hidden="true"
          ref={canvasRef}
          {...stylex.props(shutterStyles.canvas)}
        />
        <button
          aria-describedby={tipOpen ? tipId : undefined}
          aria-label="Grasp"
          hidden={mode === "opening" || !settled}
          onBlur={() => {
            handleOrbHover(false);
          }}
          onClick={handleOrbPress}
          onFocus={() => {
            handleOrbHover(true);
          }}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") {
              handleOrbHover(true);
            }
          }}
          onPointerLeave={() => {
            handleOrbHover(false);
          }}
          ref={orbHitRef}
          type="button"
          {...stylex.props(shutterStyles.orbHit)}
        />
        <output
          aria-hidden={!tipOpen || undefined}
          data-open={tipOpen ? "true" : "false"}
          data-slot="shutter-bubble"
          id={tipId}
          ref={tipRef}
          {...stylex.props(shutterStyles.tip, tipOpen && shutterStyles.tipOpen)}
        >
          <span {...stylex.props(shutterStyles.tipWords)}>
            {tickled
              ? t`Stop tickling me!`
              : t`I'll wait here for the next task.`}
          </span>
          <span
            aria-hidden="true"
            ref={tipArrowRef}
            {...stylex.props(shutterStyles.tipArrow)}
          />
        </output>
      </div>
    </div>
  );
};

import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { clamp, ease, mix, pose as orbPose } from "../agents/orb/engine.ts";
import type { Frame, OrbState, Rig } from "../agents/orb/engine.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import { hisLevelNow } from "./stephen-voice.ts";

// Stephen himself, the interview's main character: the one Orb on its
// stage (stephen-stage.tsx), mounted once for the whole visit. The steps
// never draw him. Each marks a place for him (stephen-spot.tsx), the stage
// measures the one that counts now, and he is told here where that is and
// what he does there. Everything about how he looks and gets about is this
// file's alone: the stage only ever hands him the props below.

/** Which step of the interview he is on. */
export type StephenStep =
  /** The interview is being opened. */
  | "opening"
  /** The language cards: he stands on one of them, or beside them. */
  | "language"
  /** What the interview is, and their yes. */
  | "welcome"
  /** Any screen of a title and a button or two: the sign-in, a reminder, a pause, a goodbye. */
  | "words"
  /** The quick look round before the first question. */
  | "guide"
  /** The conversation, also while it is paused. */
  | "talk"
  /** His thanks, and their rating. */
  | "thanks"
  /** A screen with no place of its own for him: he waits beside Grasp's mark in the header. */
  | "aside";

/** What he does now. */
export type StephenState =
  | "listening"
  | "speaking"
  | "thinking"
  | "paused"
  | "idle";

/** A box on the stage, in CSS pixels from the stage's top left corner. */
export interface StageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The place he is to be. */
export interface StephenTarget {
  /**
   * Which place it is ("card:nl", "welcome"). A new id is another place, to
   * go to; the same id with another rect is the same place, moved under him
   * by a scroll, a resize or a swell of what he is on, to stay on at once.
   */
  id: string;
  /** Where that place is now, followed frame by frame while it is the one he is at. */
  rect: StageRect;
  /**
   * How large he is there: the side of the Orb's own square box. He stands
   * in the middle of the rect, on its bottom edge. The Orb fills 69% of its
   * box, and its ground is `stephenGround` down from the box's top.
   */
  size: number;
}

export interface StephenActorProps {
  step: StephenStep;
  state: StephenState;
  /** Null only before the first place is measured; after that always the last one. */
  target: StephenTarget | null;
}

/** Where the ground is in the Orb's box, from its top (0) to its bottom (1): the underside of the sphere. */
export const stephenGround = 0.855;

const orbStates: Record<StephenState, OrbState> = {
  listening: "listen",
  speaking: "speak",
  thinking: "think",
  paused: "sleep",
  idle: "idle",
};

/**
 * His shadow where he touches a surface: on the one he leaves or the one he lands on, never on the
 * way between them, where there is nothing under him to fall on.
 */
interface Contact {
  x: number;
  ground: number;
  size: number;
  /** None in the air (0), all of it as he stands (1). */
  strength: number;
}

/** The point under his feet, even in flight. All distances in stage pixels. */
interface Pose {
  x: number;
  ground: number;
  vx: number;
  vy: number;
  size: number;
  lift: number;
  stretch: number;
  lean: number;
  excitement: number;
  smile: number;
  contact: Contact;
}

const standing = ({ rect, size }: StephenTarget): Pose => {
  const x = rect.x + rect.width / 2;
  const ground = rect.y + rect.height - size * (1 - stephenGround);
  return {
    x,
    ground,
    vx: 0,
    vy: 0,
    size,
    lift: 0,
    stretch: 1,
    lean: 0,
    excitement: 0,
    smile: 0,
    contact: { x, ground, size, strength: 1 },
  };
};

interface Jump {
  from: Pose;
  start: number;
  span: number;
}

/** Smooth, responsive flight time (~380-460ms): fluid without feeling sluggish or twitchy. */
const jumpSpan = (from: Pose, to: Pose): number => {
  const distance = Math.hypot(to.x - from.x, to.ground - from.ground);
  return clamp(370 + distance * 0.14, 380, 460);
};

// A gentle crouch, then buoyant flight and soft settle. Redirecting mid-air skips the crouch.
const takeoff = 0.08;
const touchdown = 0.74;

/** The shadow through the flight (0 to 1): gone as he leaves, back under him on the last of the way down. */
const contactAt = (from: Contact, to: Contact, t: number): Contact =>
  t < 0.5
    ? { ...from, strength: from.strength * (1 - ease(0, 0.14, t)) }
    : { ...to, strength: ease(0.72, 1, t) };

/** Cubic Hermite position & derivative with arrival velocity 0 so mid-air redirects curve smoothly. */
const hermite = (
  p0: number,
  p1: number,
  m0: number,
  t: number
): { value: number; rate: number } => {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    value:
      (2 * t3 - 3 * t2 + 1) * p0 +
      (t3 - 2 * t2 + t) * m0 +
      (-2 * t3 + 3 * t2) * p1,
    rate:
      (6 * t2 - 6 * t) * p0 +
      (3 * t2 - 4 * t + 1) * m0 +
      (-6 * t2 + 6 * t) * p1,
  };
};

const jumping = (
  from: Pose,
  to: Pose,
  progress: number,
  span: number
): Pose => {
  const wait =
    from.lift > 0 || Math.hypot(from.vx, from.vy) > 0.02 ? 0 : takeoff;
  if (progress < wait) {
    return {
      ...from,
      stretch: mix(from.stretch, 0.88, ease(0, wait, progress)),
    };
  }
  if (progress >= touchdown) {
    const land = (progress - touchdown) / (1 - touchdown);
    const settle = (1 - land) * (1 - land);
    const bounce = Math.sin(2 * Math.PI * land) * settle;
    return {
      ...to,
      stretch: 1 - (bounce > 0 ? 0.13 : 0.045) * bounce,
      lift: Math.max(0, -bounce) * to.size * 0.02,
      smile: 1 - ease(0.55, 1, land),
    };
  }
  const flightMs = Math.max(1, (touchdown - wait) * span);
  const t = (progress - wait) / (touchdown - wait);
  const glide = ease(0, 1, t);
  const arc = Math.sin(Math.PI * t) ** 0.85;
  const dx = to.x - from.x;
  const dy = to.ground - from.ground;
  const distance = Math.hypot(dx, dy);
  // Carry momentum smoothly across rapid redirects; damp slightly if reversing direction so he turns cleanly.
  const sameX = from.vx * dx >= 0 ? 0.65 : 0.25;
  const sameY = from.vy * dy >= 0 ? 0.65 : 0.25;
  const mx = clamp(from.vx * flightMs * sameX, -180, 180);
  const my = clamp(from.vy * flightMs * sameY, -140, 140);
  const hx = hermite(from.x, to.x, mx, t);
  const hy = hermite(from.ground, to.ground, my, t);
  // Limit the whole parabola, not individual frames (which would flatten the top).
  // For available headroom a and b at the ends, (1-t)a + tb >= 4t(1-t)h
  // throughout the flight when h <= (sqrt(a) + sqrt(b))² / 4.
  // Reserve the stretched canvas and the upper corner that swings up as he leans.
  const room = (p: Pose) =>
    Math.sqrt(
      Math.max(0, p.ground - p.lift - p.size * (stephenGround * 1.14 + 0.09))
    );
  const height = Math.min(
    clamp(distance * 0.16, 26, 46),
    (room(from) + room(to)) ** 2 / 4
  );
  // Never stack fresh arc height on top of mid-air lift when redirecting rapidly across cards.
  const extra = Math.max(0, height - from.lift * 0.8);
  return {
    x: hx.value,
    ground: hy.value,
    vx: hx.rate / flightMs,
    vy: hy.rate / flightMs,
    size: mix(from.size, to.size, glide),
    lift: from.lift * (1 - glide) + extra * arc,
    stretch:
      mix(wait === 0 ? from.stretch : 0.9, 1, ease(0, 0.3, t)) +
      0.11 * arc * ease(0, 0.3, t),
    lean:
      mix(from.lean, 8.5 * clamp(dx / 120, -1, 1), ease(0, 0.42, t)) *
      (1 - ease(0.55, 1, t)),
    excitement:
      mix(from.excitement, 1, ease(0, 0.38, t)) * (1 - ease(0.62, 0.93, t)),
    smile: from.smile * (1 - ease(0, 0.35, t)) + ease(0.76, 1, t),
    contact: contactAt(from.contact, to.contact, t),
  };
};

const contactShade =
  "radial-gradient(ellipse 15% 2.2% at center, light-dark(rgb(22 30 25 / 0.34), rgb(0 0 0 / 0.6)), light-dark(rgb(22 30 25 / 0.15), rgb(0 0 0 / 0.28)) 45%, transparent)";
const groundShade =
  "radial-gradient(ellipse 33% 5% at center, light-dark(rgb(22 30 25 / 0.2), rgb(0 0 0 / 0.5)), light-dark(rgb(22 30 25 / 0.11), rgb(0 0 0 / 0.28)) 35%, light-dark(rgb(22 30 25 / 0.03), rgb(0 0 0 / 0.08)) 70%, transparent)";

const styles = stylex.create({
  part: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    transformOrigin: "0 0",
  },
  shadow: {
    width: "100px",
    height: "100px",
    // Dark only where he touches, and the light he keeps off the ground round it, each thinning
    // out to nothing with no edge to see.
    backgroundImage: `${contactShade}, ${groundShade}`,
  },
  orb: { width: "100%", height: "100%" },
  unplaced: { visibility: "hidden" },
  box: (drawn: number) => ({ width: drawn, height: drawn }),
});

/** Only the body leaves the ground. Rotate and stretch it about the point of contact. */
const place = (
  body: HTMLElement,
  shadow: HTMLElement,
  drawn: number,
  pose: Pose
) => {
  const { x, ground, lift, size, stretch, lean, contact } = pose;
  const feet = size * stephenGround;
  const scale = size / drawn;
  const pivot = stephenGround * 100;
  body.style.transform = `translate(${x - size / 2}px, ${ground - lift - feet}px) scale(${scale}) translate(50%, ${pivot}%) rotate(${lean}deg) scale(${1 / Math.sqrt(stretch)}, ${stretch}) translate(-50%, -${pivot}%)`;
  // Wide and faint from above, it draws in as he comes down on it.
  const spread = (contact.size / 100) * (1.3 - 0.3 * contact.strength);
  shadow.style.transform = `translate(${contact.x}px, ${contact.ground}px) scale(${spread}) translate(-50%, -50%)`;
  shadow.style.opacity = String(contact.strength);
};

interface Journey {
  id: string;
  pose: Pose;
  jump: Jump | null;
  step: StephenStep;
}

// Unevenly spaced blinks, the second sometimes followed by a much quicker one.
const blink = (time: number) => {
  const cycle = time % 13.7;
  const close = (at: number) =>
    Math.sin(Math.PI * clamp((cycle - at) / 0.17)) ** 2;
  return close(2.6) + close(6.9) + close(7.16) + close(11.45);
};

/** Turn the actual sphere and shape its eyes, in the same frame the renderer paints them. */
const perform = (time: number, frame: Frame, journey: Journey | null): Rig => {
  if (frame.reduced || journey === null) {
    return orbPose(time, frame);
  }
  const { step, id, pose } = journey;
  const { excitement, smile, lean } = pose;
  const { lookX, lookY, sleep, speak, beat, think, listen } = frame;
  const awake = 1 - sleep;
  const waiting = step !== "talk" && step !== "thanks";
  const curious = waiting ? awake * (1 - excitement) : 0;
  // When the pointer is quiet, glance from the sixth spot toward the cards.
  const scan = time % 5.7;
  const glance =
    id === "home"
      ? ease(1.3, 1.55, scan) *
        (1 - ease(2.25, 2.52, scan)) *
        (1 - Math.abs(lookX))
      : 0;
  // Across the room from the words, he turns to whoever reads them; the pointer draws him off it.
  const toWords = id === "welcome:room" ? awake * (1 - Math.abs(lookX)) : 0;
  const tilt = curious * (0.12 * Math.sin(time * 1.65) - 0.13 * lookX);
  const speaking = speak * beat;
  const onCard = id.startsWith("card:");
  const towardCard = onCard ? 1 - Math.abs(lookY) : 0;
  const rig = orbPose(time, {
    ...frame,
    roll: tilt - lean * 0.006,
    yaw:
      frame.yaw +
      awake *
        (0.15 +
          0.12 * lookX -
          0.39 * glance -
          0.4 * toWords +
          lean * 0.018 -
          0.13 * towardCard) -
      0.16 * listen,
    pitch:
      frame.pitch +
      awake *
        (0.17 -
          0.18 * lookY -
          0.22 * glance -
          0.25 * think +
          0.22 * towardCard) +
      0.15 * smile,
  });
  // Keep the underside on the surface as the shell changes shape, including asleep.
  const lift = 1 - 1 / rig.stretch[1];
  const joy = step === "thanks" ? awake * (1 - excitement) : 0;
  const happy = Math.max(smile, joy);
  const lids = blink(time) * (1 - excitement) * (1 - happy) * awake;
  return {
    ...rig,
    lift:
      lift + 0.095 * speaking + 0.024 * curious * (1 + Math.sin(2.15 * time)),
    gesture: {
      ...rig.gesture,
      eye:
        (rig.gesture.eye +
          0.32 * excitement +
          0.08 * listen +
          (step === "welcome" ? 0.1 : 0)) *
        (1 - 0.89 * lids),
      smile: happy,
    },
  };
};

// Keep the canvas backing crisp at >=184px and scale via GPU transform so hops never resize WebGL mid-flight.
export const StephenActor = ({ step, state, target }: StephenActorProps) => {
  const body = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const journey = useRef<Journey | null>(null);
  const reduced = useReducedMotion();
  const [drawn, setDrawn] = useState(184);
  if (target !== null && target.size > drawn) {
    // Up, never to nearest: a place 662.4px large would stay larger than what is drawn for it.
    setDrawn(Math.ceil(target.size));
  }
  useLayoutEffect(() => {
    const actor = body.current;
    const shade = shadow.current;
    if (target === null || actor === null || shade === null) {
      return nothing;
    }
    const to = standing(target);
    const before = journey.current;
    // Keep the frame actually shown, including height, lean and squash. A moving
    // destination changes only the endpoint, never the jump's clock.
    const start = performance.now();
    let jump: Jump | null = null;
    if (before !== null && !reduced) {
      jump =
        before.id === target.id
          ? before.jump
          : {
              from: before.pose,
              start,
              span: jumpSpan(before.pose, to),
            };
    }
    let frame = 0;
    const draw = (now: number) => {
      const progress =
        jump === null ? 1 : clamp((now - jump.start) / jump.span);
      const flight = progress < 1 ? jump : null;
      const pose =
        flight === null ? to : jumping(flight.from, to, progress, flight.span);
      place(actor, shade, drawn, pose);
      journey.current = { id: target.id, pose, jump: flight, step };
      if (flight !== null) {
        frame = requestAnimationFrame(draw);
      }
    };
    draw(start);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [target, drawn, reduced, step]);
  return (
    <>
      <div
        ref={shadow}
        {...stylex.props(
          styles.part,
          styles.shadow,
          target === null && styles.unplaced
        )}
      />
      <div
        ref={body}
        {...stylex.props(
          styles.part,
          styles.box(drawn),
          target === null && styles.unplaced
        )}
      >
        <AgentOrb
          follow
          levelOf={state === "speaking" ? hisLevelNow : undefined}
          live
          palette={stephensPalette}
          perform={(time, frame) => perform(time, frame, journey.current)}
          shadow={false}
          size="hero"
          state={orbStates[state]}
          style={styles.orb}
        />
      </div>
    </>
  );
};

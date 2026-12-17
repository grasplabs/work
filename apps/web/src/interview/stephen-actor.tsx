import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { clamp, ease, mix, pose as orbPose } from "../agents/orb/engine.ts";
import type { Frame, OrbState, Rig } from "../agents/orb/engine.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import { moveFor, standing, stephenGround } from "./stephen-moves.ts";
import type { Move, Pose } from "./stephen-moves.ts";
import { hisLevelNow } from "./stephen-voice.ts";

// Stephen himself, the interview's main character: the one Orb on its
// stage (stephen-stage.tsx), mounted once for the whole visit. The steps
// never draw him. Each marks a place for him (stephen-spot.tsx), the stage
// measures the one that counts now, and he is told here where that is and
// what he does there. How he gets about is in stephen-moves.ts, how he looks
// is this file's: the stage only ever hands him the props below.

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
   * box, and its ground is `stephenGround` down from the box's top (stephen-moves.ts).
   */
  size: number;
}

export interface StephenActorProps {
  step: StephenStep;
  state: StephenState;
  /** Null only before the first place is measured; after that always the last one. */
  target: StephenTarget | null;
}

const orbStates: Record<StephenState, OrbState> = {
  listening: "listen",
  speaking: "speak",
  thinking: "think",
  paused: "sleep",
  idle: "idle",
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

/** A way he is on: how he goes, from which pose, since when. */
interface Jump {
  from: Pose;
  start: number;
  move: Move;
}

/** Where he is, as last drawn: one source for his place on the stage and for the sphere in it. */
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
  if (journey === null) {
    return orbPose(time, frame);
  }
  const { step, id, pose } = journey;
  const { excitement, lean } = pose;
  const { sleep, speak, beat, think, listen } = frame;
  const awake = 1 - sleep;
  const happy = pose.smile * awake;
  if (frame.reduced) {
    // Nothing moves, and the look on his face still stands.
    const rig = orbPose(time, frame);
    return { ...rig, gesture: { ...rig.gesture, smile: happy } };
  }
  // On his way he looks where the journey has him look, not at the pointer.
  const lookX = mix(frame.lookX, pose.gazeX, pose.gaze);
  const lookY = mix(frame.lookY, pose.gazeY, pose.gaze);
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
    lookX,
    lookY,
    roll: tilt - lean * 0.006 + pose.roll,
    yaw:
      frame.yaw +
      pose.yaw +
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
      0.15 * happy,
  });
  // Keep the underside on the surface as the shell changes shape, including asleep.
  const lift = 1 - 1 / rig.stretch[1];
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
      if (before.id === target.id) {
        ({ jump } = before);
      } else {
        const moving = before.jump !== null;
        const move = moveFor({ ...before, moving }, target.id, to);
        jump = move === null ? null : { from: before.pose, start, move };
      }
    }
    let frame = 0;
    const draw = (now: number) => {
      const ms = jump === null ? 0 : Math.max(0, now - jump.start);
      const flight = jump !== null && ms < jump.move.span ? jump : null;
      const pose = flight === null ? to : flight.move.at(flight.from, to, ms);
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

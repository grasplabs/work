import {
  colors,
  duration,
  font,
  media,
  radius,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { clamp, ease, mix, pose as orbPose } from "../agents/orb/engine.ts";
import type { Frame, OrbState, Rig } from "../agents/orb/engine.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import { playLetter, pocketAt, prepareLetter } from "./letter.ts";
import {
  entersRoom,
  moveFor,
  standing,
  stephenGround,
  welcomeMove,
} from "./stephen-moves.ts";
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
  /** He stands above the language heading. */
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
  element: HTMLElement;
  /**
   * Which place it is ("home", "welcome"). A new id is another place, to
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
  rating: number | undefined;
  label?: string | undefined;
  onOpening: (active: boolean) => void;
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
  body: {
    transitionProperty: { default: "filter", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
  },
  blue: {
    filter: { default: "hue-rotate(52deg)", [media.forcedColors]: "none" },
  },
  teal: {
    filter: { default: "hue-rotate(27deg)", [media.forcedColors]: "none" },
  },
  // The actor is painted above the button. Keep its visible label in the
  // same coordinate system as the sphere, including during hover and resize.
  label: {
    position: "absolute",
    insetBlockStart: { default: "58%", [media.forcedColors]: "50%" },
    insetInlineStart: "50%",
    transform: "translate(-50%, -50%)",
    boxSizing: "border-box",
    width: "max-content",
    maxWidth: { default: "57%", [media.forcedColors]: "44%" },
    borderRadius: radius.full,
    paddingInline: { default: "1em", [media.forcedColors]: 0 },
    paddingBlock: "0.5em",
    textAlign: "center",
    textWrap: "balance",
    fontFamily: font.sans,
    fontWeight: font.weightMedium,
    lineHeight: 1.2,
    color: {
      default: colors.primaryForegroundOnColor,
      [media.forcedColors]: "ButtonText",
    },
    backgroundColor: {
      default: colors.brandInk,
      [media.forcedColors]: "transparent",
    },
  },
  lettering: (size: number) => ({ fontSize: size * 0.068 }),

  film: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    width: "480px",
    height: "240px",
    visibility: "hidden",
  },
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
  arriving?: boolean;
}

/** Where he is, as last drawn: one source for his place on the stage and for the sphere in it. */
interface Journey {
  id: string;
  pose: Pose;
  jump: Jump | null;
  labelled: boolean;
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
  // Look over the pill, keeping both eyes clear of even a two-line label.
  if (journey.labelled) {
    const rig = orbPose(time, {
      ...frame,
      lookX: 0,
      lookY: 0,
      yaw: 0.19,
      pitch: -0.3,
    });
    return { ...rig, gesture: { ...rig.gesture, eye: 0.65 } };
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
  const sadness = Math.max(0, -happy);
  const lookX = mix(frame.lookX, pose.gazeX, pose.gaze) * (1 - sadness);
  const lookY = mix(frame.lookY, pose.gazeY, pose.gaze) * (1 - sadness);
  const waiting = step !== "talk" && step !== "thanks";
  const curious = waiting ? awake * (1 - excitement) : 0;
  // When the pointer is quiet, glance toward the language cards.
  const scan = time % 5.7;
  const glance =
    id === "home"
      ? ease(1.3, 1.55, scan) *
        (1 - ease(2.25, 2.52, scan)) *
        (1 - Math.abs(lookX))
      : 0;
  const tilt = curious * (0.12 * Math.sin(time * 1.65) - 0.13 * lookX);
  const speaking = speak * beat;
  const rig = orbPose(time, {
    ...frame,
    lookX,
    lookY,
    roll: tilt - lean * 0.006 + pose.roll,
    yaw:
      frame.yaw +
      pose.yaw +
      awake * (0.15 + 0.12 * lookX - 0.39 * glance + lean * 0.018) -
      0.16 * listen,
    pitch:
      frame.pitch +
      awake * (0.17 - 0.18 * lookY - 0.22 * glance - 0.25 * think) +
      0.15 * happy,
  });
  // Keep the underside on the surface as the shell changes shape, including asleep.
  const lift = 1 - 1 / rig.stretch[1];
  const lids = blink(time) * (1 - excitement) * (1 - Math.abs(happy)) * awake;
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

const enterRoom = (
  target: StephenTarget,
  canvas: HTMLCanvasElement | null,
  sheets: ReturnType<typeof prepareLetter> | null
) => {
  const room = target.element.closest<HTMLElement>("[data-talk-room]");
  // Target the form itself. A room preview can render it without the guide wrapper.
  const box = room?.querySelector<HTMLElement>("[data-interview-composer]");
  const transcript = room?.querySelector<HTMLElement>(
    ':scope > [data-guide="transcript"]'
  );
  const opening: Animation[] = [];
  if (room && transcript && transcript.clientWidth > 0) {
    const timing = {
      delay: 328,
      duration: 420,
      fill: "backwards",
      easing: "cubic-bezier(.42,0,.58,1)",
    } as const;
    opening.push(
      room.animate(
        [
          {
            gridTemplateColumns: "minmax(0, 1fr) minmax(0, 0rem)",
            columnGap: "0px",
            marginBottom: "68px",
          },
          {
            gridTemplateColumns: `minmax(0, 1fr) minmax(0, ${transcript.offsetWidth}px)`,
            columnGap: "8px",
            marginBottom: "0px",
          },
        ],
        timing
      ),
      transcript.animate([{ opacity: 0 }, { opacity: 1 }], timing)
    );
  }
  return {
    letter:
      box && sheets && canvas ? playLetter(canvas, box, sheets, opening) : null,
    opening,
  };
};

interface Reaction {
  from: number;
  to: number;
  start: number;
}

const reactToRating = (
  pose: Pose,
  reaction: Reaction,
  now: number,
  reduced: boolean
) => {
  const progress = reduced ? 1 : ease(0, 220, now - reaction.start);
  pose.smile = mix(reaction.from, reaction.to, progress);
  return progress < 1;
};

const ratingSmile = (rating = 3) => (rating - 3) / 2;

// Keep the canvas backing crisp at >=184px and scale via GPU transform so hops never resize WebGL mid-flight.
export const StephenActor = ({
  step,
  state,
  target,
  rating,
  label,
  onOpening,
}: StephenActorProps) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const slit = useRef<{ x: number; y: number } | undefined>(undefined);
  const sheets = useRef<ReturnType<typeof prepareLetter> | null>(null);
  const opening = useRef<Animation[]>([]);
  const take = useRef<ReturnType<typeof playLetter>>(null);
  const body = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const expression = useRef({ from: 0, to: 0, start: 0 });
  const journey = useRef<Journey | null>(null);
  const reduced = useReducedMotion();
  const [drawn, setDrawn] = useState(184);
  if (target !== null && target.size > drawn) {
    // Up, never to nearest: a place 662.4px large would stay larger than what is drawn for it.
    setDrawn(Math.ceil(target.size));
  }
  const id = target?.id;
  const paused = state === "paused";
  useLayoutEffect(() => {
    if (
      id === "welcome" &&
      !reduced &&
      !matchMedia("(forced-colors: active)").matches
    ) {
      sheets.current = prepareLetter();
      onOpening(true);
    }
    const stop = () => {
      for (const animation of opening.current) {
        animation.cancel();
      }
      opening.current = [];
      onOpening(false);
      take.current?.finish();
      take.current = null;
      sheets.current = null;
    };
    if (
      paused ||
      reduced ||
      (id !== "welcome" && id !== "guide" && id !== "talk")
    ) {
      stop();
    }
    if (id !== "welcome") {
      window.addEventListener("resize", stop);
      return () => {
        window.removeEventListener("resize", stop);
        stop();
      };
    }
    return nothing;
  }, [id, reduced, paused, onOpening]);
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
    const smile = ratingSmile(rating);
    if (expression.current.to !== smile) {
      expression.current = { from: before?.pose.smile ?? 0, to: smile, start };
    }
    let jump: Jump | null = null;
    const phone = matchMedia("(width < 40rem)").matches;
    if (!reduced) {
      if (before?.id === target.id) {
        ({ jump } = before);
      } else if (target.id === "welcome" && step === "welcome") {
        if (!matchMedia("(max-height: 32rem)").matches) {
          jump = { from: to, start, move: welcomeMove(phone), arriving: true };
        }
      } else if (before !== null) {
        const entering = entersRoom(before.id, target.id);
        const moving = before.jump !== null;
        // End his hop with the card's entrance, including a mid-flight redirect.
        const span =
          target.id === "summary"
            ? Number(
                getComputedStyle(target.element).animationDuration.replace(
                  /s$/u,
                  ""
                )
              ) * 1000
            : 0;
        const move = moveFor(
          { ...before, moving },
          target.id,
          to,
          span || undefined
        );
        jump =
          move === null
            ? null
            : {
                from: entering
                  ? { ...before.pose, lift: 0, stretch: 1 }
                  : before.pose,
                start,
                move,
              };
        if (entering) {
          const room = enterRoom(target, canvas.current, sheets.current);
          opening.current = room.opening;
          take.current = room.letter;
          onOpening(room.letter !== null);
          sheets.current = null;
        }
      }
    }
    const showGuide = async () => {
      const animations = opening.current;
      await Promise.allSettled(
        animations.map(async (animation) => await animation.finished)
      );
      if (opening.current === animations) {
        onOpening(false);
      }
    };
    let frame = 0;
    const draw = (now: number) => {
      const ms = jump === null ? 0 : Math.max(0, now - jump.start);
      const flight =
        jump !== null && (ms < jump.move.span || take.current !== null)
          ? jump
          : null;
      const pose =
        flight === null || ms >= flight.move.span
          ? { ...to }
          : flight.move.at(flight.from, to, ms);
      const reacting =
        target.id === "thanks" &&
        reactToRating(pose, expression.current, now, reduced);
      const arriving = flight?.arriving === true;
      const behind = arriving && !phone && ms < 1370;
      actor.style.clipPath = behind
        ? `inset(0 0 ${100 * (1 - stephenGround - pose.lift / (pose.size * pose.stretch))}% 0)`
        : "";
      actor.style.opacity =
        arriving && phone ? String(clamp((ms - 320) / 110)) : "";
      const reach = ms - 980;
      if (
        take.current &&
        reach >= 0 &&
        !take.current.paint(reach, pose, slit.current)
      ) {
        take.current = null;
        void showGuide();
      }
      place(actor, shade, drawn, pose);
      journey.current = {
        id: target.id,
        pose,
        jump: flight,
        step,
        labelled: label !== undefined,
      };
      if (flight !== null || reacting) {
        frame = requestAnimationFrame(draw);
      }
    };
    draw(start);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [target, drawn, reduced, step, onOpening, rating, label]);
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
          styles.body,
          rating === 1 && styles.blue,
          rating === 2 && styles.teal,
          target === null && styles.unplaced
        )}
      >
        <AgentOrb
          follow
          levelOf={state === "speaking" ? hisLevelNow : undefined}
          live
          palette={stephensPalette}
          redrawOn={label === undefined ? (rating ?? 3) : 0}
          perform={(time, frame) => {
            const here = journey.current;
            const rig = perform(time, frame, here);
            if (take.current && here) {
              slit.current = pocketAt(here.pose, rig, frame, time);
            }
            return rig;
          }}
          shadow={false}
          size="hero"
          state={orbStates[state]}
          style={styles.orb}
        />
        {label === undefined ? null : (
          <span {...stylex.props(styles.label, styles.lettering(drawn))}>
            {label}
          </span>
        )}
      </div>
      <canvas
        ref={canvas}
        width={960}
        height={480}
        {...stylex.props(styles.film)}
      />
    </>
  );
};

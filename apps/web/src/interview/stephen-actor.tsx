import { durations } from "@grasp-os/ui/lib/tokens.values";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import type { OrbState } from "../agents/orb/engine.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import { hisLevelNow } from "./stephen-voice.ts";

// Stephen himself, the interview's main character: the one Orb on its
// stage (stephen-stage.tsx), mounted once for the whole visit. The steps
// never draw him. Each marks a place for him (stephen-spot.tsx), the stage
// measures the one that counts now, and he is told here where that is and
// what he does there. Everything about how he looks and gets about is this
// file's alone: the stage only ever hands him the props below.
//
// For now he glides from place to place in one answer (300 ms) and stands.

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

/** His box as it is drawn: its top left corner and its side. */
interface Stand {
  x: number;
  y: number;
  size: number;
}

const standOf = ({ rect, size }: StephenTarget): Stand => ({
  x: rect.x + (rect.width - size) / 2,
  y: rect.y + rect.height - size,
  size,
});

const transformOf = ({ x, y, size }: Stand, drawn: number): string =>
  `translate(${x}px, ${y}px) scale(${size / drawn})`;

const styles = stylex.create({
  body: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    transformOrigin: "0 0",
  },
  orb: { width: "100%", height: "100%" },
  unplaced: { visibility: "hidden" },
  stand: (drawn: number, transform: string) => ({
    width: drawn,
    height: drawn,
    transform,
  }),
});

/** A way he is on: where from, where to, and the animation that takes him. */
interface Way {
  from: Stand;
  going: Animation;
}

/** Where he is seen now, part way or there. */
const seenAt = (to: Stand, way: Way | null): Stand => {
  const done = way?.going.effect?.getComputedTiming().progress;
  if (way === null || done === null || done === undefined) {
    return to;
  }
  const between = (a: number, b: number) => a + (b - a) * done;
  return {
    x: between(way.from.x, to.x),
    y: between(way.from.y, to.y),
    size: between(way.from.size, to.size),
  };
};

/** How far off the size he is drawn at may be before he is drawn anew: a swell of his place only scales him. */
const sizeSlack = 0.15;

export const StephenActor = ({ state, target }: StephenActorProps) => {
  const body = useRef<HTMLDivElement>(null);
  const was = useRef<{ id: string; stand: Stand } | null>(null);
  const way = useRef<Way | null>(null);
  // The size his canvas has: sharp at every place, and never made anew while a place only breathes.
  const [drawn, setDrawn] = useState(1);
  if (
    target !== null &&
    target.size > 0 &&
    Math.abs(target.size / drawn - 1) > sizeSlack
  ) {
    setDrawn(Math.round(target.size));
  }
  useLayoutEffect(() => {
    if (target === null || body.current === null) {
      return;
    }
    const stand = standOf(target);
    const before = was.current;
    was.current = { id: target.id, stand };
    if (
      before === null ||
      before.id === target.id ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    // From where he is seen, so a change of mind part way turns him round there. With no end of
    // its own, the way ends wherever his place is by then.
    const from = seenAt(before.stand, way.current);
    way.current?.going.cancel();
    way.current = {
      from,
      going: body.current.animate([{ transform: transformOf(from, drawn) }], {
        duration: durations.open,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      }),
    };
  }, [target, drawn]);
  return (
    <div
      ref={body}
      {...stylex.props(
        styles.body,
        target === null
          ? styles.unplaced
          : styles.stand(drawn, transformOf(standOf(target), drawn))
      )}
    >
      <AgentOrb
        follow
        levelOf={state === "speaking" ? hisLevelNow : undefined}
        live
        palette={stephensPalette}
        size="hero"
        state={orbStates[state]}
        style={styles.orb}
      />
    </div>
  );
};

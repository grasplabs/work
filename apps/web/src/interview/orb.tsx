import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useLoop } from "./loop.ts";
import type { StephenState, StephenStep } from "./stephen-actor.tsx";
import { StephenSpot } from "./stephen-spot.tsx";

// Stephen's place while they talk: large, in the middle, where his question
// stood. He is the stage's one Orb (stephen-stage.tsx), alive to the
// conversation there: he breathes and blinks while nobody speaks, leans in
// as he listens, looks up and round while he thinks, talks with his voice
// while he speaks, and sleeps in grey while paused. The press on him is the
// step's own, over him.

const styles = stylex.create({
  // As large as the stage has room for, which it says itself (talk-room.tsx).
  hero: { width: "var(--him)", height: "var(--him)" },
  orb: { display: "grid", placeItems: "center" },
  // His orb as something to press: the whole of it, round as he is.
  press: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    borderRadius: "50%",
    transitionProperty: "transform",
    transitionDuration: duration.ui,
    transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  pressable: {
    transform: {
      default: null,
      [media.hover]: { default: null, ":hover": "scale(1.02)" },
      ":active": "scale(0.98)",
    },
  },
  // What pressing him does, at his feet, in the system's own button colours.
  words: {
    position: "absolute",
    insetBlockStart: "90%",
    paddingBlock: space["2"],
    paddingInline: space["5"],
    borderRadius: radius.full,
    backgroundColor: colors.primary,
    color: colors.primaryForeground,
    fontSize: font.textSm,
    fontWeight: 500,
    whiteSpace: "nowrap",
    pointerEvents: "none",
    transitionProperty: {
      default: "opacity, transform",
      [media.reducedMotion]: "opacity",
    },
    transitionDuration: duration.mark,
  },
  wordsGone: { opacity: 0, transform: "scale(0.7)" },
  // The press itself, over the whole orb: unseen but for the keyboard's ring.
  button: {
    position: "absolute",
    inset: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    backgroundColor: "transparent",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
    outlineOffset: "6px",
  },
});

/** The press on him in words, at his feet, where it is what to do next; `gone` once pressed. */
export const OrbWords = ({
  gone = false,
  children,
}: {
  gone?: boolean;
  children: ReactNode;
}) => (
  <span
    aria-hidden="true"
    {...stylex.props(styles.words, gone && styles.wordsGone)}
  >
    {children}
  </span>
);

/**
 * His orb, pressable when `onPress` is given (the owner's ask, 2026-11-28: press him to pause,
 * press him again to go on); the same box either way.
 */
export const OrbPress = ({
  label,
  onPress,
  children,
}: {
  /** What pressing him does, in words, for whoever can't see him. */
  label: string;
  onPress: (() => void) | undefined;
  children: ReactNode;
}) => {
  const reduced = useReducedMotion();
  return (
    <div
      {...stylex.props(
        styles.press,
        !reduced && onPress !== undefined && styles.pressable
      )}
    >
      {children}
      {onPress === undefined ? null : (
        <button
          aria-label={label}
          onClick={onPress}
          type="button"
          {...stylex.props(styles.button)}
        />
      )}
    </div>
  );
};

/**
 * His place in the middle of a step, alive to the conversation; `asleep`
 * while paused. `doing`, where it isn't the conversation's (the guide
 * before it), is what he does there.
 */
export const StephenOrb = ({
  step,
  asleep = false,
  doing: own,
}: {
  step: StephenStep;
  asleep?: boolean;
  doing?: StephenState;
}) => {
  const loop = useLoop();
  return (
    <div {...stylex.props(styles.orb)}>
      <StephenSpot
        id={step}
        state={asleep ? "paused" : (own ?? loop.doing)}
        step={step}
        style={styles.hero}
      />
    </div>
  );
};

import {
  colors,
  duration,
  media,
  radius,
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
// while he speaks, and sleeps in grey while paused. What lies on him here,
// a press or a word, is the step's own, over him.

const styles = stylex.create({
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
  // With words at his feet, the press takes them in.
  buttonWorded: { insetBlockEnd: "-2rem", borderRadius: radius["2xl"] },
});

/** A window this short has no room for him at his full size over what he says and the box. */
const short = "@media (max-height: 760px)";
const heroSide = "min(15rem, 56vw, 26vh)";

const sizes = stylex.create({
  hero: {
    width: heroSide,
    height: heroSide,
  },
  small: {
    width: { default: "10rem", [short]: "min(7.5rem, 24vh)" },
    height: { default: "10rem", [short]: "min(7.5rem, 24vh)" },
  },
});

/**
 * His orb, pressable when `onPress` is given (the owner's ask, 2026-11-28: press him to pause,
 * press him again to go on); the same box either way.
 */
export const OrbPress = ({
  label,
  onPress,
  children,
  guide,
  worded = false,
}: {
  /** What pressing him does, in words, for whoever can't see him. */
  label: string;
  onPress: (() => void) | undefined;
  children: ReactNode;
  /** Its name for the guide's light (`data-guide`), when the guide tells about it. */
  guide?: string;
  /** Words stand at his feet, part of the press. */
  worded?: boolean;
}) => {
  const reduced = useReducedMotion();
  return (
    <div
      data-guide={guide}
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
          {...stylex.props(styles.button, worded && styles.buttonWorded)}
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
  here = true,
  small = false,
}: {
  step: StephenStep;
  asleep?: boolean;
  doing?: StephenState;
  /** Not while something else stands in his place (his summary): he steps aside. */
  here?: boolean;
  /** Smaller, for a screen he isn't the whole of (the end, where he says thanks). */
  small?: boolean;
}) => {
  const loop = useLoop();
  return (
    <div {...stylex.props(styles.orb)}>
      <StephenSpot
        here={here}
        id={step}
        state={asleep ? "paused" : (own ?? loop.doing)}
        step={step}
        style={small ? sizes.small : sizes.hero}
      />
    </div>
  );
};

import {
  colors,
  duration,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import type { OrbState } from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import type { OrbScene } from "../agents/orb/stage.ts";
import { liveLevels, useLoop } from "./loop.ts";
import { micLevel } from "./mic.ts";
import { voiceLevel } from "./speech.ts";

// Stephen on the stage while they talk: his Orb, the one the agents' pages
// draw (agents/orb), in his jade, large, in the middle where his question
// stood, its eyes on the pointer. It breathes and blinks while nobody
// speaks; it leans in and looks at you as he listens; its eyes go up and
// round while he thinks; while he speaks it talks with his voice, louder
// as he is. Each state is eased into: paused, it falls asleep in grey and
// wakes the same way. With reduced motion, one
// still picture of the state.

export const orbStyles = stylex.create({
  pressable: {
    transform: {
      default: null,
      "@media (hover: hover) and (prefers-reduced-motion: no-preference)": {
        default: null,
        ":hover": "scale(1.02)",
      },
      "@media (prefers-reduced-motion: no-preference)": {
        default: null,
        ":active": "scale(0.98)",
      },
    },
  },

  pill: {
    position: "absolute",
    paddingBlock: space[2],
    paddingInline: space[5],
    borderRadius: radius.full,
    backgroundColor: colors.primary,
    color: colors.primaryForeground,
    fontSize: "1rem",
    fontWeight: 500,
    whiteSpace: "nowrap",
    boxShadow: shadow.md,
    pointerEvents: "none",
  },
});

const styles = stylex.create({
  orb: { display: "grid", placeItems: "center" },
  // His orb as something to press: the whole of it, round as he is.
  press: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    borderRadius: "50%",
    transitionProperty: { default: "transform", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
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
});

/**
 * His orb, pressable when `onPress` is given (the owner's ask, 2026-11-28: press him to pause,
 * press him again to go on); the same box either way, so the orb in it never starts over.
 */
export const OrbPress = ({
  label,
  onPress,
  children,
  guide,
}: {
  /** What pressing him does, in words, for whoever can't see him. */
  label: string;
  onPress: (() => void) | undefined;
  children: ReactNode;
  /** Its name for the guide's light (`data-guide`), when the guide tells about it. */
  guide?: string;
}) => (
  <div
    data-guide={guide}
    {...stylex.props(
      styles.press,
      onPress !== undefined && orbStyles.pressable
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

type Doing = ReturnType<typeof useLoop>["doing"];

/** The state his Orb takes while the conversation is doing `doing`; asleep while paused. */
const stateOf = (doing: Doing, asleep: boolean): OrbState => {
  if (asleep) {
    return "sleep";
  }
  if (doing === "listening") {
    return "listen";
  }
  if (doing === "thinking") {
    return "think";
  }
  if (doing === "speaking") {
    return "speak";
  }
  return "idle";
};

/** Both sources can go quiet between words. Silence is part of the phrase. */
const conversationLevel = (
  doing: Doing,
  simulated?: number | (() => number)
) => {
  if (doing !== "speaking" && doing !== "listening") {
    return 0;
  }
  if (simulated !== undefined) {
    return typeof simulated === "number" ? simulated : simulated();
  }
  if (doing === "listening") {
    return Math.max(0, (micLevel() - 0.08) * 1.65);
  }
  return Math.max(liveLevels().his, voiceLevel()) * 2.2;
};

/** His orb's size: smaller on the screen he isn't the whole of, and smallest on a short window. */
const orbSize = (small: boolean, short: boolean): "lg" | "xl" | "hero" => {
  if (short) {
    return "lg";
  }
  return small ? "xl" : "hero";
};

/** A window this short has no room for his orb at its full size over what he says and the box. */
const shortQuery = "(max-height: 760px)";
const onShortChange = (listener: () => void): (() => void) => {
  const query = window.matchMedia(shortQuery);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
};

const conversationScene: OrbScene = (
  parts,
  seconds,
  { think, reduced, focus, beat, speak }
) => {
  if (!reduced) {
    // Lean toward the speaker. His own voice lifts him on stressed syllables.
    const emphasis = beat * speak;
    parts.sx *= 1 + 0.064 * focus + 0.018 * emphasis;
    parts.sy *= 1 + 0.064 * focus + 0.052 * emphasis;
    const [head] = parts.parts;
    if (head) {
      head.y += 0.064 * emphasis;
      head.eh *= 1 + 0.13 * emphasis;
    }
  }
  if (think < 0.01) {
    return null;
  }
  return (ctx) => {
    ctx.fillStyle = orbColours[stephensPalette];
    for (let i = 0; i < 3; i += 1) {
      const rise = reduced
        ? 0
        : Math.max(0, Math.sin(seconds * 5 - i * 0.9)) ** 2;
      ctx.globalAlpha = think * (0.82 + rise * 0.18);
      ctx.beginPath();
      ctx.arc(
        0.66 + i * 0.25,
        -1.02 - rise * 0.13,
        0.076 + rise * 0.014,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  };
};

/**
 * His orb in the middle of the stage, alive to the conversation; `asleep`
 * while paused. `doing`, where it isn't the conversation's (the guide
 * before it), is what he does there.
 */
export const StephenOrb = ({
  asleep = false,
  doing: own,
  simulatedLevel,
  small = false,
}: {
  asleep?: boolean;
  doing?: Doing;
  /** Preview input from 0 to 1, fixed or sampled each frame, for either voice. */
  simulatedLevel?: number | (() => number);
  /** Smaller, for a screen he isn't the whole of (the welcome). */
  small?: boolean;
}) => {
  const loop = useLoop();
  const doing = own ?? loop.doing;
  // On a short window (a 1280x640 laptop) a size down, so his words and the box fit under him.
  const short = useSyncExternalStore(
    onShortChange,
    () => window.matchMedia(shortQuery).matches,
    () => false
  );
  return (
    <div {...stylex.props(styles.orb)}>
      <AgentOrb
        follow
        levelOf={() => (asleep ? 0 : conversationLevel(doing, simulatedLevel))}
        live
        palette={stephensPalette}
        scene={conversationScene}
        size={orbSize(small, short)}
        state={stateOf(doing, asleep)}
      />
    </div>
  );
};

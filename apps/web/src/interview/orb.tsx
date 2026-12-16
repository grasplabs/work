import {
  colors,
  duration,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import type { OrbState } from "../agents/orb/engine.ts";
import { orbColours, stephensPalette } from "../agents/orb/palette.ts";
import type { OrbScene } from "../agents/orb/stage.ts";
import { liveLevels, useLoop } from "./loop.ts";
import { voiceLevel } from "./speech.ts";

// Stephen on the stage while they talk: his Orb, the one the agents' pages
// draw (agents/orb), in his jade, large, in the middle where his question
// stood, its eyes on the pointer. It breathes and blinks while nobody
// speaks; it leans in and looks at you as he listens; its eyes go up and
// round while he thinks; while he speaks it talks with his voice, louder
// as he is. Each state is eased into: paused, it falls asleep in grey and
// wakes the same way. Its size never changes. With reduced motion, one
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

/**
 * How loud he is now, 0 to 1: as the session plays him, or, for a line
 * said outside one, a voice's rise and fall at the pace of speech.
 */
const hisLevel = (heard: number, at: number): number => {
  if (heard > 0.01) {
    return Math.min(1, heard * 2.2);
  }
  // Syllables, about five a second, in phrases that rise and fall, with a breath now and then.
  const syllable = Math.abs(Math.sin(at / 100)) ** 0.6;
  const phrase = 0.5 + 0.5 * Math.sin(at / 900);
  const breath = Math.sin(at / 2300) > 0.85 ? 0.3 : 1;
  return (0.25 + 0.75 * syllable * phrase) * breath;
};

/** What the Orb on the stage shows now: the one there is, read by it every frame. */
const shown: { doing: Doing; asleep: boolean } = {
  doing: "idle",
  asleep: false,
};

/** How loud he is now, 0 to 1, for his Orb's mouth while he speaks. */
const voiceNow = (): number => {
  if (shown.asleep || shown.doing !== "speaking") {
    return 0;
  }
  // In the session, or a line said outside one (the guide), as it is heard.
  const heard = Math.max(liveLevels().his, voiceLevel());
  return hisLevel(heard, performance.now());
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

const thinkingDots: OrbScene = (_, seconds, { think, reduced }) => {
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
  small = false,
}: {
  asleep?: boolean;
  doing?: Doing;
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
  useEffect(() => {
    shown.doing = doing;
    shown.asleep = asleep;
  }, [doing, asleep]);
  return (
    <div {...stylex.props(styles.orb)}>
      <AgentOrb
        follow
        levelOf={voiceNow}
        live
        palette={stephensPalette}
        scene={thinkingDots}
        size={orbSize(small, short)}
        state={stateOf(doing, asleep)}
      />
    </div>
  );
};

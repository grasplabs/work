import { stephen } from "@grasp-os/souls/design";
import { colors, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { SoulFigure } from "../souls/soul-figure.tsx";
import type { Talk } from "../souls/soul-figure.tsx";
import { liveLevels, useLoop } from "./loop.ts";
import { voiceLevel } from "./speech.ts";

// Stephen on the stage while they talk: himself, large, in the middle where
// his question stood, his eyes on the pointer. He breathes and blinks while
// nobody speaks; he leans in and tilts his head as he listens; his eyes go up
// and his hand to his chin while he thinks; while he speaks he talks with his
// hands and moves with his voice, louder as he is. Each is eased into:
// paused, he falls asleep and loses his colour, and wakes the same way. His
// size never changes. With reduced motion, one still picture of him.

const styles = stylex.create({
  orb: { position: "relative" },
  // He stands on the lower edge of that, and reaches out over its sides.
  figure: {
    position: "absolute",
    insetInline: "-16%",
    insetBlockEnd: "-6%",
    aspectRatio: "1",
  },
  // His orb as something to press: the whole of it, round as he is.
  press: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    borderRadius: "50%",
    transitionProperty: "transform",
    transitionDuration: "240ms",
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
});

const sizes = stylex.create({
  lg: { width: 128, height: 128 },
  xl: { width: 200, height: 200 },
  /** The one a whole screen is about. */
  hero: {
    width: "min(360px, 62vw, 42vh)",
    height: "min(360px, 62vw, 42vh)",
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
    {...stylex.props(styles.press, onPress !== undefined && styles.pressable)}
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

/** His part in it while the conversation is doing `doing`. */
const partOf = (doing: Doing): Talk["doing"] =>
  doing === "listening" || doing === "thinking" || doing === "speaking"
    ? doing
    : "idle";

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

/** His size: smaller on the screen he isn't the whole of, and smallest on a short window. */
const sizeOf = (small: boolean, short: boolean): keyof typeof sizes => {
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
  /** Smaller, for a screen he isn't the whole of (the end, where he says thanks). */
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
    <div {...stylex.props(styles.orb, sizes[sizeOf(small, short)])}>
      <span {...stylex.props(styles.figure)}>
        <SoulFigure
          asleep={asleep}
          design={stephen}
          size="fill"
          talk={{ doing: partOf(doing), loud: voiceNow }}
        />
      </span>
    </div>
  );
};

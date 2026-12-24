import type { Look } from "@grasp-os/souls/design";
import { useMessageScrollerScrollable } from "@grasp-os/ui/components/message-scroller";
import {
  colors,
  duration,
  font,
  media,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ComponentProps } from "react";

import { SoulHead } from "../souls/soul-head.tsx";
import { readingStyles } from "./reading.stylex.ts";
import { TurningWords } from "./working-words.tsx";

// The one line a Soul works on, in its chat: its own head, thinking, and what
// it does. It is no row of the thread: it stands over the thread's end in
// room that is always there, so it comes and goes and nothing moves. Rows run
// past it to the box, so it is gone while the reader is away from the end.

/** So long after it went to work its head comes, in ms: a quick answer has none. */
const HEAD_AFTER = 500;
/** And its words after its head. */
const WORDS_AFTER = 700;
/** It stays over a gap this short between two things it does. */
const STAY = 150;
/** It is gone once it has faded, in `duration.open`. */
const LEAVES = 300;

const comes = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });
const goes = stylex.keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });
const grows = stylex.keyframes({
  from: { transform: "scale(0.82)" },
  to: { transform: "scale(1)" },
});
const shrinks = stylex.keyframes({
  from: { transform: "scale(1)" },
  to: { transform: "scale(0.9)" },
});

const styles = stylex.create({
  over: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: 0,
    pointerEvents: "none",
    transitionProperty: "opacity",
    transitionDuration: { default: duration.mark, [media.reducedMotion]: "0s" },
  },
  away: { opacity: 0 },
  // As far in as the thread's rows put their words (MessageScrollerItem).
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    height: space["10"],
    paddingInline: space["4"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  head: { display: "flex", flexShrink: 0 },
  comes: {
    animationName: {
      default: `${comes}, ${grows}`,
      [media.reducedMotion]: comes,
    },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  words: {
    display: "flex",
    minWidth: 0,
    animationName: comes,
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  leaves: {
    animationName: goes,
    animationDuration: duration.open,
    animationTimingFunction: "ease-in",
    animationFillMode: "forwards",
  },
  shrinks: {
    animationName: { default: shrinks, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: "ease-in",
    animationFillMode: "forwards",
  },
  room: { flexShrink: 0, height: space["12"] },
});

/** Who answers in a chat with a Soul: its name, and its head at work. */
export type ThreadSoul = Look & { name: string };

/** The room the thread keeps under its last row for the line. */
export const SoulLineRoom = () => (
  <div aria-hidden="true" {...stylex.props(styles.room)} />
);

/** How much of the line shows, and whether that is on its way out. */
interface Stands {
  shows: "head" | "nothing" | "words";
  leaving: boolean;
}
const nothing: Stands = { shows: "nothing", leaving: false };

/** What comes after how it `stands`, from whether there is work, and after how long. */
const nextOf = (
  { shows, leaving }: Stands,
  working: boolean
): { next: Stands; after: number } | undefined => {
  if (working) {
    if (shows === "nothing") {
      return { next: { shows: "head", leaving: false }, after: HEAD_AFTER };
    }
    return shows === "head"
      ? { next: { shows: "words", leaving: false }, after: WORDS_AFTER }
      : undefined;
  }
  if (shows === "nothing") {
    return undefined;
  }
  return leaving
    ? { next: nothing, after: LEAVES }
    : { next: { shows, leaving: true }, after: STAY };
};

const Line = ({
  soul,
  words,
  compact,
}: {
  soul: ThreadSoul;
  /** What it does now; none while it does nothing. */
  words: string | undefined;
  compact: boolean;
}) => {
  const working = words !== undefined;
  const { end: away } = useMessageScrollerScrollable();
  const [stands, setStands] = useState(nothing);
  const { shows, leaving } = stands;
  // What it did last stands until the line is gone.
  const [said, setSaid] = useState(words);
  if (working && said !== words) {
    setSaid(words);
  }
  // Back to work as it leaves: it never left.
  if (working && leaving) {
    setStands({ shows: "words", leaving: false });
  }
  useEffect(() => {
    const { next, after } = nextOf(stands, working) ?? {};
    const timer =
      next === undefined
        ? undefined
        : setTimeout(() => {
            setStands(next);
          }, after);
    return () => {
      clearTimeout(timer);
    };
  }, [stands, working]);
  if (shows === "nothing") {
    return null;
  }
  return (
    <div
      aria-hidden="true"
      data-slot="soul-line"
      {...stylex.props(styles.over, away && styles.away)}
    >
      <div {...stylex.props(!compact && readingStyles.column)}>
        <div {...stylex.props(styles.line, leaving && styles.leaves)}>
          <span
            {...stylex.props(
              styles.head,
              shows === "head" && styles.comes,
              leaving && styles.shrinks
            )}
          >
            <SoulHead
              beside={said}
              look={soul}
              // Where nobody sees it, it rests.
              mood={away ? "watching" : "working"}
              size="sm"
            />
          </span>
          {shows === "head" || said === undefined ? null : (
            <span {...stylex.props(styles.words)}>
              <TurningWords words={said} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

/** The line of the Soul the chat is with; none in Grasp's own. */
export const SoulLine = ({
  soul,
  ...line
}: Omit<ComponentProps<typeof Line>, "soul"> & {
  soul: ThreadSoul | undefined;
}) => (soul === undefined ? null : <Line soul={soul} {...line} />);

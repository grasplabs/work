import type { Look } from "@grasp-os/souls/design";
import { stephen } from "@grasp-os/souls/design";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { soulTint, tintOf } from "./chat-soul.ts";

// What was said while a Soul was made (teammates/creator.tsx): Stephen asks,
// the person answers, and in the end the Soul speaks for itself, in a chat of its own.

export interface Said {
  by: "soul" | "stephen" | "you";
  words: string;
}

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  talk: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  one: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    transitionProperty: "opacity",
    transitionDuration: duration.open,
  },
  // An answer, and what comes of it.
  turn: { marginBlockStart: { default: space["2"], ":first-child": 0 } },
  comes: (delay: string) => ({
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    animationFillMode: "backwards",
    animationDelay: delay,
  }),
});

/** One thing somebody said. */
export const MadeBubble = ({
  by,
  name,
  soul,
  fresh = false,
  waits = 0,
  children,
}: {
  by: Said["by"];
  /** Whoever says it, before the first of what they say in a row: for who hears the page. */
  name?: string | undefined;
  /** How the one who was made looks. */
  soul: Look;
  /** It has just been said. */
  fresh?: boolean;
  /** So long after the one before it, in ms: that is said to the end first. */
  waits?: number;
  children: ReactNode;
}) => {
  const own = by === "you";
  return (
    <div
      data-said=""
      {...stylex.props(
        styles.one,
        (own || name !== undefined) && styles.turn,
        fresh && styles.comes(`${waits}ms`),
        by === "soul" ? soulTint(soul) : tintOf(stephen)
      )}
    >
      {name === undefined ? null : (
        <span {...stylex.props(visuallyHidden)}>{name}</span>
      )}
      <Bubble
        align={own ? "end" : "start"}
        variant={own ? "default" : "tinted"}
      >
        <BubbleContent>{children}</BubbleContent>
      </Bubble>
    </div>
  );
};

/** All of them, one under the other; `children` come after. */
export const MadeRows = ({
  children,
  ...log
}: {
  children: ReactNode;
  role?: "log";
}) => (
  <div {...log} {...stylex.props(styles.talk)}>
    {children}
  </div>
);

/** Whoever says what is said there, where somebody else spoke before; the person's own is known by its side. */
export const speakerOf = (
  said: readonly Said[],
  nth: number,
  name: string
): string | undefined => {
  const by = said[nth]?.by;
  if (by === "you" || said[nth - 1]?.by === by) {
    return undefined;
  }
  return by === "soul" ? name : "Stephen";
};

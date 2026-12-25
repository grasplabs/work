import type { Look } from "@grasp-os/souls/design";
import { stephen } from "@grasp-os/souls/design";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { soulTint, tintOf } from "./chat-soul.ts";
import { Speaker, speakerRoom } from "./speaker.tsx";

// What was said while a Soul was made (teammates/creator.tsx): Stephen asks,
// the person answers, and in the end the Soul speaks for itself, in a chat of its own.

export interface Said {
  by: "soul" | "stephen" | "you";
  words: string;
}

/** Its room opens with it, so what was said before glides up for it. */
const comes = stylex.keyframes({
  from: {
    height: 0,
    marginBlockStart: `calc(-1 * ${space["2"]})`,
    opacity: 0,
    transform: "translateY(8px)",
  },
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
  comes: {
    // Without it, what it says keeps it from starting at no height.
    minHeight: 0,
    interpolateSize: "allow-keywords",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    animationFillMode: "backwards",
  },
  // What is said to them may take two lines or more: all the rest goes up slowly for it.
  slowly: {
    animationDuration: "500ms",
    animationTimingFunction: duration.easeInOut,
  },
});

/** Whether it is still being said, `ms` long from when it first stands there. */
const useSpeaks = (ms: number): boolean => {
  const [speaks, setSpeaks] = useState(ms > 0);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSpeaks(false);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [ms]);
  return speaks;
};

/** One thing somebody said. */
export const MadeBubble = ({
  by,
  name,
  soul,
  fresh = false,
  lasts = 0,
  children,
}: {
  by: Said["by"];
  /** Whoever says it, by their head before the first of what they say in a row. */
  name?: string | undefined;
  /** How the one who was made looks. */
  soul: Look;
  /** It has just been said. */
  fresh?: boolean;
  /** So long it takes to say, in ms. */
  lasts?: number;
  children: ReactNode;
}) => {
  const own = by === "you";
  const speaks = useSpeaks(lasts);
  return (
    <div
      data-said=""
      {...stylex.props(
        styles.one,
        !own && speakerRoom,
        (own || name !== undefined) && styles.turn,
        fresh && styles.comes,
        fresh && !own && styles.slowly,
        by === "soul" ? soulTint(soul) : tintOf(stephen)
      )}
    >
      {name === undefined ? null : (
        <Speaker
          look={by === "soul" ? soul : "stephen"}
          name={name}
          speaking={speaks}
        />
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

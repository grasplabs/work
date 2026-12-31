import type { Public } from "@grasp-os/shared/teammates";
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

import { SoulHead } from "../../souls/soul-head.tsx";
import { TurningWords } from "./working-words.tsx";

// The one line a Soul works on, in its chat: its own head, thinking, and what
// it does. It is no row of the thread: it stands right under the last one, in
// room that is always there, so it comes and goes and nothing moves. Where the
// answer begins its first words take the line's place, head and all.

/** So long after it went to work its line comes, in ms: a quick answer has none. */
const COMES_AFTER = 400;
/** What it says stands at least this long: a step over sooner is never said, nor flashes by. */
const STANDS = 1200;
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
  grows: {
    animationName: { default: grows, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  words: { display: "flex", minWidth: 0 },
  arrives: {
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

/** Who answers in a chat with a Soul, or with Stephen: its name, and its head at work. */
export type ThreadSoul = { name: string } & (
  | (Look & Partial<Pick<Public, "ownerName" | "state" | "teammateId">>)
  | { stephen: true }
);

/** How `soul` is drawn. */
export const lookOf = (soul: ThreadSoul): Look | "stephen" =>
  "stephen" in soul ? "stephen" : soul;

/** Where the line stands: not there, there, or on its way out. */
type Stands = "nothing" | "there" | "leaving";

/** What comes after how it `stands`, from whether there is work, and after how long. */
const nextOf = (
  stands: Stands,
  working: boolean
): { next: Stands; after: number } | undefined => {
  if (working) {
    return stands === "nothing"
      ? { next: "there", after: COMES_AFTER }
      : undefined;
  }
  if (stands === "nothing") {
    return undefined;
  }
  return stands === "leaving"
    ? { next: "nothing", after: LEAVES }
    : { next: "leaving", after: STAY };
};

const Line = ({
  soul,
  words,
}: {
  soul: ThreadSoul;
  /** What it does now; none while it does nothing. */
  words: string | undefined;
}) => {
  const working = words !== undefined;
  const { end: away } = useMessageScrollerScrollable();
  const [stands, setStands] = useState<Stands>("nothing");
  const shows = stands !== "nothing";
  // What it did last stands until the line is gone.
  const [said, setSaid] = useState(words);
  // That, once it stood long enough to be read: then the next may come.
  const [read, setRead] = useState<string>();
  if (working && said !== words && (read === said || !shows)) {
    setSaid(words);
    setRead(undefined);
  }
  // Back to work as it leaves: it never left.
  if (working && stands === "leaving") {
    setStands("there");
  }
  useEffect(() => {
    const { next, after } = nextOf(stands, working) ?? {};
    const timer =
      next === undefined
        ? undefined
        : setTimeout(() => {
            setStands(next);
            if (next === "nothing") {
              setRead(undefined);
            }
          }, after);
    return () => {
      clearTimeout(timer);
    };
  }, [stands, working]);
  useEffect(() => {
    const timer = shows
      ? setTimeout(() => {
          setRead(said);
        }, STANDS)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [said, shows]);
  if (!shows) {
    return null;
  }
  const leaving = stands === "leaving";
  return (
    <div
      data-slot="soul-line"
      {...stylex.props(styles.line, styles.arrives, leaving && styles.leaves)}
    >
      <span
        {...stylex.props(styles.head, styles.grows, leaving && styles.shrinks)}
      >
        <SoulHead
          beside={said}
          look={lookOf(soul)}
          // Where nobody sees it, it rests.
          mood={away ? "watching" : "working"}
          size="sm"
        />
      </span>
      {said === undefined ? null : (
        <span {...stylex.props(styles.words)}>
          <TurningWords words={said} />
        </span>
      )}
    </div>
  );
};

/** The line of the Soul the chat is with, in its room under the last row; none in Grasp's own. */
export const SoulLine = ({
  soul,
  words,
}: {
  soul: ThreadSoul | undefined;
  /** Null once its answer, or what it worked on, stands in the line's place: it goes at once, or that pushes it down. */
  words: string | null | undefined;
}) =>
  soul === undefined ? null : (
    <div aria-hidden="true" {...stylex.props(styles.room)}>
      {words === null ? null : <Line soul={soul} words={words} />}
    </div>
  );

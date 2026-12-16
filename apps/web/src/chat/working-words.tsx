import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

// Grasp at work, where its answer will stand: one quiet word for thinking,
// and after a moment another ("Thinking", "Pondering", "Working it out").
// Each comes into focus word by word, as the answer's own words do
// (Damsko's Markdown), while the one before it goes. What Grasp does
// meanwhile is in the line's steps, and read out by a screen reader here.

/** How long one stands before the next comes. */
const eachMs = 2400;

const comes = stylex.keyframes({
  from: { opacity: 0, filter: `blur(${space["1"]})` },
  to: { opacity: 1, filter: "none" },
});
const goes = stylex.keyframes({
  from: { opacity: 1, filter: "none" },
  to: { opacity: 0, filter: `blur(${space["1"]})` },
});

const styles = stylex.create({
  // On its own, under the words already in an answer.
  alone: {
    display: "inline-flex",
    alignItems: "center",
    justifySelf: "start",
    alignSelf: "flex-start",
    maxWidth: "100%",
    minHeight: size.controlDefault,
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // The one that comes, over the one that goes.
  turning: { position: "relative", display: "inline-block" },
  going: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    whiteSpace: "nowrap",
    opacity: 0,
    animationName: goes,
    animationDuration: duration.mark,
    animationTimingFunction: "ease-in",
  },
  coming: { whiteSpace: "nowrap" },
  // As a word of an answer comes: one after another, from a soft blur to sharp,
  // finishing within 300ms (max 100ms delay + 200ms duration.mark).
  word: {
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: "ease-out",
    animationFillMode: "backwards",
    animationDelay: {
      default: "0.02s",
      ":nth-child(2)": "0.05s",
      ":nth-child(3)": "0.08s",
      ":nth-child(n + 4)": "0.1s",
    },
  },
  first: { animationDelay: { default: "0s", ":nth-child(n + 2)": "0.04s" } },
  says: {
    minWidth: 0,
    overflowWrap: "anywhere",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: "ease-out",
  },
});

/** The words for thinking, in the order they come. */
const useThinkingWords = (): readonly [string, ...string[]] => {
  const { t } = useLingui();
  return [
    t`Thinking`,
    t({
      message: "Pondering",
      comment:
        "One of several words for thinking that follow each other while Grasp works on an answer. Any short, calm word or phrase for thinking will do, different from the others.",
    }),
    t({
      message: "Working it out",
      comment:
        "One of several words for thinking that follow each other while Grasp works on an answer. Any short, calm word or phrase for thinking will do, different from the others.",
    }),
    t({
      message: "Reflecting",
      comment:
        "One of several words for thinking that follow each other while Grasp works on an answer. Any short, calm word or phrase for thinking will do, different from the others.",
    }),
    t({
      message: "Puzzling it out",
      comment:
        "One of several words for thinking that follow each other while Grasp works on an answer. Any short, calm word or phrase for thinking will do, different from the others.",
    }),
    t({
      message: "Considering",
      comment:
        "One of several words for thinking that follow each other while Grasp works on an answer. Any short, calm word or phrase for thinking will do, different from the others.",
    }),
    t({
      message: "Mulling it over",
      comment:
        "One of several words for thinking that follow each other while Grasp works on an answer. Any short, calm word or phrase for thinking will do, different from the others.",
    }),
  ];
};

/** The words for thinking, one after another; the first alone under reduced motion. */
const Thinking = () => {
  const words = useThinkingWords();
  const reduced = useReducedMotion();
  // Another one each time Grasp goes to work, not always the first.
  // oxlint-disable-next-line react/hook-use-state -- where it starts, never set again
  const [from] = useState(() => Math.floor(Date.now() / eachMs));
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (reduced) {
      return () => {
        // Nothing turns.
      };
    }
    const each = setInterval(() => {
      setTurn((at) => at + 1);
    }, eachMs);
    return () => {
      clearInterval(each);
    };
  }, [reduced]);
  const wordsAt = (at: number) =>
    words[reduced ? 0 : (from + at) % words.length] ?? words[0];
  // The one that goes is the very element that came: it keeps its place.
  return (
    <span aria-hidden="true" {...stylex.props(styles.turning)}>
      {(turn === 0 ? [0] : [turn - 1, turn]).map((at) => (
        <span
          key={at}
          {...stylex.props(at === turn ? styles.coming : styles.going)}
        >
          {wordsAt(at)
            .split(" ")
            .map((word, index) => [
              index === 0 ? "" : " ",
              <span
                key={index}
                {...stylex.props(styles.word, at === 0 && styles.first)}
              >
                {word}
              </span>,
            ])}
        </span>
      ))}
    </span>
  );
};

/**
 * What Grasp does now: that it thinks, with `words` read out; or, where
 * the person should know (`says`: it waits on its model), `words` as they
 * are.
 */
export const WorkingWords = ({
  words,
  says,
}: {
  words: string;
  says: boolean;
}) =>
  says ? (
    <span {...stylex.props(styles.says)}>{words}</span>
  ) : (
    <>
      <Thinking />
      <span {...stylex.props(visuallyHidden)}>{words}</span>
    </>
  );

/** The same on a line of its own: under an answer's words while Grasp goes on. */
export const Working = (props: { words: string; says: boolean }) => (
  <span data-slot="working" {...stylex.props(styles.alone)}>
    <WorkingWords {...props} />
  </span>
);

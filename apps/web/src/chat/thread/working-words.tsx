import { Shimmer } from "@grasp-os/ui/components/shimmer";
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

// Only pure thinking turns: the model's own title for its thought where it
// gives one, else plain words for thinking.
// A step, a check or a wait says what is happening.

/** What Grasp does now. */
export interface WorkingNow {
  /** What it does, in words. */
  words: string;
  /** They say more than that it thinks: shown as they are. */
  says: boolean;
  /** Cut at the line's end rather than wrapped: what it names may be long, and stands whole elsewhere. */
  oneLine?: boolean;
  /** The model's title for what it thinks now. */
  title?: string | undefined;
}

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
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // The one that comes, in the place of the one that goes, in one cell: no wider than
  // the room there is, where Shimmer cuts them with an ellipsis.
  turning: {
    display: "inline-grid",
    gridTemplateColumns: "minmax(0, max-content)",
    justifyItems: "start",
    minWidth: 0,
    maxWidth: "100%",
    verticalAlign: "bottom",
  },
  going: {
    gridArea: "1 / 1",
    display: "inline-flex",
    minWidth: 0,
    maxWidth: "100%",
    whiteSpace: "nowrap",
    opacity: 0,
    animationName: { default: goes, [media.reducedMotion]: "none" },
    animationDuration: duration.swap,
    animationTimingFunction: "ease-in",
  },
  coming: {
    gridArea: "1 / 1",
    display: "inline-flex",
    minWidth: 0,
    maxWidth: "100%",
    whiteSpace: "nowrap",
  },
  // Only once the other is gone: two lines of words over each other read as neither.
  after: {
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.press,
    animationDelay: duration.swap,
    animationFillMode: "backwards",
    animationTimingFunction: "ease-out",
  },
  oneLine: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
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

/** `words`, and what they took the place of on its way out, for the eye alone. */
export const TurningWords = ({ words: word }: { words: string }) => {
  const reduced = useReducedMotion();
  // What shows, and what it took the place of, however it came to change.
  const [shown, setShown] = useState<{
    turn: number;
    word: string;
    before: string | undefined;
  }>({ turn: 0, word, before: undefined });
  if (shown.word !== word) {
    setShown({ turn: shown.turn + 1, word, before: shown.word });
  }
  // The one that goes is the very element that came: it keeps its place.
  return (
    <span aria-hidden="true" {...stylex.props(styles.turning)}>
      {shown.before === undefined ? null : (
        <span key={shown.turn - 1} {...stylex.props(styles.going)}>
          <Shimmer active={false}>{shown.before}</Shimmer>
        </span>
      )}
      <span
        key={shown.turn}
        {...stylex.props(
          styles.coming,
          shown.before !== undefined && styles.after
        )}
      >
        <Shimmer active={!reduced}>{shown.word}</Shimmer>
      </span>
    </span>
  );
};

/** The words for thinking, one after another, or the model's `title` while it gives one; the first alone under reduced motion. */
const Thinking = ({
  words,
  from,
  title,
}: {
  words: readonly [string, ...string[]];
  /** Which of `words` comes first. */
  from: number;
  title: string | undefined;
}) => {
  const reduced = useReducedMotion();
  const [at, setAt] = useState(0);
  const turns = !reduced && title === undefined;
  useEffect(() => {
    if (!turns) {
      return () => {
        // Nothing turns.
      };
    }
    const each = setInterval(() => {
      setAt((now) => now + 1);
    }, eachMs);
    return () => {
      clearInterval(each);
    };
  }, [turns]);
  const word =
    title ?? words[reduced ? 0 : (from + at) % words.length] ?? words[0];
  return <TurningWords words={word} />;
};

/**
 * Show a concrete label as-is. Announce pure thinking once: what turns, and
 * the model's titles, are for the eye alone.
 */
export const WorkingWords = ({
  words,
  says,
  oneLine = false,
  title,
}: WorkingNow) => {
  const thinking = useThinkingWords();
  // They start at another one each time Grasp goes to work.
  // oxlint-disable-next-line react/hook-use-state -- where it starts, never set again
  const [from] = useState(() => Math.floor(Date.now() / eachMs));
  if (says) {
    return (
      <span {...stylex.props(styles.says, oneLine && styles.oneLine)}>
        {words}
      </span>
    );
  }
  return (
    <>
      <Thinking from={from} title={title} words={thinking} />
      <span {...stylex.props(visuallyHidden)}>{words}</span>
    </>
  );
};

/** The same on a line of its own: under an answer's words while Grasp goes on. */
export const Working = (props: WorkingNow) => (
  <span data-slot="working" {...stylex.props(styles.alone)}>
    <WorkingWords {...props} />
  </span>
);

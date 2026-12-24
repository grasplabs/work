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

import type { ThinkingCue } from "./thinking-cue.ts";

// Only pure thinking turns: the model's own title for its thought where it
// gives one, else words for what was asked, else plain words for thinking.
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
  /** What was asked, where its words say so plainly. */
  cue?: ThinkingCue | undefined;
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
  // The one that comes, over the one that goes, in one cell: no wider than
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
    animationDuration: duration.mark,
    animationTimingFunction: "ease-in",
  },
  coming: {
    gridArea: "1 / 1",
    display: "inline-flex",
    minWidth: 0,
    maxWidth: "100%",
    whiteSpace: "nowrap",
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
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

/** The words for what was asked, in the order they come: about its topic where it has one. */
const useCueWords = (): ((
  cue: ThinkingCue
) => readonly [string, ...string[]]) => {
  const { t } = useLingui();
  return ({ intent, topic }) => {
    const details = t({
      message: "Reviewing the details",
      comment:
        "Shown while Grasp thinks about a question. A short, calm phrase.",
    });
    const through =
      topic === undefined
        ? details
        : t({
            message: `Thinking through ${topic}`,
            comment:
              "Shown while Grasp thinks about a question. {topic} is a few words of the question itself: a name such as Notion, or something like 'the Q3 report'.",
          });
    switch (intent) {
      case "compare": {
        const differences = t({
          message: "Weighing the differences",
          comment: "Shown while Grasp compares things the person named.",
        });
        return topic === undefined
          ? [differences, details]
          : [
              t({
                message: `Comparing ${topic}`,
                comment:
                  "Shown while Grasp compares things. {topic} is those things in the person's own words, such as 'Notion and Confluence'.",
              }),
              differences,
              through,
            ];
      }
      case "draft": {
        return [
          topic === undefined
            ? t({
                message: "Working on your draft",
                comment: "Shown while Grasp writes a message for the person.",
              })
            : t({
                message: `Drafting for ${topic}`,
                comment:
                  "Shown while Grasp writes a message. {topic} is who it is for, such as Sophie or 'the team'.",
              }),
          t({
            message: "Choosing the right wording",
            comment: "Shown while Grasp writes a message for the person.",
          }),
          details,
        ];
      }
      case "summarize": {
        const points = t({
          message: "Pulling out the key points",
          comment: "Shown while Grasp summarizes something.",
        });
        const together = t({
          message: "Putting the summary together",
          comment: "Shown while Grasp summarizes something.",
        });
        return topic === undefined
          ? [points, together]
          : [
              t({
                message: `Reviewing ${topic}`,
                comment:
                  "Shown while Grasp summarizes something. {topic} is a few words of the question itself, such as 'Q3 financials'.",
              }),
              points,
              together,
            ];
      }
      case "find": {
        const tracking = t({
          message: "Tracking down the details",
          comment:
            "Shown while Grasp looks for something the person asked for.",
        });
        return topic === undefined
          ? [tracking, details]
          : [
              t({
                message: `Looking up ${topic}`,
                comment:
                  "Shown while Grasp looks for something. {topic} is a few words of the question itself, such as 'Kenneth's email'.",
              }),
              t({
                message: `Checking ${topic}`,
                comment:
                  "Shown while Grasp looks for something. {topic} is a few words of the question itself, such as 'Kenneth's email'.",
              }),
              tracking,
            ];
      }
      case "about": {
        return topic === undefined
          ? [details]
          : [
              t({
                message: `Looking into ${topic}`,
                comment:
                  "Shown while Grasp thinks about a question. {topic} is a few words of the question itself: a name such as Notion, or something like 'the Q3 report'.",
              }),
              through,
              t({
                message: `Putting together an overview of ${topic}`,
                comment:
                  "Shown while Grasp explains something. {topic} is a few words of the question itself: a name such as Notion, or something like 'the Q3 report'.",
              }),
            ];
      }
      case "genericTopic": {
        return topic === undefined
          ? [details]
          : [
              t({
                message: `Thinking about ${topic}`,
                comment:
                  "Shown while Grasp thinks about a question. {topic} is the one name the question holds, such as HubSpot.",
              }),
              t({
                message: `Working through ${topic}`,
                comment:
                  "Shown while Grasp thinks about a question. {topic} is the one name the question holds, such as HubSpot.",
              }),
              t({
                message: "Putting the answer together",
                comment:
                  "Shown while Grasp thinks about a question. A short, calm phrase.",
              }),
            ];
      }
      default: {
        return intent satisfies never;
      }
    }
  };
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
      <span key={shown.turn} {...stylex.props(styles.coming)}>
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
 * Show a concrete label as-is. Announce pure thinking once, as what was
 * asked where that is known: what turns, and the model's titles, are for
 * the eye alone.
 */
export const WorkingWords = ({
  words,
  says,
  oneLine = false,
  title,
  cue,
}: WorkingNow) => {
  const plain = useThinkingWords();
  const wordsFor = useCueWords();
  // Plain words start at another one each time Grasp goes to work.
  // oxlint-disable-next-line react/hook-use-state -- where it starts, never set again
  const [from] = useState(() => Math.floor(Date.now() / eachMs));
  if (says) {
    return (
      <span {...stylex.props(styles.says, oneLine && styles.oneLine)}>
        {words}
      </span>
    );
  }
  const asked = cue === undefined ? undefined : wordsFor(cue);
  return (
    <>
      <Thinking
        from={asked === undefined ? from : 0}
        title={title}
        words={asked ?? plain}
      />
      <span {...stylex.props(visuallyHidden)}>{asked?.[0] ?? words}</span>
    </>
  );
};

/** The same on a line of its own: under an answer's words while Grasp goes on. */
export const Working = (props: WorkingNow) => (
  <span data-slot="working" {...stylex.props(styles.alone)}>
    <WorkingWords {...props} />
  </span>
);

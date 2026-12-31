import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { agreeToSummary, useLoop } from "./loop.ts";
import { wordsOf } from "./spoken.tsx";
import { introducesSummary } from "./summary-words.ts";

// The one summary (the owner's ask, 2026-11-27): what Stephen says when he
// sums the conversation up, and nothing else. As he begins it his orb
// steps back and the summary takes the middle of the stage, a sentence a
// point (Ruben, 2026-11-28: easier to take in than one block), its words
// coming in as he says them. A first sentence that only says a summary
// follows ("Here's what I wrote down") stands over the points, quieter. What he
// says around it (that he gathers his notes, and his question at the end)
// stays out: those are his words to them, not the summary. Once he asked,
// the answer stands right under it: yes, or something to change, which
// they then say or type to him as anything else.

/** A sentence that leads in before the summary itself is short; one this long is the summary. */
const leadInChars = 45;

/** Where the sentences of `text` begin, in order. */
const sentenceStarts = (text: string): number[] => {
  const starts = [0];
  for (const match of text.matchAll(/[.!?…]\s+(?=\S)/gu)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
};

/** Only a thanks may precede the sentence introducing the summary. */
const thanks =
  /^(?:thanks|thank you|dank je(?:wel)?|bedankt|danke|vielen dank|merci|gracias)\b/iu;

/**
 * The summary as he says it, cut where it shows: a lead-in that only says a summary follows (with
 * the thanks he may say before it), and a point for each sentence after it, each with where it
 * starts in `text`. A long thanks first ("Thanks Jakob, that was a really clear picture. Here's
 * your summary.") stood as two points to agree to (2026-12-04, 12-10).
 */
export const summaryPoints = (
  text: string
): {
  lead: { start: number; end: number } | null;
  points: { start: number; end: number }[];
} => {
  const starts = sentenceStarts(text);
  const sentences = starts.map((start, at) => ({
    start,
    end: starts[at + 1] ?? text.length,
  }));
  const [first, second] = sentences;
  if (first && second) {
    const opening = text.slice(first.start, first.end).trim();
    if (introducesSummary.test(opening)) {
      return { lead: first, points: sentences.slice(1) };
    }
    if (
      sentences.length > 2 &&
      thanks.test(opening) &&
      introducesSummary.test(text.slice(second.start, second.end).trim())
    ) {
      return {
        lead: { start: first.start, end: second.end },
        points: sentences.slice(2),
      };
    }
  }
  return { lead: null, points: sentences };
};

/**
 * Where the summary in his line begins and ends: past the short sentences
 * he leads in with, and before the question he ends on.
 */
export const summaryIn = (line: string): { from: number; to: number } => {
  const starts = sentenceStarts(line);
  let from = 0;
  for (const [at, start] of starts.entries()) {
    const next = starts[at + 1] ?? line.length;
    if (next - start >= leadInChars || next === line.length) {
      from = start;
      break;
    }
  }
  let to = line.length;
  const last = starts.at(-1) ?? 0;
  if (last > from && line.trimEnd().endsWith("?")) {
    to = last;
  }
  return { from, to };
};

const styles = stylex.create({
  // As tall as the window leaves under the header, at most: the bullets take what the title, his
  // note and the answer leave, and scroll there, so the answer is always in view.
  summary: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: { default: space["4"], "@media (max-height: 760px)": space["3"] },
    width: "100%",
    maxWidth: "38rem",
    // The title, update and actions can themselves exceed a short screen.
    overflowY: "auto",
    overflowWrap: "anywhere",
    // Fills the stage between header and either the foot of the screen or the composer when changing.
    maxHeight: "100%",
    minHeight: 0,
    textAlign: "center",
  },
  // The points: read down the left, as a list, under the centred title; a calm line height.
  points: {
    display: "grid",
    alignContent: "start",
    gap: space["3"],
    width: "100%",
    // What is left, and scrolls there.
    flexGrow: 0,
    flexShrink: 1,
    minHeight: "4rem",
    overflowY: "auto",
    margin: 0,
    paddingInlineStart: space["6"],
    paddingBlockEnd: space["2"],
    textAlign: "start",
    textWrap: "pretty",
    listStyleType: "disc",
  },
  // More under the edge: the last lines fade out into it.
  more: {
    maskImage:
      "linear-gradient(to bottom, black calc(100% - 2.5rem), transparent)",
  },
  point: {
    paddingInlineStart: space["1"],
    "::marker": { color: colors.mint },
  },
  word: {
    opacity: 1,
    filter: "blur(0)",
    transitionProperty: {
      default: "opacity, filter",
      [media.reducedMotion]: "none",
    },
    transitionDuration: "200ms",
    transitionTimingFunction: duration.ease,
  },
  unseen: { opacity: 0, filter: "blur(2px)" },
  // Under the summary, always in view: the summary scrolls in its own room above it (`points`),
  // so the answer neither falls below the fold nor covers its last lines.
  answer: {
    flexShrink: 0,
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space["3"],
    width: "100%",
    paddingBlock: space["3"],
    backgroundColor: colors.background,
  },
  update: {
    flexShrink: 0,
    width: "100%",
    paddingInline: space["4"],
    paddingBlock: space["3"],
    borderInlineStartWidth: "2px",
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.mint,
    textAlign: "start",
  },
});

/** Keeps the summary list scrolled with Stephen's voice unless the user scrolled up by hand. */
const useSummaryScroll = ({
  round,
  saying,
  asked,
  activeAt,
}: {
  round: number | null;
  saying: boolean;
  asked: boolean;
  activeAt: number | null;
}) => {
  const list = useRef<HTMLUListElement>(null);
  const activeWord = useRef<HTMLSpanElement>(null);
  const follow = useRef(true);
  const lastScrollTop = useRef(0);
  const lastTargetTop = useRef(0);
  const seenRound = useRef<number | null>(null);
  const [more, setMore] = useState(false);

  const measure = (): void => {
    const element = list.current;
    setMore(
      element !== null &&
        element.scrollTop + element.clientHeight < element.scrollHeight - 4
    );
  };

  const onListScroll = (): void => {
    const element = list.current;
    if (element !== null) {
      const top = element.scrollTop;
      // Scrolled up by hand: stop chasing his voice until they scroll back to the foot.
      if (top < lastScrollTop.current - 4) {
        follow.current = false;
      } else if (top + element.clientHeight >= element.scrollHeight - 24) {
        follow.current = true;
      }
      lastScrollTop.current = top;
    }
    measure();
  };

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  });

  useEffect(() => {
    if (seenRound.current !== round) {
      seenRound.current = round;
      follow.current = true;
      lastScrollTop.current = 0;
      lastTargetTop.current = 0;
    }
    const element = list.current;
    if (element === null || !follow.current) {
      return;
    }
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scrollToTop = (top: number): void => {
      const clamped = Math.max(
        0,
        Math.min(element.scrollHeight - element.clientHeight, top)
      );
      if (
        clamped <= lastTargetTop.current + 2 &&
        clamped <= element.scrollTop + 2
      ) {
        return;
      }
      lastTargetTop.current = clamped;
      if (!reduced && typeof element.scrollTo === "function") {
        element.scrollTo({ top: clamped, behavior: "smooth" });
      } else {
        element.scrollTop = clamped;
      }
    };
    if (saying && activeAt !== null) {
      const word = activeWord.current;
      if (word === null) {
        return;
      }
      const box = element.getBoundingClientRect();
      const rect = word.getBoundingClientRect();
      // Keep the spoken line clear of the fade at the bottom of the list.
      const over = rect.bottom - (box.bottom - 56);
      if (over > 4) {
        scrollToTop(element.scrollTop + over);
      }
      return;
    }
    // Only finish scrolling to the foot if the list was already following his voice down:
    // a typed summary opens at the top so they can read down from the start.
    if (asked && lastTargetTop.current > 0) {
      const maxTop = element.scrollHeight - element.clientHeight;
      if (maxTop > element.scrollTop + 4) {
        scrollToTop(maxTop);
      }
    }
  }, [activeAt, asked, round, saying]);

  return { list, activeWord, more, onListScroll };
};

/** The start index of the last spoken word inside the bullet list, or null before he starts it. */
const lastSpokenPointWord = (
  words: readonly { start: number }[],
  pointsStart: number,
  reached: number
): number | null => {
  let activeAt: number | null = null;
  for (const each of words) {
    if (each.start >= pointsStart && each.start < reached) {
      activeAt = each.start;
    }
  }
  return activeAt;
};

type SummaryState = NonNullable<ReturnType<typeof useLoop>["summary"]>;

const SpokenSummaryBody = ({
  summary,
  saying,
  fromOffset,
  changing,
  onChange,
}: {
  summary: SummaryState;
  saying: boolean;
  fromOffset: number;
  changing: boolean;
  onChange: () => void;
}) => {
  const { t } = useLingui();
  const { line, asked, agreed, update, round } = summary;
  const { from, to } = summaryIn(line);
  const text = line.slice(from, to).trim();
  const reached = saying ? fromOffset - from : text.length;
  const { lead, points } = summaryPoints(text);
  const words = wordsOf(text);
  const activeAt = saying
    ? lastSpokenPointWord(words, points[0]?.start ?? text.length, reached)
    : null;
  const { list, activeWord, more, onListScroll } = useSummaryScroll({
    round,
    saying,
    asked,
    activeAt,
  });
  // Once an answer (`round`): the same words again to a second change are news too.
  useEffect(() => {
    if (update !== null) {
      announce(update, "polite", `summary ${round}`);
    }
  }, [update, round]);
  /** The words of `text` from `start` to `end`, each seen once he has said it. */
  const wordsIn = (start: number, end: number) =>
    words
      .filter((each) => each.start >= start && each.start < end)
      .map(({ word, start: at }) => (
        <span
          key={at}
          ref={at === activeAt ? activeWord : undefined}
          {...stylex.props(styles.word, at >= reached && styles.unseen)}
        >
          {word}
        </span>
      ));
  return (
    <section
      aria-labelledby="interview-summary"
      // Kept clear of his dots as a whole: its list is hidden from a screen reader, which the
      // field's own reading skips, and dots showed between its lines (2026-11-29).
      data-field-keep=""
      {...stylex.props(styles.summary, fadeIn)}
    >
      <Heading id="interview-summary" level={1} size="lg">
        {t`Summary`}
      </Heading>
      {/* His answer to their change, first, where it is read before the summary it changes:
          he didn't say the whole summary again, and below it, it went unseen. */}
      {update === null ? null : (
        <div {...stylex.props(styles.update, fadeIn)}>
          <Text size="lg">{update}</Text>
        </div>
      )}
      {lead === null ? null : (
        <Text color="muted">
          <span aria-hidden="true">{wordsIn(lead.start, lead.end)}</span>
        </Text>
      )}
      {/* Anew for each saying: back at its top after a change, not where it was scrolled. */}
      <ul
        aria-hidden="true"
        key={round}
        onScroll={onListScroll}
        ref={list}
        {...stylex.props(styles.points, more && styles.more)}
      >
        {points.map(({ start, end }) => (
          <li key={start} {...stylex.props(styles.point)}>
            <Text as="span" size="lg">
              {wordsIn(start, end)}
            </Text>
          </li>
        ))}
      </ul>
      <span {...stylex.props(visuallyHidden)}>{saying ? "" : text}</span>
      {asked && !changing && !saying ? (
        <div {...stylex.props(styles.answer, fadeIn)}>
          <Button
            onClick={() => {
              agreeToSummary();
            }}
            size="lg"
            status={agreed ? "loading" : "idle"}
          >
            {t`Yes, that's right`}
          </Button>
          <Button
            disabled={agreed}
            onClick={onChange}
            size="lg"
            variant="outline"
          >
            {t`Change something`}
          </Button>
        </div>
      ) : null}
    </section>
  );
};

/** His summary, big in the middle; under it, once he asked, their answer to it. */
export const SpokenSummary = ({
  changing,
  onChange,
}: {
  /** They chose to change something: the answer waits until he sums it up again. */
  changing: boolean;
  onChange: () => void;
}) => {
  const loop = useLoop();
  const { summary } = loop;
  if (summary === null) {
    return null;
  }
  // As far as he said it: while he says this line, its words come as he says them.
  const saying = loop.line === summary.line && loop.doing === "speaking";
  return (
    <SpokenSummaryBody
      changing={changing}
      fromOffset={loop.from}
      onChange={onChange}
      saying={saying}
      summary={summary}
    />
  );
};

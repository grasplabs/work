import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { font, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";

import { nowY, wordSpot } from "./deck-lay.ts";
import type { Span } from "./deck-lay.ts";
import type { DeckCard } from "./deck.ts";
import { lights } from "./stage/feels.ts";
import { NARROW } from "./stage/stephen.ts";

// The words that mattered in what they said, on their way to the cards
// (cards.tsx): out of the transcript they hang on both sides of Stephen,
// until the card they were said about comes and draws them in. Only to look
// at: the cards say all of it.

const styles = stylex.create({
  all: { position: "absolute", inset: 0, pointerEvents: "none" },
  word: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    whiteSpace: "nowrap",
    transitionProperty: {
      default: "transform, opacity",
      [media.reducedMotion]: "none",
    },
    transitionDuration: "1.5s, 500ms",
    transitionTimingFunction: "cubic-bezier(0.3, 0.9, 0.25, 1), ease",
  },
  into: {
    transitionDuration: "800ms, 300ms",
    transitionTimingFunction: "cubic-bezier(0.6, 0, 0.3, 1), ease",
    transitionDelay: "0ms, 450ms",
  },
  pill: {
    display: "block",
    paddingInline: { default: "18px", "@media (max-width: 759px)": "14px" },
    paddingBlock: { default: "9px", "@media (max-width: 759px)": "7px" },
    borderRadius: "99px",
    fontFamily: font.sans,
    fontSize: { default: "1.0625rem", "@media (max-width: 759px)": "0.9rem" },
    fontWeight: 500,
    lineHeight: 1.3,
    color: "#fff",
    animationName: {
      default: stylex.keyframes({
        from: { translate: "0 -7px" },
        to: { translate: "0 7px" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "5.2s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationDirection: "alternate",
  },
  lit: (full: string, deep: string, since: string) => ({
    animationDelay: since,
    backgroundImage: `linear-gradient(150deg, ${full}, ${deep})`,
    boxShadow: `0 16px 34px -18px ${deep}`,
  }),
});

/** A few words at most hang there: more is a sentence. */
const longestWord = 26;

/** What Stephen marked in what they said, short enough to hang there: the last of it, each once. */
export const wordsMarked = (
  lines: InterviewProgress["lines"],
  most: number
): string[] => {
  const quotes = lines.flatMap(({ from, removed, marks }) =>
    from === "person" && removed !== true
      ? (marks ?? []).map(({ quote }) => quote.trim().replace(/[.,!?]+$/u, ""))
      : []
  );
  return [
    ...new Set(
      quotes.filter((quote) => quote !== "" && quote.length <= longestWord)
    ),
  ].slice(-most);
};

/** The card `word` was said about; any of them when none holds it. */
const cardOf = (word: string, at: number, cards: DeckCard[]): number => {
  const holds = cards.findIndex(({ said }) =>
    said.some((sentence) => sentence.includes(word))
  );
  return holds === -1 ? at % Math.max(1, cards.length) : holds;
};

/** Puts each of `words` where it hangs, or into its card once that is there. */
const hang = (
  words: HTMLElement[],
  span: Span,
  his: number,
  /** Whether the card of the word at a place is there. */
  there: (at: number) => boolean,
  dealing: boolean
): void => {
  for (const [at, word] of words.entries()) {
    const wide = word.offsetWidth;
    if (there(at)) {
      word.style.transform = `translate(${span.width / 2 - wide / 2}px, ${nowY(span) - 16}px) scale(0.7)`;
      word.style.opacity = "0";
      continue;
    }
    const { x, y } = wordSpot(span, at, words.length, wide, his);
    word.style.transform = `translate(${x}px, ${y}px)`;
    // On a phone the card takes the room they hang in.
    word.style.opacity = dealing && span.width < NARROW ? "0" : "1";
  }
};

/** Where the transcript stood, which they come out of. */
const comesFrom = (words: HTMLElement[], { width, height }: Span): void => {
  for (const [at, word] of words.entries()) {
    const down = 0.2 + (0.6 * at) / words.length;
    word.style.transform =
      width < NARROW
        ? `translate(${width / 2 - word.offsetWidth / 2}px, ${height * (0.6 + down / 3)}px)`
        : `translate(${width * 0.76}px, ${height * down}px)`;
    word.style.opacity = "0";
  }
};

export const DeckWords = ({
  words,
  cards,
  span,
  his,
}: {
  words: string[];
  cards: DeckCard[];
  span: Span;
  /** How large Stephen is there, in px. */
  his: number;
}) => {
  const room = useRef<HTMLDivElement>(null);
  const came = useRef(false);
  useLayoutEffect(() => {
    const all = [...(room.current?.children ?? [])].filter(
      (each) => each instanceof HTMLElement
    );
    if (all.length === 0) {
      return;
    }
    if (!came.current) {
      came.current = true;
      comesFrom(all, span);
      // Drawn there first, so they set out from it.
      room.current?.getBoundingClientRect();
    }
    hang(
      all,
      span,
      his,
      (at) => {
        const card = cards[cardOf(words[at] ?? "", at, cards)];
        return card !== undefined && card.place !== "waits";
      },
      cards.length > 0
    );
  }, [words, cards, span, his]);
  return (
    <div aria-hidden="true" ref={room} {...stylex.props(styles.all)}>
      {words.map((word, at) => {
        const card = cards[cardOf(word, at, cards)];
        const light =
          lights[card?.feels ?? (at % 2 === 0 ? "calm" : "curious")];
        return (
          <span
            key={word}
            {...stylex.props(
              styles.word,
              card !== undefined && card.place !== "waits" && styles.into
            )}
          >
            <span
              {...stylex.props(
                styles.pill,
                styles.lit(light[2], light[3], `${at * -1.1}s`)
              )}
            >
              {word}
            </span>
          </span>
        );
      })}
    </div>
  );
};

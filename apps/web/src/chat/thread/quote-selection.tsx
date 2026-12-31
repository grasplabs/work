import { Button } from "@grasp-os/ui/components/button";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { readingStyles } from "../reading.stylex.ts";

// Words picked in an answer, with a mouse, a finger or the keys, can be
// asked about: a small round button stands over them, as in ChatGPT and
// T3 Code, and puts them over the question in the box (chat/composer/quote.ts).
// Only words of one answer, never of the person's own question or a card. It
// goes with the selection, or once the picked words are scrolled out of
// the thread.

const appear = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
});

const styles = stylex.create({
  // As far down as a bar floats over the thread's top, if one does.
  bar: { position: "absolute", insetBlockStart: 0 },
  // Over the middle of the first line picked, in the thread's own box.
  at: (left: number, top: number) => ({
    position: "absolute",
    zIndex: 2,
    left: `${left}px`,
    top: `${top}px`,
    transform: "translate(-50%, 0)",
  }),
  raised: {
    display: "inline-flex",
    borderRadius: radius.full,
    backgroundColor: colors.card,
    // The one edge there is: the button on it draws none.
    boxShadow: `${size.borderStrong}, 0 ${space["1"]} ${space["4"]} ${colors.shadowColorSoft}`,
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: duration.ease,
  },
});

/** The button's height with the gap to the words, and half the most it is wide. */
const tall = 40;
const halfWide = 80;

interface Picked {
  text: string;
  left: number;
  top: number;
}

const answerWith = (node: Node): Element | null | undefined =>
  (node instanceof Element ? node : node.parentElement)?.closest(
    '[data-slot="message-response"]'
  );

const bare = (text: string): string => text.replaceAll(/\s/gu, "");

const words = new Intl.Segmenter(undefined, { granularity: "word" });

/** The word a pick's edge falls inside, cut there in two; nothing where it falls between words. */
const cutWord = (node: Node, at: number): { before: string; after: string } => {
  const text = node instanceof Text ? node.data : "";
  const word = words.segment(text).containing(at);
  return word?.isWordLike === true && word.index < at
    ? {
        before: text.slice(word.index, at),
        after: text.slice(at, word.index + word.segment.length),
      }
    : { before: "", after: "" };
};

/**
 * What is picked in one answer of `log`, and where its button stands in
 * `room`; none for anything else, nor for words that are out of sight: past
 * the log's end, or up behind a bar that floats over it as far as `ceiling`.
 */
const pickedIn = (
  log: Element,
  room: Element,
  ceiling: number
): Picked | undefined => {
  const selection = getSelection();
  if (
    selection === null ||
    selection.isCollapsed ||
    selection.rangeCount === 0
  ) {
    return undefined;
  }
  const range = selection.getRangeAt(0).cloneRange();
  const answer = answerWith(range.startContainer);
  const text = selection.toString().trim();
  if (answer === null || answer === undefined || !log.contains(answer)) {
    return undefined;
  }
  const past = !answer.contains(range.endContainer);
  if (past) {
    // Three presses on the last paragraph pick up to what comes after the
    // answer, and no word of it: anything more isn't of this answer alone.
    range.setEnd(answer, answer.childNodes.length);
  }
  if (
    bare(text).replaceAll(/[,.;:!?)]/gu, "") === "" ||
    (past && bare(range.toString()) !== bare(text))
  ) {
    return undefined;
  }
  const view = log.getBoundingClientRect();
  const lines = [...range.getClientRects()].filter(
    ({ width, bottom, top }) =>
      width > 0 && bottom > ceiling && top < view.bottom
  );
  const [first] = lines;
  const last = lines.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const around = room.getBoundingClientRect();
  // Over the first line; under the last where there is no room over it.
  const over = first.top - tall;
  const top = over >= ceiling ? over : last.bottom + tall / 5;
  const line = over >= ceiling ? first : last;
  const middle = line.left + line.width / 2;
  // Whole words, where the pick starts or ends inside one, and no mark
  // left at its start from the words before it.
  const { before } = cutWord(range.startContainer, range.startOffset);
  const { after } = cutWord(range.endContainer, range.endOffset);
  return {
    text: `${before}${text}${after}`.replace(/^[\s,.;:!?)]+/u, ""),
    left:
      Math.min(Math.max(middle, view.left + halfWide), view.right - halfWide) -
      around.left,
    top: Math.min(top, view.bottom - tall) - around.top,
  };
};

/** The button over words picked in an answer of the log `logId`: `onQuote` puts them over the question. */
export const QuoteSelection = ({
  logId,
  onQuote,
}: {
  logId: string;
  /** None: nothing offers to. */
  onQuote: ((text: string) => void) | undefined;
}) => {
  const spot = useRef<HTMLSpanElement>(null);
  const [picked, setPicked] = useState<Picked>();
  useEffect(() => {
    const log = document.querySelector(`#${CSS.escape(logId)}`);
    const bar = spot.current;
    const room = bar?.parentElement;
    if (log === null || bar === null || room === null || room === undefined) {
      return () => {
        // Nothing watched.
      };
    }
    let pressing = false;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const ceiling = bar.getBoundingClientRect().bottom;
        setPicked(pressing ? undefined : pickedIn(log, room, ceiling));
      });
    };
    const inButton = (event: Event) =>
      event.target instanceof Element &&
      event.target.closest('[data-slot="quote-selection"]') !== null;
    // Only once the person has picked: never while the words still change
    // under the pointer.
    const down = (event: Event) => {
      if (!inButton(event)) {
        pressing = true;
        read();
      }
    };
    const up = () => {
      pressing = false;
      read();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    document.addEventListener("selectionchange", read);
    log.addEventListener("scroll", read, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("selectionchange", read);
      log.removeEventListener("scroll", read);
    };
  }, [logId]);
  return (
    <>
      <span ref={spot} {...stylex.props(readingStyles.topRoom, styles.bar)} />
      {picked === undefined || onQuote === undefined ? null : (
        <div
          data-slot="quote-selection"
          {...stylex.props(styles.at(picked.left, picked.top))}
        >
          <span {...stylex.props(styles.raised)}>
            <Button
              onClick={() => {
                onQuote(picked.text);
                getSelection()?.removeAllRanges();
                setPicked(undefined);
              }}
              // The press keeps the words picked.
              onPointerDown={(event) => {
                event.preventDefault();
              }}
              size="sm"
              variant="ghost"
            >
              <Trans>Ask about this</Trans>
            </Button>
          </span>
        </div>
      )}
    </>
  );
};

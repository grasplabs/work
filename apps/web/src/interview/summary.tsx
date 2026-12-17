import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ground } from "./interview.stylex.ts";
import { agreeToSummary, useLoop } from "./loop.ts";
import { OrbPress } from "./orb.tsx";
import { useResearch } from "./research.tsx";
import { wordsOf } from "./spoken.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { introducesSummary } from "./summary-words.ts";
import { Title } from "./title.tsx";
import { surface } from "./tray-styles.ts";

// The one summary (the owner's ask, 2026-11-27): what Stephen says when he
// sums the conversation up, and nothing else. It takes the tray as an open
// notebook: at its start Stephen, its title and the promise that nothing is
// shared yet; beside it, where the transcript was, his notes on one sheet, a
// numbered point for each sentence, its words coming in as he says them. On
// a phone the sheet lies under the rest, a hairline between them. A first sentence that only says a
// summary follows is what the title says already: it isn't shown again. What
// he says around it (that he gathers his notes, and his question at the end)
// stays out: those are his words to them, not the summary. Once he asked,
// the answer stands in the tray's foot: yes, or something to change, which
// they then say or type to him as anything else, his notes still before them.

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

/** From this wide the notes lie beside what opens them. */
const open = "@media (min-width: 48rem)";
const low = "@container interview (max-height: 47.5rem)";
const orbSide = { default: "72px", [open]: "112px", [low]: "72px" };

const styles = stylex.create({
  book: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [open]: "minmax(0, 32fr) minmax(0, 68fr)",
    },
    gridTemplateRows: {
      // On a low phone what opens them gives way: never a summary with no note to read.
      default: "minmax(0, max-content) minmax(6rem, 1fr)",
      [open]: "minmax(0, 1fr)",
    },
    gap: space["2"],
    flexGrow: 1,
    minHeight: 0,
    overflowWrap: "anywhere",
  },
  // What opens the notes: it stands still while they scroll.
  intro: {
    position: "relative",
    display: "flex",
    flexDirection: { default: "row", [open]: "column" },
    alignItems: { default: "safe center", [open]: "flex-start" },
    justifyContent: { default: "flex-start", [open]: "safe center" },
    gap: { default: space["3"], [open]: space["4"], [low]: space["3"] },
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: space["4"], [open]: space["6"] },
    paddingBlock: {
      default: space["3"],
      [open]: space["6"],
      [low]: space["3"],
    },
  },
  // The sphere is narrower than its box: pulled out, its edge stands over the words' own.
  stephen: { width: orbSide, height: orbSide },
  him: {
    flexShrink: 0,
    marginInlineStart: { default: "-11px", [open]: "-17px", [low]: "-11px" },
  },
  // Top right beside Stephen, as on his stage; on a phone at the end of the row they stand in.
  clock: {
    position: { default: "static", [open]: "absolute" },
    alignSelf: { default: "flex-start", [open]: "auto" },
    insetBlockStart: space["5"],
    insetInlineEnd: space["5"],
  },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    minWidth: 0,
  },
  sheet: {
    borderBlockStartWidth: size.hairline,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    overflow: "hidden",
  },
  // The one thing that scrolls: the notes, with his answer to a change over them.
  notes: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: space["4"], [open]: space["6"] },
    paddingBlock: space["2"],
  },
  // More under the edge: the last lines fade out into it.
  more: {
    maskImage:
      "linear-gradient(to bottom, black calc(100% - 2.5rem), transparent)",
  },
  points: { margin: 0, padding: 0, listStyleType: "none" },
  point: {
    display: "grid",
    gridTemplateColumns: `${space["8"]} minmax(0, 1fr)`,
    alignItems: "baseline",
    paddingBlock: space["4"],
    borderColor: ground.edge,
    borderStyle: "solid",
    borderWidth: 0,
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    textWrap: "pretty",
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // It comes with its first word.
  pointUnseen: { opacity: 0 },
  number: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
    transitionProperty: { default: "color", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // The point he is on.
  numberNow: { color: colors.pine },
  word: {
    opacity: 1,
    filter: "blur(0)",
    transitionProperty: {
      default: "opacity, filter",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.mark,
    transitionTimingFunction: duration.ease,
  },
  unseen: { opacity: 0, filter: "blur(2px)" },
  // Over the first note as the notes stand under each other.
  update: {
    paddingBlock: space["4"],
    borderColor: ground.edge,
    borderStyle: "solid",
    borderWidth: 0,
    borderBlockEndWidth: size.hairline,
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
  const list = useRef<HTMLDivElement>(null);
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
    const element = list.current;
    if (seenRound.current !== round) {
      seenRound.current = round;
      follow.current = true;
      lastScrollTop.current = 0;
      lastTargetTop.current = 0;
      // Back at its top for each saying, not where it was scrolled.
      if (element !== null) {
        element.scrollTop = 0;
      }
    }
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

/** While they say what to change the conversation goes on: its minutes, and the way to pause it. */
interface WhileChanging {
  clock?: ReactNode;
  onPause?: (() => void) | undefined;
}

/** One of his notes as it stands now. */
interface Note {
  /** Where it starts in the summary: what it is told apart by. */
  start: number;
  /** He has begun it, or is done. */
  seen: boolean;
  /** He is saying it. */
  now: boolean;
  /** Its words: at rest plain, else each once he has said it. */
  words: ReactNode;
}

/** The summary as notes, as far as he has said it, and the scrolling that keeps up with him. */
const useNotes = (
  summary: SummaryState,
  saying: boolean,
  fromOffset: number
) => {
  const { line, asked, round } = summary;
  const { from, to } = summaryIn(line);
  const text = line.slice(from, to).trim();
  const reached = saying ? fromOffset - from : text.length;
  const { points } = summaryPoints(text);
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
  const notes = points.map(({ start, end }): Note => ({
    start,
    seen: start < reached,
    now: activeAt !== null && activeAt >= start && activeAt < end,
    words: saying
      ? words
          .filter((each) => each.start >= start && each.start < end)
          .map(({ word, start: at }) => (
            <span
              key={at}
              ref={at === activeAt ? activeWord : undefined}
              {...stylex.props(styles.word, at >= reached && styles.unseen)}
            >
              {word}
            </span>
          ))
      : text.slice(start, end).trim(),
  }));
  return { notes, list, more, onListScroll };
};

/** The title, and under it the promise; or, while they say what to change, what is heard of it. */
const SummaryWords = ({ heard }: { heard: ReactNode }) => {
  const { t } = useLingui();
  const research = useResearch();
  // Not a research interview's promise: its own notice says what becomes of it.
  const promise =
    research === null ? (
      <Text color="muted">
        {t`Nothing is shared until you’ve reviewed and approved it.`}
      </Text>
    ) : null;
  return (
    <>
      <Title id="interview-summary">{t`Here’s what I wrote down`}</Title>
      {heard ?? promise}
    </>
  );
};

const SummaryCards = ({
  summary,
  saying,
  fromOffset,
  heard,
  clock,
  onPause,
}: {
  summary: SummaryState;
  saying: boolean;
  fromOffset: number;
  /** What they say to change, as it is heard; null while they don't. */
  heard: ReactNode;
} & WhileChanging) => {
  const { t } = useLingui();
  const { notes, list, more, onListScroll } = useNotes(
    summary,
    saying,
    fromOffset
  );
  return (
    <section
      aria-labelledby="interview-summary"
      {...stylex.props(styles.book, fadeIn)}
    >
      <div data-stephen-room="" {...stylex.props(surface.block, styles.intro)}>
        <div {...stylex.props(styles.him)}>
          <OrbPress label={t`Pause`} onPress={onPause}>
            <StephenSpot
              id="summary"
              state={saying ? "speaking" : "idle"}
              step="talk"
              style={styles.stephen}
            />
          </OrbPress>
        </div>
        <div {...stylex.props(styles.words)}>
          <SummaryWords heard={heard} />
        </div>
        {clock === undefined ? null : (
          <div {...stylex.props(styles.clock)}>{clock}</div>
        )}
      </div>
      <div {...stylex.props(surface.block, styles.sheet)}>
        <div
          onScroll={onListScroll}
          ref={list}
          {...stylex.props(styles.notes, more && styles.more)}
        >
          {/* His answer to their change, first, where it is read before the summary it changes:
              he didn't say the whole summary again, and below it, it went unseen. */}
          <div aria-live="polite">
            {summary.update === null ? null : (
              <div {...stylex.props(styles.update, fadeIn)}>
                <Text color="default">{summary.update}</Text>
              </div>
            )}
          </div>
          {/* Heard while he says it, read once it rests. */}
          <ol aria-hidden={saying} {...stylex.props(styles.points)}>
            {notes.map(({ start, seen, now, words }, at) => (
              <li
                key={start}
                {...stylex.props(styles.point, !seen && styles.pointUnseen)}
              >
                <span
                  aria-hidden="true"
                  {...stylex.props(styles.number, now && styles.numberNow)}
                >
                  {String(at + 1).padStart(2, "0")}
                </span>
                <Text
                  as="span"
                  color={now || !saying ? "default" : "secondary"}
                >
                  {words}
                </Text>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
};

/** Whether he is saying `summary` now: its words come as he says them. */
const isSaying = (
  loop: ReturnType<typeof useLoop>,
  summary: SummaryState
): boolean => loop.line === summary.line && loop.doing === "speaking";

/** His summary, in the tray. */
export const SpokenSummary = ({
  heard,
  ...changing
}: { heard: ReactNode } & WhileChanging) => {
  const loop = useLoop();
  const { summary } = loop;
  return summary === null ? null : (
    <SummaryCards
      {...changing}
      fromOffset={loop.from}
      heard={heard}
      saying={isSaying(loop, summary)}
      summary={summary}
    />
  );
};

/** Their answer to it, once he asked: yes, or something to change. */
export const SummaryAnswer = ({ onChange }: { onChange: () => void }) => {
  const { t } = useLingui();
  const loop = useLoop();
  const { summary } = loop;
  if (summary === null || !summary.asked || isSaying(loop, summary)) {
    return null;
  }
  return (
    <>
      <Button
        onClick={() => {
          agreeToSummary();
        }}
        size="lg"
        status={summary.agreed ? "loading" : "idle"}
      >
        {t`Yes, that's right`}
      </Button>
      <Button
        disabled={summary.agreed}
        onClick={onChange}
        size="lg"
        variant="outline"
      >
        {t`Change something`}
      </Button>
    </>
  );
};

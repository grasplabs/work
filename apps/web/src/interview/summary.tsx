import { interviewLimits } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PencilIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ground } from "./interview.stylex.ts";
import {
  agreeToSummary,
  changeSummary,
  closeSummaryChange,
  editSummaryPoint,
  onSettleEdit,
  removeSummaryPoint,
  restoreSummaryPoint,
  typingNow,
  useLoop,
} from "./loop.ts";
import { OrbPress } from "./orb.tsx";
import { useResearch } from "./research.tsx";
import { wordsOf } from "./spoken.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { summaryIn, summaryPoints } from "./summary-points.ts";
import { Title } from "./title.tsx";
import { lineRow } from "./transcript-looks.stylex.ts";
import { surface } from "./tray-styles.ts";

// A numbered card for each sentence, its words coming in as he says them.
// A first sentence that only says a
// summary follows is what the title says already: it isn't shown again. What
// he says around it (that he gathers his notes, and his question at the end)
// stays out: those are his words to them, not the summary. Once he asked,
// each card is theirs: pressed, it is put right where it stands, and a small
// bin takes it out, both changing what he wrote down. The answer stands in
// the tray's foot all along: yes, or something to change, which they then say
// or type to him as anything else, his notes still before them.

/** Two columns once each card has room for a sentence. */
const open = "@media (min-width: 48rem)";
const low = "@container interview (max-height: 47.5rem)";
/** A screen without a resting pointer: a card's tools can't wait for one, so they stay, quietly. */
const touch = "@media not ((hover: hover) and (pointer: fine))";
const orbSide = { default: "72px", [open]: "88px", [low]: "72px" };

const styles = stylex.create({
  book: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, max-content) minmax(6rem, 1fr)",
    gap: space["2"],
    flexGrow: 1,
    minHeight: 0,
    overflowWrap: "anywhere",
  },
  // What opens the notes: it stands still while they scroll.
  intro: {
    position: "relative",
    display: "flex",
    alignItems: "safe center",
    gap: { default: space["3"], [open]: space["4"], [low]: space["3"] },
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: space["4"], [open]: space["6"] },
    paddingBlock: space["3"],
  },
  // The sphere is narrower than its box: pulled out, its edge stands over the words' own.
  stephen: { width: orbSide, height: orbSide },
  him: {
    flexShrink: 0,
    marginInlineStart: { default: "-11px", [open]: "-17px", [low]: "-11px" },
  },
  count: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    flexShrink: 0,
    fontVariantNumeric: "tabular-nums",
  },
  // Its word ends where the count over it does.
  undo: { marginInlineEnd: "-12px" },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    width: "100%",
    minWidth: 0,
  },
  // The one thing that scrolls: the notes, with his answer to a change over them.
  notes: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    paddingInline: { default: space["3"], [media.sm]: 0 },
  },
  above: { maskImage: "linear-gradient(to bottom, transparent, black 1.5rem)" },
  below: { maskImage: "linear-gradient(to top, transparent, black 1.5rem)" },
  both: {
    maskImage:
      "linear-gradient(to bottom, transparent, black 1.5rem, black calc(100% - 1.5rem), transparent)",
  },
  points: {
    display: "grid",
    minHeight: { default: 0, [open]: "100%" },
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [open]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  point: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlock: space["4"],
    paddingInline: space["5"],
    backgroundColor: ground.block,
    borderRadius: radius.lg,
    borderColor: ground.edge,
    borderStyle: "solid",
    borderWidth: size.hairline,
    textWrap: "pretty",
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // Being put right: the card's edge, the caret in it.
  writing: { boxShadow: `inset 0 0 0 1px ${colors.ring}` },
  // The press that opens a card, over the whole of it: unseen but for the keyboard's ring.
  open: {
    position: "absolute",
    inset: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.lg,
    backgroundColor: "transparent",
    cursor: "text",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
    outlineOffset: "-2px",
  },
  // At the card's end beside its number, outside the flow: nothing moves as they come or change.
  tools: {
    position: "absolute",
    insetBlockStart: "14px",
    insetInlineEnd: space["3"],
    display: "flex",
    alignItems: "center",
    gap: space["1"],
  },
  // Hidden till a pointer rests on the card or the keyboard reaches it; quiet on touch.
  quiet: {
    // Only the bin takes a press: the pencil is the card's own, under it.
    pointerEvents: "none",
    opacity: {
      default: 0,
      [touch]: 0.55,
      [stylex.when.ancestor(":hover", lineRow)]: 1,
      [stylex.when.ancestor(":focus-within", lineRow)]: 1,
    },
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
  },
  pencil: {
    display: "grid",
    placeItems: "center",
    width: "28px",
    height: "28px",
  },
  bin: { display: "flex", pointerEvents: "auto" },
  // The words typed where they stood, set as the card has them: no box, no ring.
  field: {
    display: "block",
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    resize: "none",
    outline: { default: "none", [media.forcedColors]: "1px solid CanvasText" },
    fieldSizing: "content",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    letterSpacing: font.trackingUi,
    color: colors.foreground,
    caretColor: colors.foreground,
    textWrap: "pretty",
    overflowWrap: "anywhere",
  },
  // Lines they started themselves stand.
  own: { whiteSpace: "pre-line" },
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
  updated,
  saying,
  asked,
  activeAt,
}: {
  round: number | null;
  /** This round is his answer to a change, over a summary that stands: they may be writing in it. */
  updated: boolean;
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
  const [above, setAbove] = useState(false);
  const [more, setMore] = useState(false);

  const measure = (): void => {
    const element = list.current;
    setAbove(element !== null && element.scrollTop > 4);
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
      if (top < lastScrollTop.current - 4 && top < lastTargetTop.current - 4) {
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
      // Nothing of his voice to follow yet, nor to finish scrolling down for.
      lastTargetTop.current = 0;
      // Back at its top for each saying, not where it was scrolled; it stays for his answer to a change.
      if (!updated) {
        follow.current = true;
        lastScrollTop.current = 0;
        if (element !== null) {
          element.scrollTop = 0;
        }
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
        Math.abs(clamped - lastTargetTop.current) <= 2 &&
        Math.abs(clamped - element.scrollTop) <= 2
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
      // A long left card can put the first line of its neighbour above the viewport.
      const margin = Math.max(0, (box.height - rect.height) / 2);
      const under = rect.top - (box.top + Math.min(32, margin));
      if (under < -4) {
        scrollToTop(element.scrollTop + under);
        return;
      }
      const over = rect.bottom - (box.bottom - Math.min(56, margin));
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
  }, [activeAt, asked, round, saying, updated]);

  const fade = [
    above && styles.above,
    more && styles.below,
    above && more && styles.both,
  ];
  return { list, activeWord, fade, onListScroll };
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

type LoopSummary = ReturnType<typeof useLoop>["summary"];
type SummaryState = NonNullable<LoopSummary>;

/** While they say what to change the conversation goes on: its minutes, and the way to pause it. */
interface WhileChanging {
  clock?: ReactNode;
  onPause?: (() => void) | undefined;
}

/** One of his notes as it stands now. */
interface Note {
  /** What it is told apart by. */
  id: string;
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
  const { line, points: standing, asked, round } = summary;
  const { from, to } = summaryIn(line);
  const text = line.slice(from, to).trim();
  const reached = saying ? fromOffset - from : text.length;
  const { points } = summaryPoints(text);
  const words = wordsOf(text);
  const activeAt = saying
    ? lastSpokenPointWord(words, points[0]?.start ?? text.length, reached)
    : null;
  const { list, activeWord, fade, onListScroll } = useSummaryScroll({
    round,
    updated: summary.update !== null,
    saying,
    asked,
    activeAt,
  });
  const said = points.map(({ start, end }): Note => ({
    id: `${round}-${start}`,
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
  // Once he has said it, as they stand on the page, put right or not.
  const notes =
    standing === null
      ? said
      : standing.map((point): Note => ({
          id: point.id,
          seen: true,
          now: false,
          words: point.text,
        }));
  return { notes, list, fade, onListScroll };
};

/** How a point's editor was closed: from the keyboard, the card takes the focus back. */
type Closed = "keyboard" | "pointer";

/**
 * A point open to put right in its own card: the words as they stand. Enter
 * keeps them, as does going elsewhere; Escape leaves them as they were.
 */
const PointEditor = ({
  id,
  number,
  text,
  onClose,
}: {
  id: string;
  number: number;
  text: string;
  onClose: (closed: Closed) => void;
}) => {
  const { t } = useLingui();
  const [words, setWords] = useState(text);
  // Closed once: as it goes, the field may still tell that it lost the focus.
  const closed = useRef(false);
  const close = (how: Closed, keep: boolean) => {
    if (closed.current) {
      return;
    }
    closed.current = true;
    if (keep) {
      editSummaryPoint(id, words);
    }
    onClose(how);
  };
  // Their yes to the summary, however it is pressed, is to what they were writing too.
  useEffect(() =>
    onSettleEdit(() => {
      close("pointer", true);
    })
  );
  return (
    <div
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          close("pointer", true);
        }
      }}
    >
      <textarea
        aria-label={t`Point ${number}`}
        autoFocus
        maxLength={interviewLimits.fact}
        onChange={(event) => {
          setWords(event.target.value);
          // He waits while they write, as he does for an answer.
          typingNow();
        }}
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            close("keyboard", false);
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            close("keyboard", true);
          }
        }}
        rows={1}
        value={words}
        {...stylex.props(styles.field)}
      />
      <span {...stylex.props(styles.tools)}>
        {[
          { keep: false, label: t`Cancel` },
          { keep: true, label: t`Save` },
        ].map(({ keep, label }) => (
          <Button
            key={label}
            onClick={(event) => {
              close(event.detail === 0 ? "keyboard" : "pointer", keep);
            }}
            // The field keeps the focus until the press itself: losing it would keep what Cancel leaves.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            size="xs"
            variant="ghost"
          >
            {label}
          </Button>
        ))}
      </span>
    </div>
  );
};

/** A point theirs to change: pressed anywhere, it opens where it stands; its bin takes it out. */
const OwnPoint = ({
  id,
  number,
  words,
  only,
  restored,
  onWriting,
  onRemoved,
}: {
  id: string;
  number: number;
  words: string;
  /** The last one left: it stays, so their yes is to something. */
  only: boolean;
  /** Just put back with Undo, which went as it was pressed: the card takes the focus. */
  restored: boolean;
  onWriting: (writing: boolean) => void;
  onRemoved: (how: Closed) => void;
}) => {
  const { t } = useLingui();
  const [state, setState] = useState<"resting" | "writing" | "back">(
    restored ? "back" : "resting"
  );
  if (state === "writing") {
    return (
      <PointEditor
        id={id}
        number={number}
        onClose={(how) => {
          setState(how === "keyboard" ? "back" : "resting");
          onWriting(false);
        }}
        text={words}
      />
    );
  }
  return (
    <>
      <Text as="span" color="default">
        {words}
      </Text>
      <button
        aria-label={t`Edit point ${number}`}
        autoFocus={state === "back"}
        onClick={() => {
          setState("writing");
          onWriting(true);
        }}
        type="button"
        {...stylex.props(styles.open)}
      />
      <span {...stylex.props(styles.tools, styles.quiet)}>
        <span aria-hidden="true" {...stylex.props(styles.pencil)}>
          <Icon icon={PencilIcon} />
        </span>
        <span {...stylex.props(styles.bin)}>
          <Button
            aria-label={t`Remove point ${number}`}
            disabled={only}
            focusableWhenDisabled
            onClick={(event) => {
              onRemoved(event.detail === 0 ? "keyboard" : "pointer");
              removeSummaryPoint(id);
              announce(t`Removed.`);
            }}
            size="icon-xs"
            tooltip={
              only ? t`Your summary needs at least one point.` : t`Remove`
            }
            variant="ghost"
          >
            <Icon icon={TrashIcon} />
          </Button>
        </span>
      </span>
    </>
  );
};

/** One of his notes on its card; `own` once it is theirs to change. */
const NoteCard = ({
  note: { id, seen, now, words },
  number,
  saying,
  own,
  only,
  restored,
  onRemoved,
}: {
  note: Note;
  number: number;
  saying: boolean;
  own: boolean;
  only: boolean;
  restored: boolean;
  onRemoved: (how: Closed) => void;
}) => {
  const [writing, setWriting] = useState(false);
  return (
    <li
      {...stylex.props(
        styles.point,
        lineRow,
        !seen && styles.pointUnseen,
        own && styles.own,
        own && writing && styles.writing
      )}
    >
      <span
        aria-hidden="true"
        {...stylex.props(styles.number, now && styles.numberNow)}
      >
        {String(number).padStart(2, "0")}
      </span>
      {own && typeof words === "string" ? (
        <OwnPoint
          id={id}
          number={number}
          only={only}
          onRemoved={onRemoved}
          onWriting={setWriting}
          restored={restored}
          words={words}
        />
      ) : (
        <Text as="span" color={now || !saying ? "default" : "secondary"}>
          {words}
        </Text>
      )}
    </li>
  );
};

const SummaryWords = () => {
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
      {promise}
    </>
  );
};

const SummaryCards = ({
  summary,
  saying,
  fromOffset,
  clock,
  onPause,
}: {
  summary: SummaryState;
  saying: boolean;
  fromOffset: number;
} & WhileChanging) => {
  const { t } = useLingui();
  const { notes, list, fade, onListScroll } = useNotes(
    summary,
    saying,
    fromOffset
  );
  const count = notes.length;
  // How the last point was taken out, and the one put back with Undo.
  const [removedBy, setRemovedBy] = useState<Closed>("pointer");
  const [restored, setRestored] = useState<string | null>(null);
  const { removed } = summary;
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
          <SummaryWords />
        </div>
        <div {...stylex.props(styles.count)}>
          {clock ?? (
            <Text size="sm" color="muted">
              {/* In `t`, so it follows a new language: the bare macro reads it outside React. */}
              {t`${plural(count, { one: `# point`, other: `# points` })}`}
            </Text>
          )}
          {removed === null || summary.agreed ? null : (
            <Button
              // The bin that was pressed is gone with its card: from the keyboard, they go on from here.
              autoFocus={removedBy === "keyboard"}
              key={removed.point.id}
              onClick={() => {
                setRestored(removed.point.id);
                restoreSummaryPoint();
              }}
              size="xs"
              style={styles.undo}
              variant="ghost"
            >
              {t`Undo`}
            </Button>
          )}
        </div>
      </div>
      <div
        onScroll={onListScroll}
        ref={list}
        {...stylex.props(styles.notes, fade)}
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
          {notes.map((note, at) => (
            <NoteCard
              key={note.id}
              note={note}
              number={at + 1}
              only={count === 1}
              onRemoved={setRemovedBy}
              restored={note.id === restored}
              own={summary.points !== null && !summary.agreed}
              saying={saying}
            />
          ))}
        </ol>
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
export const SpokenSummary = (changing: WhileChanging) => {
  const loop = useLoop();
  const { summary } = loop;
  return summary === null ? null : (
    <SummaryCards
      {...changing}
      fromOffset={loop.from}
      saying={isSaying(loop, summary)}
      summary={summary}
    />
  );
};

/**
 * Their answer to it, once he asked: yes, or something to change. While they
 * change something their yes stays there, beside the way back, so they can
 * always go on, whatever becomes of the conversation.
 */
export const SummaryAnswer = () => {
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
        onClick={summary.changing ? closeSummaryChange : changeSummary}
        size="lg"
        variant="outline"
      >
        {summary.changing ? t`Back` : t`Change something`}
      </Button>
    </>
  );
};

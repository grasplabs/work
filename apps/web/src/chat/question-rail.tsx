import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import {
  useMessageScroller,
  useMessageScrollerVisibility,
} from "@grasp-os/ui/components/message-scroller";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

// The questions of a long chat as a rail of short lines in the page's
// margin, as T3 Code has it: one line for each, the ones in view darker.
// Under the pointer (or the arrow keys) the lines round it reach out, and
// a small card says the question and how its answer begins; a press goes
// there. Only beside a chat on its own page, where the margin has the room
// (chat-page.tsx's container): never in the dock or on a phone.

/** A question and its answer, as far as the rail says them. */
export interface RailQuestion {
  /** The question's row. */
  id: string;
  /** Every row of it: in view while any is. */
  rows: readonly string[];
  words: string;
  /** Its answer, in Markdown. */
  answer: string;
}

/** Fewer questions than this need no way between them. */
const fewest = 3;
/** The most lines drawn: past it each stands for a few questions. */
const mostLines = 80;
/** How much of an answer the card reads: it shows three lines. */
const answerRead = 600;

/** The thread's fade at its top (chat-page.tsx), in pixels: a question gone to stands clear below it. */
const topFade = 64;

const apart = space["2"];

/** Half a card at its tallest: its padding, the question, and three lines of its answer. */
const halfCard = `(2 * ${space["4"]} + ${space["1"]} + 4 * ${font.textSmLine}) / 2`;

const styles = stylex.create({
  // Inside the log so wheeling over a tick still scrolls the messages.
  // Stick halfway up the view without adding to its scroll height.
  // As an aside it is never the row held in place when history loads.
  rail: {
    position: "sticky",
    insetBlockStart: "50%",
    height: 0,
    marginInlineStart: `calc((100% - 100cqi) / 2 + ${space["5"]})`,
    zIndex: 1,
    display: {
      default: "none",
      "@container chat-page (width >= 60rem)": "flex",
      [media.pointerCoarse]: "none",
    },
    alignItems: "center",
    pointerEvents: "none",
  },
  strip: {
    position: "relative",
    display: "block",
    boxSizing: "content-box",
    width: space["10"],
    maxHeight: `calc(100cqh - ${space["16"]} * 2)`,
    margin: 0,
    // Past the first and last lines too.
    paddingInline: 0,
    paddingBlock: space["2"],
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    cursor: "pointer",
    pointerEvents: "auto",
  },
  lines: { position: "relative", display: "block", height: "100%" },
  line: {
    position: "absolute",
    insetInlineStart: 0,
    width: space["6"],
    height: size.lineStrong,
    marginBlockStart: `calc(${size.lineStrong} / -2)`,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
    opacity: 0.3,
    transform: "scaleX(0.333)",
    transformOrigin: { default: "left", ":dir(rtl)": "right" },
    transitionProperty: {
      default: "transform, opacity",
      [media.reducedMotion]: "opacity",
    },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  inView: { opacity: 0.85 },
  second: { transform: "scaleX(0.45)" },
  next: { transform: "scaleX(0.667)" },
  pointed: { opacity: 1, transform: "none" },
  card: {
    position: "absolute",
    insetInlineStart: `calc(${space["6"]} + ${space["3"]})`,
    boxSizing: "border-box",
    width: "20rem",
    display: "grid",
    gap: space["1"],
    padding: space["4"],
    borderRadius: space["4"],
    backgroundColor: colors.popover,
    boxShadow: shadow.lg,
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    transform: "translateY(-50%)",
    pointerEvents: "none",
    transitionProperty: { default: "top", [media.reducedMotion]: "none" },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
    animationName: {
      default: stylex.keyframes({ from: { opacity: 0 } }),
      [media.reducedMotion]: "none",
    },
    animationDuration: duration.hover,
  },
  question: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: font.weightMedium,
  },
  answer: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 3,
    overflowWrap: "anywhere",
    color: colors.mutedForeground,
  },
});
const places = stylex.create({
  tall: (lines: number) => ({ height: `calc(${lines} * ${apart})` }),
  at: (share: string) => ({ top: share }),
  // By its line, but never up in the thread's fade: the lines stand halfway
  // up the view, so its top is half the view over their middle.
  cardAt: (share: string) => ({
    top: `max(${share}, 50% - 50cqh + ${space["16"]} + ${halfCard})`,
  }),
});

interface Node {
  type: string;
  value?: string;
  children?: readonly Node[];
}
/** The nodes whose parts run on as one text; the parts of any other stand a space apart. */
const inline = new Set([
  "paragraph",
  "heading",
  "emphasis",
  "strong",
  "delete",
  "link",
  "tableCell",
]);
/** A Markdown node's words, as one line. */
const wordsOf = ({ type, value, children }: Node): string =>
  children === undefined
    ? ((type === "html" ? undefined : value) ?? "")
    : children.map(wordsOf).join(inline.has(type) ? "" : " ");

/** How far down the rail the one at `index` of `count` stands. */
const shareOf = (index: number, count: number): string =>
  `${String(count < 2 ? 50 : (index / (count - 1)) * 100)}%`;

const styleAt = (distance: number | undefined) => {
  if (distance === undefined || distance > 2) {
    return null;
  }
  return [styles.pointed, styles.next, styles.second][distance];
};

const Rail = ({ questions }: { questions: readonly RailQuestion[] }) => {
  const { t } = useLingui();
  const { scrollToMessage } = useMessageScroller();
  const { visibleMessageIds } = useMessageScrollerVisibility();
  const [pointed, setPointed] = useState<number>();
  const last = questions.length - 1;
  const inView = questions.map(({ rows }) =>
    rows.some((row) => visibleMessageIds.includes(row))
  );
  const lines = Math.min(questions.length, mostLines);
  /** The line a question stands on. */
  const lineOf = (index: number) => Math.round((index / last) * (lines - 1));
  const at = pointed === undefined ? undefined : Math.min(pointed, last);
  const chosen = at === undefined ? undefined : questions[at];
  const pointedAt = (event: PointerEvent<HTMLElement>): number => {
    const strip = event.currentTarget.firstElementChild;
    const box = (strip ?? event.currentTarget).getBoundingClientRect();
    const share = (event.clientY - box.top) / Math.max(box.height, 1);
    return Math.round(Math.min(Math.max(share, 0), 1) * last);
  };
  const go = (to: RailQuestion | undefined) => {
    if (to !== undefined) {
      scrollToMessage(to.id, {
        align: "start",
        behavior: "smooth",
        scrollMargin: topFade,
      });
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const from = at ?? Math.max(inView.indexOf(true), 0);
    const to = {
      ArrowUp: from - 1,
      ArrowDown: from + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      setPointed(Math.min(Math.max(to, 0), last));
    } else if (event.key === "Escape" && at !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      setPointed(undefined);
    }
  };
  const question = chosen?.words ?? "";
  return (
    <div data-aside="" data-slot="question-rail" {...stylex.props(styles.rail)}>
      <button
        aria-label={
          chosen === undefined
            ? t({
                message: "Go to a question",
                comment:
                  "The rail of short lines beside a long chat, one for each question; the arrow keys go along them, and a press goes to the one chosen.",
              })
            : t({
                message: `Go to: ${question}`,
                comment:
                  "On the rail of questions beside a long chat, the one chosen now; {question} is its words.",
              })
        }
        onBlur={() => {
          setPointed(undefined);
        }}
        onClick={() => {
          go(chosen);
          // The card makes room for what it went to.
          setPointed(undefined);
        }}
        onKeyDown={onKeyDown}
        onPointerLeave={() => {
          setPointed(undefined);
        }}
        onPointerMove={(event) => {
          setPointed(pointedAt(event));
        }}
        type="button"
        {...stylex.props(styles.strip, places.tall(lines - 1), focusRing)}
      >
        <span aria-hidden="true" {...stylex.props(styles.lines)}>
          {Array.from({ length: lines }, (_, line) => (
            <span
              key={line}
              {...stylex.props(
                styles.line,
                places.at(shareOf(line, lines)),
                inView.some((seen, index) => seen && lineOf(index) === line) &&
                  styles.inView,
                styleAt(
                  at === undefined ? undefined : Math.abs(lineOf(at) - line)
                )
              )}
            />
          ))}
          {chosen === undefined || at === undefined ? null : (
            <span
              data-slot="question-rail-card"
              {...stylex.props(
                styles.card,
                places.cardAt(shareOf(lineOf(at), lines))
              )}
            >
              <span {...stylex.props(styles.question)}>{chosen.words}</span>
              {chosen.answer === "" ? null : (
                <span {...stylex.props(styles.answer)}>
                  {wordsOf(parseMarkdown(chosen.answer.slice(0, answerRead)))}
                </span>
              )}
            </span>
          )}
        </span>
      </button>
    </div>
  );
};

/** The rail of a chat's questions, once there are a few. Inside the thread's MessageScrollerProvider. */
export const QuestionRail = ({
  questions,
}: {
  questions: readonly RailQuestion[];
}) => (questions.length < fewest ? null : <Rail questions={questions} />);

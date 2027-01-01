import { Icon, ChevronDownIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { GraspMark } from "../../frame/grasp-mark.ts";
import { panelFoot } from "../../frame/panels/open-margin.stylex.ts";
import { SoulHead } from "../../souls/soul-head.tsx";
import { useLogUnder } from "../over-log.tsx";
import { lookOf } from "../thread/soul-line.tsx";
import type { ThreadSoul } from "../thread/soul-line.tsx";
import { TurningWords } from "../thread/working-words.tsx";

// The chat going on over an open document: a card at the foot of it, with
// the box to ask in, and over that one line, who it is with and what they do
// now. That line opens the thread between the two, and folds it again. The
// thread is laid out once, as high as it gets, and the card grows over it:
// nothing in it moves but the card's own edge. An answer that comes while
// the thread is folded shows its first words in that line until it is opened.

/** How much of the document's foot the folded card covers, with a step over it, in CSS pixels. */
export const talkCovers = 176;

/** How high the thread shows over the box: no higher than leaves the document its top. */
const TALK = `min(23.5rem, calc(var(--visual-viewport-height, 100dvh) - 18rem))`;
const EASE = duration.ease;

const comes = stylex.keyframes({ from: { opacity: 0 } });

const styles = stylex.create({
  card: {
    position: "absolute",
    zIndex: 3,
    insetInline: 0,
    insetBlockEnd: { default: "9px", [media.maxSm]: space["2"] },
    marginInline: "auto",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    width: `min(558px, 100% - 2 * ${space["2"]})`,
    borderRadius: "22px",
    overflow: "hidden",
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    fontFamily: font.sans,
    transitionProperty: "width, inset-block-end, border-radius, box-shadow",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: EASE,
  },
  cardOpen: {
    insetBlockEnd: { default: "5px", [media.maxSm]: space["2"] },
    width: `min(567px, 100% - 2 * ${space["2"]})`,
    borderRadius: "24px",
    boxShadow: shadow.lg,
  },
  folds: { transitionDuration: duration.leave },
  // The whole line opens and folds it.
  head: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    height: "42px",
    margin: 0,
    paddingBlock: 0,
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["3"],
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    outlineOffset: "-2px",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: size.messageText,
    lineHeight: size.messageTextLine,
    textAlign: "start",
    color: colors.mutedForeground,
    transitionProperty: "height, background-color",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: EASE,
  },
  headOpen: {
    height: "52px",
    color: colors.foreground,
    boxShadow: `inset 0 calc(-1 * ${size.hairline}) 0 ${colors.border}`,
  },
  who: { display: "flex", flexShrink: 0, color: colors.foreground },
  words: {
    display: "block",
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    animationName: comes,
    animationDuration: duration.mark,
    animationTimingFunction: EASE,
  },
  said: { color: colors.foreground },
  chevron: {
    [iconVars.size]: size.iconDefault,
    display: "flex",
    flexShrink: 0,
  },
  up: { rotate: "180deg" },
  // Between the line and the box: as high as the thread shows, over which the card grows.
  room: {
    flexShrink: 0,
    height: 0,
    transitionProperty: "height",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: EASE,
  },
  roomOpen: { height: TALK },
  // All under the line: the thread, which goes on behind the box, and the box.
  under: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    overflow: "hidden",
    [panelFoot.ground]: colors.card,
  },
  thread: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: 0,
    display: "flex",
    flexDirection: "column",
    transitionProperty: "opacity, visibility",
    transitionDuration: duration.mark,
    transitionTimingFunction: EASE,
  },
  high: (foot: number) => ({ height: `calc(${TALK} + ${foot}px)` }),
  // It is gone before the card has folded.
  away: {
    opacity: 0,
    visibility: "hidden",
    transitionDuration: duration.hover,
  },
  log: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  box: { position: "relative", zIndex: 1, pointerEvents: "none" },
});

/** What goes on in the chat now. */
export interface TalkNow {
  /** Who it is with: none for Grasp itself. */
  soul: ThreadSoul | undefined;
  /** What they do now, in words; none while they do nothing. */
  works: string | undefined;
  /** The chat's last answer, and how it starts. */
  said: { id: number; words: string } | undefined;
}

/** The line over the box: who the chat is with and what they do now, and the way to its thread. */
const Head = ({
  id,
  soul,
  works,
  answered,
  expanded,
  drawn,
  onExpanded,
}: Pick<TalkNow, "soul" | "works"> & {
  /** What it opens. */
  id: string;
  /** How the answer that came while the thread was folded starts. */
  answered: string | undefined;
  expanded: boolean;
  drawn: boolean;
  onExpanded: (expanded: boolean) => void;
}) => {
  const { t } = useLingui();
  const now = expanded ? undefined : (works ?? answered);
  const name = soul?.name ?? "Grasp";
  return (
    <button
      aria-controls={id}
      aria-expanded={expanded}
      aria-label={expanded ? t`Hide the chat` : t`Show the chat`}
      onClick={() => {
        onExpanded(!expanded);
      }}
      type="button"
      {...stylex.props(
        styles.head,
        focusRingInset,
        expanded ? styles.headOpen : drawn && styles.folds
      )}
    >
      <span {...stylex.props(styles.who)}>
        {soul === undefined ? (
          <Icon icon={GraspMark} />
        ) : (
          <SoulHead
            beside={works}
            look={lookOf(soul)}
            mood={works === undefined ? "watching" : "working"}
            size="sm"
          />
        )}
      </span>
      <span
        // What it does turns into the next by itself; anything else comes afresh.
        key={now === works ? String(now === undefined) : now}
        {...stylex.props(styles.words, now !== works && styles.said)}
      >
        {now !== undefined && now === works ? (
          <TurningWords words={now} />
        ) : (
          (now ?? name)
        )}
      </span>
      <span {...stylex.props(styles.chevron, !expanded && styles.up)}>
        <Icon icon={ChevronDownIcon} />
      </span>
    </button>
  );
};

/** How the newest answer starts, until the person has seen it: none as the document opens, nor once the thread showed it. */
const useUnseen = (
  said: TalkNow["said"],
  expanded: boolean
): string | undefined => {
  const [seen, setSeen] = useState(said?.id);
  if (expanded && seen !== said?.id) {
    setSeen(said?.id);
  }
  return seen === said?.id ? undefined : said?.words;
};

export const TalkOver = ({
  soul,
  works,
  said,
  expanded,
  onExpanded,
  box,
  thread,
}: TalkNow & {
  /** Whether its thread shows. */
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
  /** The box to ask in. */
  box: ReactNode;
  thread: ReactNode;
}) => {
  const { t } = useLingui();
  const id = useId();
  const foot = useRef<HTMLDivElement>(null);
  const { height, look } = useLogUnder(foot);
  // Its thread is drawn the first time it opens, and stays.
  const [drawn, setDrawn] = useState(expanded);
  if (expanded && !drawn) {
    setDrawn(true);
  }
  const answered = useUnseen(said, expanded);
  const folds = !expanded && drawn && styles.folds;
  return (
    <section
      aria-label={t`Chat about this document`}
      data-slot="talk-over"
      {...stylex.props(styles.card, expanded && styles.cardOpen, folds)}
    >
      <Head
        answered={answered}
        drawn={drawn}
        expanded={expanded}
        id={id}
        onExpanded={onExpanded}
        soul={soul}
        works={works}
      />
      <output {...stylex.props(visuallyHidden)}>{works ?? answered}</output>
      <div {...stylex.props(styles.under)}>
        <div
          id={id}
          inert={!expanded}
          {...stylex.props(
            styles.thread,
            styles.high(height),
            !expanded && styles.away
          )}
        >
          {drawn ? (
            <div {...stylex.props(styles.log, look)}>{thread}</div>
          ) : null}
        </div>
        <div
          {...stylex.props(styles.room, expanded && styles.roomOpen, folds)}
        />
        <div ref={foot} {...stylex.props(styles.box)}>
          {box}
        </div>
      </div>
    </section>
  );
};

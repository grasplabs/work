import { stephen } from "@grasp-os/souls/design";
import { Icon, ChevronDownIcon } from "@grasp-os/ui/lib/icons";
import { focusRingInset, visuallyHidden } from "@grasp-os/ui/lib/styles";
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
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { GraspMark } from "../../frame/grasp-mark.ts";
import { panelFoot } from "../../frame/panels/open-margin.stylex.ts";
import { SoulHead } from "../../souls/soul-head.tsx";
import { soulTint, tintOf } from "../chat-soul.ts";
import { useLogUnder } from "../over-log.tsx";
import { lookOf } from "../thread/soul-line.tsx";
import type { ThreadSoul } from "../thread/soul-line.tsx";
import { TurningWords } from "../thread/working-words.tsx";

// The chat going on over an open document: a card at the foot of it, with
// the box to ask in, and over that one line, who it is with and what they do
// now. That line opens the thread between the two, and folds it again. The
// thread is laid out once, as high as it gets, and the card grows over it:
// nothing in it moves but the card's own edge. An answer that comes while
// the thread is folded shows its first words in that line, and how many came,
// until it is opened. The box itself never moves: the card grows round it.

/** How much of the document's foot the folded card covers, with a step over it, in CSS pixels. */
export const talkCovers = 186;
/** How wide the folded card is at most, in CSS pixels. */
export const talkWide = 566;

/** How high the thread shows over the box: no higher than leaves the document its top. */
const TALK = `min(23.5rem, calc(var(--visual-viewport-height, 100dvh) - 18rem))`;
const EASE = duration.ease;
/** The card's own line, darker than that of the box in it: the two lie close together. */
const LINE = `0 0 0 ${size.hairline} color-mix(in oklab, ${colors.foreground} 8%, transparent)`;

const comes = stylex.keyframes({ from: { opacity: 0 } });
const counts = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.6)" },
});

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
    width: `min(${talkWide}px, 100% - 2 * ${space["2"]})`,
    borderRadius: "24px",
    overflow: "hidden",
    backgroundColor: colors.card,
    boxShadow: `${LINE}, ${shadow.sm}`,
    fontFamily: font.sans,
    transitionProperty: "width, inset-block-end, box-shadow",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: EASE,
  },
  cardOpen: {
    insetBlockEnd: { default: "5px", [media.maxSm]: space["2"] },
    width: `min(574px, 100% - 2 * ${space["2"]})`,
    boxShadow: `${LINE}, ${shadow.lg}`,
  },
  folds: {
    transitionDuration: {
      default: duration.leave,
      [media.reducedMotion]: "0s",
    },
  },
  // The whole line opens and folds it: a band within the card, as wide as the
  // box, which shows under the pointer.
  head: {
    "--talk-band": {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    position: "relative",
    isolation: "isolate",
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    height: "48px",
    margin: 0,
    paddingBlock: 0,
    // Its face stands over the box's first button, its arrow over the last.
    paddingInlineStart: "18px",
    paddingInlineEnd: space["5"],
    borderWidth: 0,
    backgroundColor: "transparent",
    outlineOffset: "-2px",
    "::before": {
      content: '""',
      position: "absolute",
      zIndex: -1,
      // As far from the card's edge as from the box, and as round as that.
      inset: space["2"],
      borderRadius: "16px",
      backgroundColor: "var(--talk-band)",
      transitionProperty: "background-color",
      transitionDuration: duration.hover,
      transitionTimingFunction: EASE,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: size.messageText,
    lineHeight: size.messageTextLine,
    textAlign: "start",
    color: colors.mutedForeground,
    transitionProperty: "height, padding-inline",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: EASE,
  },
  headOpen: {
    height: "52px",
    // Its face and arrow stay where they were: the open card is 4px wider on each side.
    paddingInlineStart: "22px",
    paddingInlineEnd: space["6"],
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
  count: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    minWidth: "18px",
    height: "18px",
    marginInlineEnd: `calc(-1 * ${space["1"]})`,
    paddingInline: "5px",
    borderRadius: radius.full,
    backgroundColor: "light-dark(oklch(0.56 0.2 257), oklch(0.72 0.14 255))",
    fontSize: "11px",
    fontWeight: 600,
    fontVariantNumeric: "proportional-nums",
    lineHeight: 1,
    // Its figure stands in the middle, not its line.
    textBox: "trim-both cap alphabetic",
    color: colors.card,
    animationName: { default: counts, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: EASE,
  },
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
    // The card is on its way up before its words come.
    transitionDelay: "60ms",
    transitionTimingFunction: EASE,
  },
  high: (foot: number) => ({ height: `calc(${TALK} + ${foot}px)` }),
  // It is gone before the card has folded.
  away: {
    opacity: 0,
    visibility: "hidden",
    transitionDuration: duration.hover,
    transitionDelay: "0ms",
  },
  log: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  box: {
    position: "relative",
    zIndex: 1,
    pointerEvents: "none",
    transitionProperty: "padding",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: EASE,
  },
  // What the open card is wider and lower, so the box stays where it is.
  boxOpen: {
    paddingInline: { default: "4px", [media.maxSm]: 0 },
    paddingBlockEnd: { default: "4px", [media.maxSm]: 0 },
  },
});

/** What goes on in the chat now. */
export interface TalkNow {
  /** The Soul it is with, once read. */
  soul: ThreadSoul | undefined;
  /** Whether it is with a Soul, known before `soul` is read: else it is with Grasp itself. */
  withSoul: boolean;
  /** What they do now, in words; none while they do nothing. */
  works: string | undefined;
  /** The chat's answers, and how the last of them starts. */
  said: { ids: readonly number[]; words: string };
}

/** Whose chat it is, by their face: none while the Soul is still being read. */
const Who = ({ soul, withSoul, works }: Omit<TalkNow, "said">) => (
  <span {...stylex.props(styles.who)}>
    {soul === undefined && !withSoul ? <Icon icon={GraspMark} /> : null}
    {soul === undefined ? null : (
      <SoulHead
        beside={works}
        look={lookOf(soul)}
        mood={works === undefined ? "watching" : "working"}
        size="xs"
      />
    )}
  </span>
);

/** The line over the box: who the chat is with and what they do now, and the way to its thread. */
const Head = ({
  ref,
  id,
  soul,
  withSoul,
  works,
  answered,
  unseen,
  expanded,
  drawn,
  onExpanded,
}: Pick<TalkNow, "soul" | "withSoul" | "works"> & {
  ref: RefObject<HTMLButtonElement | null>;
  /** What it opens. */
  id: string;
  /** How the answer that came while the thread was folded starts. */
  answered: string | undefined;
  /** How many came. */
  unseen: number;
  expanded: boolean;
  drawn: boolean;
  onExpanded: (expanded: boolean) => void;
}) => {
  const { t } = useLingui();
  const now = expanded ? undefined : (works ?? answered);
  // A Soul that is still being read is never shown as Grasp.
  const name = soul?.name ?? (withSoul ? "" : "Grasp");
  const shows =
    unseen === 0
      ? t`Show the chat`
      : t`Show the chat, ${plural(unseen, {
          one: "# new answer",
          other: "# new answers",
        })}`;
  return (
    <button
      ref={ref}
      aria-controls={id}
      aria-expanded={expanded}
      aria-label={expanded ? t`Hide the chat` : shows}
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
      <Who soul={soul} withSoul={withSoul} works={works} />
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
      {unseen === 0 ? null : (
        <span data-slot="talk-over-count" {...stylex.props(styles.count)}>
          {unseen}
        </span>
      )}
      <span {...stylex.props(styles.chevron, !expanded && styles.up)}>
        <Icon icon={ChevronDownIcon} />
      </span>
    </button>
  );
};

/** The card stands outside the chat's own page: whom it is with colours it here too. */
const tintFor = (soul: ThreadSoul) => {
  const look = lookOf(soul);
  return look === "stephen" ? tintOf(stephen) : soulTint(look);
};

/** How many answers came that the person hasn't seen: none as the document opens, nor once the thread showed them. */
const useUnseen = ({ ids }: TalkNow["said"], expanded: boolean): number => {
  const newest = ids.at(-1) ?? 0;
  const [seen, setSeen] = useState(newest);
  if (expanded && seen !== newest) {
    setSeen(newest);
  }
  return expanded ? 0 : ids.filter((id) => id > seen).length;
};

export const TalkOver = ({
  soul,
  withSoul,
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
  const head = useRef<HTMLButtonElement>(null);
  const under = useRef<HTMLDivElement>(null);
  // Folded with the focus in the thread, by Escape: it would fall back to the
  // page, where the next Escape closes nothing.
  useLayoutEffect(() => {
    if (!expanded && under.current?.contains(document.activeElement) === true) {
      head.current?.focus();
    }
  }, [expanded]);
  const { height, look } = useLogUnder(foot);
  // Its thread is drawn the first time it opens, and stays.
  const [drawn, setDrawn] = useState(expanded);
  if (expanded && !drawn) {
    setDrawn(true);
  }
  const unseen = useUnseen(said, expanded);
  const answered = unseen === 0 ? undefined : said.words;
  const folds = !expanded && drawn && styles.folds;
  return (
    <section
      aria-label={t`Chat about this document`}
      data-slot="talk-over"
      {...stylex.props(
        styles.card,
        expanded && styles.cardOpen,
        folds,
        soul !== undefined && tintFor(soul)
      )}
    >
      <Head
        answered={answered}
        drawn={drawn}
        expanded={expanded}
        id={id}
        onExpanded={onExpanded}
        ref={head}
        soul={soul}
        unseen={unseen}
        withSoul={withSoul}
        works={works}
      />
      <output {...stylex.props(visuallyHidden)}>{works ?? answered}</output>
      <div {...stylex.props(styles.under)}>
        <div
          id={id}
          inert={!expanded}
          ref={under}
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
        <div
          ref={foot}
          {...stylex.props(styles.box, expanded && styles.boxOpen, folds)}
        >
          {box}
        </div>
      </div>
    </section>
  );
};

import {
  colors,
  duration,
  font,
  media,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useGliding } from "./gliding.ts";

// The one card of the chat's thread: a change to approve, an email to
// send, a connection or packages to allow, a plan. White, very round, with
// a soft lift; its head a mark in a disc and what it is, its answers at
// its foot. It changes in place: its height glides as what it shows does.

const arrive = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["2"]})` },
  to: { opacity: 1, transform: "none" },
});
const appear = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

const styles = stylex.create({
  card: {
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    borderRadius: space["6"],
    backgroundColor: colors.card,
    boxShadow: shadow.md,
    color: colors.foreground,
    fontFamily: font.sans,
    animationName: { default: arrive, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  narrow: { maxWidth: size.confirmationWidth },
  // Its parts one under another, each across its whole width; new ones come
  // into view where they stand.
  inside: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["4"],
    paddingInline: space["5"],
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  insideRow: { paddingBlock: space["3"] },
  // Its answers: the no and what else there is at the start, the yes at
  // the end, on every line the foot wraps to.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
  // Its words start where the card's do: a quiet button has no edge to see.
  footStart: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    marginInlineStart: `calc(-1 * ${space["3"]})`,
    marginInlineEnd: "auto",
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    margin: 0,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  headWords: { minWidth: 0 },
  headEnd: { display: "flex", flexShrink: 0, marginInlineStart: "auto" },
  disc: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: "50%",
    backgroundColor: colors.infoSubtle,
    color: colors.info,
  },
});

/**
 * The card. `shows`: what it shows now, in a word that changes when that
 * does (waiting, approved, its details open): its height then glides to
 * the new one. `label`: what it is to a screen reader, where its words
 * don't make it a group by themselves. `row`: one line of it alone (a
 * change already decided), so less room above and below.
 */
export const ChatCard = ({
  shows = "",
  label,
  narrow = false,
  row = false,
  children,
}: {
  shows?: string;
  label?: string;
  narrow?: boolean;
  row?: boolean;
  children: ReactNode;
}) => {
  const card = useGliding<HTMLDivElement>(shows, "height");
  return (
    <div
      data-slot="chat-card"
      ref={card}
      {...(label === undefined ? {} : { role: "group", "aria-label": label })}
      {...stylex.props(styles.card, narrow && styles.narrow)}
    >
      <div
        // A new one for each thing it is: fades in, its details opening don't.
        key={row ? "row" : "whole"}
        {...stylex.props(styles.inside, row && styles.insideRow)}
      >
        {children}
      </div>
    </div>
  );
};

/** The disc a card's mark stands in, where it isn't a company's own logo. */
export const CardDisc = ({ children }: { children: ReactNode }) => (
  <span aria-hidden="true" {...stylex.props(styles.disc)}>
    {children}
  </span>
);

/** The card's head: its mark, what it is, and what stands at its end. */
export const CardHead = ({
  mark,
  children,
  end,
}: {
  mark: ReactNode;
  children: ReactNode;
  end?: ReactNode;
}) => (
  <div {...stylex.props(styles.head)}>
    {mark}
    <span {...stylex.props(styles.headWords)}>{children}</span>
    {end === undefined ? null : (
      <span {...stylex.props(styles.headEnd)}>{end}</span>
    )}
  </div>
);

/** The card's answers: `start` quiet at the start, the yes at the end. */
export const CardFoot = ({
  start,
  children,
}: {
  start: ReactNode;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.foot)}>
    <div {...stylex.props(styles.footStart)}>{start}</div>
    {children}
  </div>
);

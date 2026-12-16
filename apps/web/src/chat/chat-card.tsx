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
// send, a connection or packages to allow, a plan. White, very round, one
// hairline round it; its head a mark and what it is, its answers at its
// foot. It changes in place: its height glides as what it shows does.

const arrive = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["2"]})` },
  to: { opacity: 1, transform: "none" },
});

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
    boxShadow: shadow.sm,
    color: colors.foreground,
    fontFamily: font.sans,
    animationName: { default: arrive, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  narrow: { maxWidth: size.confirmationWidth },
  // Its parts one under another, each across its whole width.
  inside: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    minWidth: 0,
    padding: space["4"],
  },
  // Its answers: the yes first, the no and what else there is at the end.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
  // Its words end where the card's do: a quiet button has no edge to see.
  footEnd: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["2"]})`,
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
  disc: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: "50%",
    backgroundColor: colors.accent,
    color: colors.mutedForeground,
  },
});

/** The card's own frame, with nothing in it but `children`. */
export const CardShell = ({
  label,
  narrow = false,
  ref,
  children,
}: {
  /** What it is to a screen reader, where its words don't make it a group by themselves. */
  label?: string;
  narrow?: boolean;
  ref?: React.Ref<HTMLDivElement>;
  children: ReactNode;
}) => (
  <div
    data-slot="chat-card"
    ref={ref}
    {...(label === undefined ? {} : { role: "group", "aria-label": label })}
    {...stylex.props(styles.card, narrow && styles.narrow)}
  >
    {children}
  </div>
);

/**
 * The card. `shows`: what it shows now, in a word that changes when that
 * does (waits, made): its height then glides to the new one.
 */
export const ChatCard = ({
  shows = "",
  label,
  region = false,
  narrow = false,
  children,
}: {
  shows?: string;
  label: string;
  /** A plan stands on its own. Requests are grouped within a named section. */
  region?: boolean;
  narrow?: boolean;
  children: ReactNode;
}) => {
  const card = useGliding<HTMLDivElement>(shows, "height");
  return (
    <CardShell {...(region ? {} : { label })} narrow={narrow} ref={card}>
      {region ? (
        <section aria-label={label} {...stylex.props(styles.inside)}>
          {children}
        </section>
      ) : (
        <div {...stylex.props(styles.inside)}>{children}</div>
      )}
    </CardShell>
  );
};

/** The disc a card's mark stands in, where it isn't a company's own logo. */
export const CardDisc = ({ children }: { children: ReactNode }) => (
  <span aria-hidden="true" {...stylex.props(styles.disc)}>
    {children}
  </span>
);

/** The card's head: its mark, and what it is. */
export const CardHead = ({
  mark,
  children,
}: {
  mark: ReactNode;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.head)}>
    {mark}
    <span {...stylex.props(styles.headWords)}>{children}</span>
  </div>
);

/** The card's answers: the yes first, `end` quiet at the end. */
export const CardFoot = ({
  end,
  children,
}: {
  end?: ReactNode;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.foot)}>
    {children}
    {end === undefined ? null : (
      <div {...stylex.props(styles.footEnd)}>{end}</div>
    )}
  </div>
);

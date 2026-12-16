import { Card } from "@grasp-os/ui/components/card";
import {
  colors,
  duration,
  font,
  media,
  shadow,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

// A held call uses the full width of the shell for its expandable header.
// Other approvals share the same inset for their header, content and actions.

const arrive = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["2"]})` },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  card: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: size.confirmationWidth,
    minWidth: 0,
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    color: colors.foreground,
    fontFamily: font.sans,
    animationName: { default: arrive, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  raised: {
    borderWidth: size.hairline,
    borderColor: colors.border,
    boxShadow: shadow.md,
  },
  folded: { borderRadius: radius.full },
  // Its parts one under another, each across its whole width.
  inside: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["2"],
    minWidth: 0,
    padding: space["4"],
    containerType: "inline-size",
  },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
  tools: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    marginInlineEnd: "auto",
  },
  answers: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["1"],
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  headWords: { minWidth: 0 },
  disc: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarXs,
    height: size.avatarXs,
    color: colors.mutedForeground,
  },
});

/** The card's own frame, with nothing in it but `children`. */
export const CardShell = ({
  folded,
  label,
  children,
}: {
  /** What it is to a screen reader, where its words don't make it a group by themselves. */
  label?: string;
  folded?: boolean;
  children: ReactNode;
}) => (
  <div
    data-slot="chat-card"
    {...(label === undefined ? {} : { role: "group", "aria-label": label })}
    {...stylex.props(
      styles.card,
      folded === true && styles.folded,
      folded === false && styles.raised
    )}
  >
    {children}
  </div>
);

export const ChatCard = ({
  label,
  region = false,
  ref,
  children,
}: {
  label: string;
  /** A plan stands on its own. Requests are grouped within a named section. */
  region?: boolean;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}) =>
  region ? (
    <Card asChild size="sm">
      <section ref={ref} aria-label={label}>
        {children}
      </section>
    </Card>
  ) : (
    <CardShell label={label}>
      <div {...stylex.props(styles.inside)}>{children}</div>
    </CardShell>
  );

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

/** Tools stay at the start. The choice stays together at the end, even on a narrow card. */
export const CardFoot = ({
  tools,
  children,
}: {
  tools?: ReactNode;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.foot)}>
    {tools === undefined ? null : (
      <div {...stylex.props(styles.tools)}>{tools}</div>
    )}
    <div {...stylex.props(styles.answers)}>{children}</div>
  </div>
);

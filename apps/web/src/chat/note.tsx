import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

const arrive = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const styles = stylex.create({
  // One line of words in a soft round pill, its action at the end; longer
  // words wrap inside it, its corner kept.
  note: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    pointerEvents: "auto",
    display: "inline-flex",
    alignItems: "center",
    boxSizing: "border-box",
    gap: space["2"],
    maxWidth: "100%",
    minWidth: 0,
    justifySelf: "start",
    alignSelf: "flex-start",
    minHeight: size.controlLg,
    paddingBlock: `calc(${space["1"]} + ${space["1"]} / 2)`,
    paddingInlineStart: space["4"],
    paddingInlineEnd: {
      default: space["4"],
      ":has([data-slot='note-action'])": `calc(${space["1"]} + ${space["1"]} / 2)`,
    },
    borderRadius: `calc(${size.controlLg} / 2)`,
    backgroundColor: colors.accent,
    color: colors.bodyForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    animationName: { default: arrive, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  // In the middle, with nothing behind it.
  quiet: {
    display: "flex",
    width: "fit-content",
    minHeight: 0,
    marginInline: "auto",
    justifySelf: "center",
    alignSelf: "center",
    paddingBlock: 0,
    backgroundColor: "transparent",
    color: colors.mutedForeground,
    textAlign: "center",
  },
  icon: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  problem: { color: colors.destructive },
  // A step of its own above and below, so several lines stay clear of the round ends.
  words: {
    minWidth: 0,
    margin: 0,
    marginBlock: space["1"],
    overflowWrap: "anywhere",
  },
  action: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["1"],
    marginInlineStart: space["1"],
  },
});

/**
 * How something in the chat stands, said once where it happened: a small
 * mark, a line of plain words and the way on beside them, in one soft
 * round pill. Every ending that isn't an answer looks like this: stopped,
 * cut off, refused, not sent. `problem`: something went wrong, so it is
 * said at once to a screen reader, and its mark alone takes the colour.
 * `quiet`: something was done that went as it should, so it stands in the
 * middle between the bubbles as one small line.
 */
export const ChatNote = ({
  icon,
  problem = false,
  quiet = false,
  action,
  children,
}: {
  icon: IconData;
  problem?: boolean;
  quiet?: boolean;
  /** The way on: a small round button. */
  action?: ReactNode;
  children: ReactNode;
}) => (
  <div
    data-slot="chat-note"
    {...stylex.props(styles.note, quiet && styles.quiet)}
  >
    <span
      aria-hidden="true"
      {...stylex.props(styles.icon, problem && styles.problem)}
    >
      <Icon icon={icon} />
    </span>
    <p {...(problem ? { role: "alert" } : {})} {...stylex.props(styles.words)}>
      {children}
    </p>
    {action === undefined || action === null ? null : (
      <span data-slot="note-action" {...stylex.props(styles.action)}>
        {action}
      </span>
    )}
  </div>
);

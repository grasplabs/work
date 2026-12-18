import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { hueVars } from "./character.stylex.ts";

// What the parts of `/agents-look` share. The grounds and edges of what is
// decided in are Home's own (home/home-mail-styles.ts).

export const look = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  wrap: { flexWrap: "wrap" },
  stack: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  /** An icon before words, as small and as quiet as they are. */
  quietIcon: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  /** One line of words, cut where its room ends. */
  line: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  /** Something whole that can be pressed, with no look of its own. */
  press: {
    boxSizing: "border-box",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    fontFamily: font.sans,
    textAlign: "start",
    color: colors.foreground,
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  /** A soft light under the pointer, on what can be pressed. */
  lights: {
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color, box-shadow, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  /** It gives a little under a press. */
  gives: {
    transform: { default: null, ":active": "scale(0.98)" },
  },
  small: { fontSize: font.textSm, lineHeight: font.textSmLine },
  tiny: { fontSize: font.textXs, lineHeight: font.textXsLine },
  muted: { color: colors.mutedForeground },
  medium: { fontWeight: font.weightMedium },
  /** A dot in a teammate's colour. */
  dot: {
    flexShrink: 0,
    width: space["2"],
    height: space["2"],
    borderRadius: radius.circle,
    backgroundColor: {
      default: hueVars.body,
      [media.forcedColors]: "Highlight",
    },
  },
  /** Words in a reply that rest on something Grasp can point at. */
  mark: {
    color: "inherit",
    borderRadius: radius.xs,
    boxDecorationBreak: "clone",
    textDecorationLine: { default: "none", [media.forcedColors]: "underline" },
  },
  /** The ground of what rests on the Brain, on the calendar, and on a channel. */
  brain: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 28%, transparent)`,
  },
  calendar: { backgroundColor: colors.infoSubtle },
  channel: { backgroundColor: colors.accent },
});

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

// Home's left column under the greeting: "Look again" in the sentence's
// words, the list's rows, and the quiet pills under it (Show all, what
// waits for later, Tune Home), one shape for all three.

export const listStyles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // A row's title: muted at rest, full strength under the pointer or chosen.
  rowTitle: {
    textWrap: "pretty",
    fontWeight: font.weightNormal,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":hover")]: colors.foreground,
    },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  rowChosen: { color: colors.foreground },
  struck: {
    textDecorationLine: "line-through",
    color: colors.mutedForeground,
  },
  // The done row's check where its logo was, in a square the tile's size.
  tick: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.avatarSm,
    height: size.avatarSm,
  },
  // "Look again", a button in the sentence's words: no box of its own.
  again: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    font: "inherit",
    backgroundColor: "transparent",
    cursor: { default: "pointer", ":is([aria-disabled=true])": "progress" },
  },
  // Under the list, on one row and under its logos (Damsko's Item, `sm`).
  listFoot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["2"],
    paddingInlineStart: space["4"],
  },
  // Show all, what waits for later and Tune Home: one quiet pill.
  pill: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    height: size.badgeLabelHeight,
    margin: 0,
    paddingInline: space.badgeLabelPadding,
    borderWidth: 0,
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
      ":is([aria-expanded=true])": colors.foreground,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
      ":is([aria-expanded=true])": colors.muted,
    },
    boxShadow: size.borderStrong,
    cursor: "pointer",
    transitionProperty: "color, background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  laterList: { marginBlockStart: space["2"] },
  chevron: {
    display: "inline-flex",
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.easeInOut,
  },
  turned: { transform: "rotate(180deg)" },
  failure: {
    margin: 0,
    marginBlockStart: space["2"],
    paddingInlineStart: space["4"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

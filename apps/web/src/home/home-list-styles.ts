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

// Home's left column under the greeting: the list's rows, and the quiet
// pills under it (Show all, what waits for later), one shape for both.

export const listStyles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // The outer list reaches past the column by a row's inset (Damsko's
  // Item, `sm`) on both sides, so each row's tile stands on the greeting's
  // line and its light under the pointer reaches out evenly. Only the
  // outer list: the rows folded under Show all sit in it already.
  listOutset: { marginInline: `calc(-1 * ${space["4"]})` },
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
  // The row's chevron, as Damsko's Item draws it (its glyph's end on the
  // row's inset), shown only while the row is under the pointer or holds
  // focus.
  rowChevron: {
    display: "flex",
    flexShrink: 0,
    marginInlineEnd: `calc(${size.iconSm} * -9 / 24)`,
    color: colors.mutedForeground,
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-within")]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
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
  // Under the list, on one row, on the greeting's line as the rows' logos.
  listFoot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["2"],
  },
  // Show all and what waits for later: one quiet pill.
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
  // "Look again", a button in the sentence's words: no box of its own.
  again: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    font: "inherit",
    backgroundColor: "transparent",
    cursor: { default: "pointer", ":is([aria-disabled=true])": "progress" },
  },
  againOff: {
    cursor: "not-allowed",
    opacity: 0.6,
  },
  failure: {
    margin: 0,
    marginBlockStart: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
});

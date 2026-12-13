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

// Home's left column under the greeting: the quiet pill of what waits
// for later, and its list.

export const listStyles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  // The list reaches past the column by a row's inset (Damsko's Item,
  // `sm`) on both sides, so each row's tile stands on the greeting's line
  // and its light under the pointer reaches out evenly.
  listOutset: { marginInline: `calc(-1 * ${space["4"]})` },
  // The pill's row, on the greeting's line.
  listFoot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["2"],
  },
  // What waits for later: one quiet pill.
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
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
});

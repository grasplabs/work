import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// What the parts of `/agents-look` share beyond Home's own grounds and edges
// (home/home-mail-styles.ts), which every tray here is made of.

export const look = stylex.create({
  /** What is read on the tray itself stands on its blocks' edge. */
  onTray: { paddingInline: `calc(${size.hairline} + ${space["4"]})` },
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  /** A hairline between two rows of a block. */
  between: {
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  /** A row of a block: its words, and what stands at its end. */
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["3"],
  },
  /** On a phone what stands at the end goes under the words. */
  wraps: { flexWrap: { default: "nowrap", [media.maxSm]: "wrap" } },
  words: {
    flexGrow: 1,
    flexBasis: { default: 0, [media.maxSm]: "14rem" },
    minWidth: 0,
  },
  /** An icon before words, as small and as quiet as they are. */
  quietIcon: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  pills: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    display: "flex",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space["2"],
    minWidth: 0,
  },
  pad: { paddingBlock: space["4"] },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  /** Words in a reply that rest on something Grasp can point at. */
  mark: {
    color: "inherit",
    borderRadius: radius.xs,
    boxDecorationBreak: "clone",
    textDecorationLine: { default: "none", [media.forcedColors]: "underline" },
  },
  /** The ground of what rests on the Brain, and of what rests on the calendar. */
  brain: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 28%, transparent)`,
  },
  calendar: { backgroundColor: colors.infoSubtle },
  /** A whole row that opens what is under it. */
  press: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["3"],
    borderWidth: 0,
    borderRadius: `calc(${radius.lg} - ${size.hairline})`,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    textAlign: "start",
    color: colors.foreground,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    cursor: "pointer",
  },
});

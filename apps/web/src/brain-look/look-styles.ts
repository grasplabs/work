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

// The grounds and edges of `/brain-look`: the contrast tray of
// `/home-look`, value for value. One soft tray that holds white blocks,
// each with the same hairline, soft by day and by night.

/** A block's ground: white by day, a clear step over what holds it by night. */
const raised = `light-dark(${colors.card}, color-mix(in oklab, ${colors.card} 94%, ${colors.foreground}))`;

/** One left and one right edge for all that is read in a tray: the marks, the names and the words. */
const edge = {
  default: `calc(${space["2"]} + ${size.hairline} + ${space["4"]})`,
  [media.maxSm]: `calc(${space["1"]} + ${size.hairline} + ${space["4"]})`,
};

/** The same edge for what stands on the tray itself, not in a block. */
const onTray = `calc(${size.hairline} + ${space["4"]})`;

export const surface = stylex.create({
  tray: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    padding: { default: space["2"], [media.maxSm]: space["1"] },
    backgroundColor: colors.muted,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
  },
  block: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  raised: { backgroundColor: raised },
  /** A hairline between two rows of a block. */
  ruled: {
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
});

/** Words to read, in one type: a quote, a source's own text, a skill's. */
export const prose = stylex.create({
  text: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    fontWeight: font.weightNormal,
    lineHeight: font.textBaseLine,
    letterSpacing: font.trackingUi,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    color: colors.bodyForeground,
  },
});

export const layout = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  /** What is read in a block stands on the block's one edge. */
  edge: { paddingInline: edge },
  /** What is read on the tray stands on the blocks' edge. */
  onTray: { paddingInline: onTray },
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  inline: { display: "block" },
  strong: { color: colors.foreground },
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  /** A tray's actions, on one line at every width. */
  foot: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingBlock: space["1"],
    paddingInline: space["2"],
  },
  atEnd: { display: "inline-flex", marginInlineStart: "auto" },
  /** An icon before muted words, as small as they are. */
  quietIcon: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  /** The Orb in its canvas's own air, its ball as wide as a row's mark. */
  orb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
});

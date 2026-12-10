// App card's look, an editorial gallery print: one bordered card, its top a tall stage on the App's
// drawn ground with the App's window peeking in from the start and running off the end, a hairline,
// and under it an airy plate with the serif title, two lines of description and where it stands.
// Every value is one of Damsko's tokens or the card's own (app-card.stylex.ts); every move is a
// motionVars time (0s with reduced motion).
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { appCard, cardMarker } from "./app-card.stylex.ts";

// The ring is Damsko's one ring, drawn round the whole card: the link reaches over it, so the card
// is what it opens, not the title's words.
const ring = `${size.ringWidth} solid ${colors.ring}`;
const forcedRing = `calc(2 * ${size.ringWidth}) solid Highlight`;

export const styles = stylex.create({
  // The card: one surface on the page's paper, its edge a hairline. Under the pointer on its link
  // (which reaches over it) it rises and its shadow grows; pressed, it settles back. The "…" is not
  // the link: over it, nothing moves.
  card: {
    position: "relative",
    display: "grid",
    // The plate takes what is left when a card stands beside one with a longer description, so
    // stages and titles line up across a row.
    gridTemplateRows: "auto 1fr",
    minWidth: 0,
    overflow: "clip",
    boxSizing: "border-box",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":has([data-card-link]:hover)": {
        default: colors.border,
        [media.hover]: colors.borderStrongColor,
      },
    },
    borderRadius: appCard.corner,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    fontFamily: font.sans,
    color: colors.bodyForeground,
    boxShadow: {
      default: appCard.rest,
      ":has([data-card-link]:hover)": {
        default: appCard.rest,
        [media.hover]: appCard.lift,
      },
    },
    transform: {
      default: "none",
      ":has([data-card-link]:hover)": {
        default: "none",
        [media.hover]: `translateY(${appCard.rise})`,
        [media.reducedMotion]: "none",
      },
      ":has([data-card-link]:active)": "none",
    },
    transitionProperty: "transform, box-shadow, border-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    outline: {
      default: "none",
      ":has([data-card-link]:focus-visible)": {
        default: ring,
        [media.forcedColors]: forcedRing,
      },
    },
    outlineOffset: size.ringOffset,
  },
  // The stage: the App's ground, tall as a print. Its own room is the window's measure (cqi).
  stage: {
    position: "relative",
    containerType: "inline-size",
    isolation: "isolate",
    overflow: "clip",
    aspectRatio: appCard.ratio,
    width: "100%",
    backgroundColor: colors.muted,
  },
  // The window: in from the stage's top and start, running on past its end and foot, which crop
  // it. Under the pointer on the card's link it leans a little further in.
  window: {
    position: "absolute",
    insetBlockStart: appCard.inset,
    insetInlineStart: appCard.inset,
    insetInlineEnd: appCard.bleed,
    insetBlockEnd: `calc(-1 * ${appCard.windowCorner})`,
    overflow: "hidden",
    borderStartStartRadius: appCard.windowCorner,
    backgroundColor: colors.background,
    boxShadow: appCard.windowLift,
    transform: {
      default: "none",
      [stylex.when.ancestor(":has([data-card-link]:hover)", cardMarker)]: {
        default: "none",
        [media.hover]: `translateY(calc(-1 * ${space[1]}))`,
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The App's picture fills the window from its top corner, where the App starts, so its first
  // words stay whole; what is wider or taller than the window is cut by the stage's edges.
  picture: {
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
    objectPosition: "left top",
  },
  // No picture of the App yet: the window holds its mark and a quiet line in the part of it that
  // shows, clear of the stage's end and foot.
  quiet: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space[3],
    paddingBlockEnd: appCard.windowCorner,
    paddingInlineEnd: `calc(-1 * ${appCard.bleed})`,
    boxSizing: "border-box",
    height: "100%",
  },
  quietMark: {
    display: "flex",
  },
  quietWords: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // The plate under the stage, past a hairline: the title row, the description and the foot.
  plate: {
    display: "grid",
    alignContent: "start",
    gap: space[1],
    minWidth: 0,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    paddingBlock: space[4],
    paddingInlineStart: space[5],
    paddingInlineEnd: space[3],
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    minHeight: size.controlSm,
  },
  heading: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    fontFamily: font.serif,
    fontSize: font.headingSm,
    lineHeight: font.headingSmLine,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingTitle,
    color: colors.foreground,
  },
  // The title is the link; its ::after reaches over the whole card, so the card is one press.
  link: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "inherit",
    // Under the pointer the title underlines: the card is a link, and says which words name it.
    textDecorationLine: {
      default: "none",
      ":hover": { default: "none", [media.hover]: "underline" },
    },
    textDecorationThickness: size.linkUnderlineWidth,
    textDecorationColor: colors.linkUnderline,
    textUnderlineOffset: size.linkUnderlineOffset,
    outline: "none",
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      borderRadius: appCard.corner,
      cornerShape: radius.shape,
    },
  },
  // The more button stands over the link's reach, so it stays its own press. With a pointer it
  // rests a step quieter and comes up whole when the card is under the pointer, holds focus, or has
  // its menu open. On touch it is always whole.
  more: {
    position: "relative",
    zIndex: 1,
    flexShrink: 0,
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0.6,
        [stylex.when.ancestor(":hover", cardMarker)]: 1,
        ":focus-within": 1,
        ":has([aria-expanded=true])": 1,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Two lines are kept for it on every card, so the plates' feet stand level across a row.
  description: {
    minHeight: `calc(2 * ${font.textSmLine})`,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    paddingInlineEnd: space[2],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  // The foot: where it stands, as a pill, and the business process it serves.
  meta: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    margin: 0,
    marginBlockStart: space[2],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  metaWords: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The grid: one card a row on a narrow room, then two and three, a gallery's calm measure. The
  // room, not the window: the sidebar takes part of the width.
  room: {
    containerType: "inline-size",
    width: "100%",
    minWidth: 0,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 34rem)": "repeat(2, minmax(0, 1fr))",
      "@container (width >= 56rem)": "repeat(3, minmax(0, 1fr))",
    },
    gap: space[6],
  },
  // The grid with no Apps: its empty state across every column.
  empty: {
    gridColumn: "1 / -1",
  },
  // New app: a card not yet made, in the grid's first cell at a card's full height and corner, a
  // quiet dashed edge on the page's paper, the muted surface under it on hover.
  make: {
    boxSizing: "border-box",
    display: "grid",
    alignContent: "end",
    justifyItems: "start",
    gap: space[4],
    minHeight: "11rem",
    height: "100%",
    padding: space[6],
    borderWidth: size.hairline,
    borderStyle: "dashed",
    borderColor: colors.borderStrongColor,
    borderRadius: appCard.corner,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: "transparent", [media.hover]: colors.muted },
    },
    color: colors.foreground,
    fontFamily: font.sans,
    textDecorationLine: "none",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The plus in a quiet circle.
  makeBadge: {
    display: "grid",
    placeItems: "center",
    width: "2.5rem",
    height: "2.5rem",
    borderRadius: radius.circle,
    backgroundColor: colors.muted,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    color: colors.foreground,
  },
  makeWords: { display: "grid", gap: space[1] },
  makeTitle: {
    fontFamily: font.serif,
    fontSize: font.headingSm,
    lineHeight: font.headingSmLine,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingTitle,
  },
  makeLine: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

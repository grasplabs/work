// The skill card's look: a white card, a sage pocket in its matte, the miniature sheet tucked in
// it and cropped by the pocket's foot, and the words under it. Every value is one of Damsko's
// tokens or the card's own (skill-card.stylex.ts); every move is a motionVars time (0s with
// reduced motion), and nothing moves under reduced motion. A move under the pointer is made only on
// the card's open button (its press reaches over the card), never on the "…".
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { skillCard, skillCardMarker } from "./skill-card.stylex.ts";

const ring = `${size.ringWidth} solid ${colors.ring}`;
const forcedRing = `calc(2 * ${size.ringWidth}) solid Highlight`;

export const styles = stylex.create({
  card: {
    position: "relative",
    display: "grid",
    gridTemplateRows: "auto auto",
    alignContent: "start",
    minWidth: 0,
    padding: skillCard.matte,
    borderRadius: skillCard.corner,
    backgroundColor: colors.card,
    fontFamily: font.sans,
    color: colors.bodyForeground,
    boxShadow: {
      default: skillCard.edge,
      ":has([data-card-open]:hover)": {
        default: skillCard.edge,
        [media.hover]: skillCard.lift,
      },
    },
    transform: {
      default: "none",
      ":has([data-card-open]:hover)": {
        default: "none",
        [media.hover]: `translateY(${skillCard.rise})`,
        [media.reducedMotion]: "none",
      },
      ":has([data-card-open]:active)": "none",
    },
    transitionProperty: "transform, box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    outline: {
      default: "none",
      ":has([data-card-open]:focus-visible)": {
        default: ring,
        [media.forcedColors]: forcedRing,
      },
    },
    outlineOffset: size.ringOffset,
  },
  proposedCard: {
    boxShadow: {
      default: skillCard.proposedEdge,
      ":has([data-card-open]:hover)": {
        default: skillCard.proposedEdge,
        [media.hover]: skillCard.lift,
      },
    },
  },
  // The pocket in its matte: the sheet stands in it, cropped by its foot.
  pocket: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    aspectRatio: skillCard.ratio,
    width: "100%",
    borderRadius: skillCard.pocketCorner,
    // Longhands, each its own layer: a shorthand holding a custom property of several layers and
    // their sizes is dropped whole where any part of it fails, and left the pocket white.
    backgroundColor: skillCard.pocketTint,
    backgroundImage: skillCard.pocketDots,
    backgroundSize: skillCard.pocketTile,
    // Its rim and the shade at its foot, over the sheet.
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      zIndex: 3,
      borderRadius: "inherit",
      pointerEvents: "none",
      boxShadow: skillCard.pocketRim,
    },
  },
  proposedPocket: {
    backgroundColor: skillCard.proposedTint,
    backgroundImage: skillCard.proposedHatch,
    // The hatch repeats on its own; a tile would break its lines at each tile's edge.
    backgroundSize: "auto",
  },
  // An earlier version's sheet: a 1px edge behind the top one, fanning up under the pointer.
  edge: {
    position: "absolute",
    insetBlockEnd: skillCard.sheetRunOn,
    zIndex: 1,
    borderStartStartRadius: skillCard.sheetCorner,
    borderStartEndRadius: skillCard.sheetCorner,
    backgroundColor: `color-mix(in oklab, ${colors.background} 96%, ${colors.muted})`,
    boxShadow: skillCard.stackEdge,
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  edgeNear: {
    insetBlockStart: `calc(${skillCard.sheetInset} - 3px)`,
    insetInline: `calc(${skillCard.sheetInset} + 3px)`,
    transform: {
      default: "none",
      [stylex.when.ancestor(":has([data-card-open]:hover)", skillCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${skillCard.edgeRise})`,
        [media.reducedMotion]: "none",
      },
    },
  },
  edgeFar: {
    insetBlockStart: `calc(${skillCard.sheetInset} - 6px)`,
    insetInline: `calc(${skillCard.sheetInset} + 6px)`,
    backgroundColor: `color-mix(in oklab, ${colors.background} 92%, ${colors.muted})`,
    transform: {
      default: "none",
      [stylex.when.ancestor(":has([data-card-open]:hover)", skillCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${skillCard.edgeRiseFar})`,
        [media.reducedMotion]: "none",
      },
    },
  },
  // The miniature sheet: white paper with a crisp edge, standing off the pocket. Its words fade
  // out towards the pocket's foot (sheetContent); the sheet itself is never masked, or its edge
  // and shadow would fade with them.
  sheet: {
    position: "absolute",
    insetBlockStart: skillCard.sheetInset,
    insetInline: skillCard.sheetInset,
    insetBlockEnd: skillCard.sheetRunOn,
    zIndex: 2,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxSizing: "border-box",
    paddingBlockStart: space[2],
    paddingInline: space[2],
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: skillCard.sheetEdge,
    borderStartStartRadius: skillCard.sheetCorner,
    borderStartEndRadius: skillCard.sheetCorner,
    backgroundColor: colors.card,
    boxShadow: skillCard.sheetLift,
    transform: {
      default: "none",
      [stylex.when.ancestor(":has([data-card-open]:hover)", skillCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${skillCard.sheetRise})`,
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The sheet's words, fading out towards the pocket's foot.
  sheetContent: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    maskImage: `linear-gradient(${colors.foreground} 62%, transparent 98%)`,
  },
  // A proposed skill's sheet: dashed tracing paper, not yet the skill's own.
  tracing: {
    backgroundColor: skillCard.tracing,
    boxShadow: "none",
    borderStyle: "dashed",
    borderColor: skillCard.tracingLine,
  },
  // A draft's stamp: an empty circle in the sheet's corner.
  stamp: {
    position: "absolute",
    insetBlockStart: space[2],
    insetInlineEnd: space[2],
    width: "18px",
    height: "18px",
    borderRadius: "50%",
    boxShadow: `inset 0 0 0 1px ${skillCard.tracingLine}`,
    backgroundImage: `radial-gradient(circle, transparent 55%, color-mix(in oklab, ${colors.mint} 50%, transparent) 56%)`,
  },
  label: {
    fontFamily: font.mono,
    fontSize: skillCard.labelSize,
    lineHeight: 1.4,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  miniHeading: {
    marginBlockStart: "3px",
    marginBlockEnd: "4px",
    fontSize: skillCard.headingSize,
    lineHeight: skillCard.headingLine,
    fontWeight: font.weightSemibold,
    letterSpacing: "-0.01em",
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  rule: {
    flexShrink: 0,
    height: "1px",
    marginBlock: "5px",
    backgroundColor: colors.border,
  },
  lines: {
    display: "grid",
    gap: "2.5px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  line: {
    position: "relative",
    paddingInlineStart: "7px",
    fontSize: skillCard.lineSize,
    lineHeight: skillCard.lineLine,
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
  },
  bullet: {
    "::before": {
      content: "''",
      position: "absolute",
      insetInlineStart: "1px",
      insetBlockStart: "3.3px",
      width: skillCard.bullet,
      height: skillCard.bullet,
      borderRadius: "50%",
      backgroundColor: colors.pine,
      opacity: 0.7,
    },
  },
  hollowBullet: {
    "::before": {
      backgroundColor: "transparent",
      boxShadow: `inset 0 0 0 0.7px ${colors.pine}`,
      opacity: 1,
    },
  },
  prose: {
    paddingInlineStart: 0,
    color: colors.mutedForeground,
  },
  // Under the pocket: the title row and the description, nothing else.
  words: {
    display: "grid",
    gap: "1px",
    minWidth: 0,
    paddingBlockStart: space[2],
    paddingBlockEnd: "2px",
    paddingInlineStart: "6px",
    paddingInlineEnd: space[1],
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
    minWidth: 0,
    minHeight: size.controlXs,
  },
  heading: {
    flexGrow: 1,
    minWidth: 0,
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
    letterSpacing: "-0.012em",
    color: colors.foreground,
  },
  // The title is the button that opens the skill; its ::after reaches over the whole card.
  open: {
    display: "block",
    width: "100%",
    margin: 0,
    padding: 0,
    border: "none",
    background: "none",
    font: "inherit",
    textAlign: "start",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "inherit",
    cursor: "pointer",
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
      zIndex: 4,
      borderRadius: skillCard.corner,
    },
  },
  // The "…" stands over the open button's reach, its own press, whole under the pointer or focus.
  more: {
    position: "relative",
    zIndex: 5,
    flexShrink: 0,
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0,
        [stylex.when.ancestor(":hover", skillCardMarker)]: 1,
        ":focus-within": 1,
        ":has([aria-expanded=true])": 1,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Two lines at most; where cards stand side by side, two lines kept on every card.
  description: {
    minHeight: `calc(var(--skill-card-side, 0) * 2 * ${font.textXsLine})`,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  // The grid: one card a row on a narrow room, then two, three and four, as the Apps page's.
  room: {
    containerType: "inline-size",
    width: "100%",
    minWidth: 0,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 28rem)": "repeat(2, minmax(0, 1fr))",
      "@container (width >= 44rem)": "repeat(3, minmax(0, 1fr))",
      "@container (width >= 64rem)": "repeat(4, minmax(0, 1fr))",
    },
    "--skill-card-side": { default: "0", "@container (width >= 28rem)": "1" },
    columnGap: space[5],
    rowGap: space[6],
  },
  empty: {
    gridColumn: "1 / -1",
  },
});

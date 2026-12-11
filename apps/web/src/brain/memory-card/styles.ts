// The memory card's look, as the skill card's (brain/skill-card): a white card, a pocket in its
// matte, the miniature dossier tucked in it and cropped by the pocket's foot, and the words under
// it. Every value is one of Damsko's tokens or the card's own (memory-card.stylex.ts); every move
// is a motionVars time (0s with reduced motion), and nothing moves under reduced motion. The title's
// link reaches over the whole card, so the card's hover is the link's.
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

import { memoryCard, memoryCardMarker } from "./memory-card.stylex.ts";

const ring = `${size.ringWidth} solid ${colors.ring}`;
const forcedRing = `calc(2 * ${size.ringWidth}) solid Highlight`;

export const styles = stylex.create({
  card: {
    position: "relative",
    display: "grid",
    gridTemplateRows: "auto auto",
    alignContent: "start",
    minWidth: 0,
    padding: memoryCard.matte,
    borderRadius: memoryCard.corner,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    fontFamily: font.sans,
    color: colors.bodyForeground,
    boxShadow: {
      default: memoryCard.edge,
      ":hover": { default: memoryCard.edge, [media.hover]: memoryCard.lift },
    },
    transform: {
      default: "none",
      ":hover": {
        default: "none",
        [media.hover]: `translateY(${memoryCard.rise})`,
        [media.reducedMotion]: "none",
      },
      ":active": "none",
    },
    transitionProperty: "transform, box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    outline: {
      default: "none",
      ":has(a:focus-visible)": {
        default: ring,
        [media.forcedColors]: forcedRing,
      },
    },
    outlineOffset: size.ringOffset,
  },
  contestedCard: {
    boxShadow: {
      default: memoryCard.contestedEdge,
      ":hover": {
        default: memoryCard.contestedEdge,
        [media.hover]: memoryCard.contestedLift,
      },
    },
  },
  // The pocket in its matte: its ground, the sheet standing in it, cropped by its foot.
  pocket: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    aspectRatio: memoryCard.ratio,
    width: "100%",
    borderRadius: memoryCard.pocketCorner,
    // Its rim and the shade at its foot, over the sheet.
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      zIndex: 3,
      borderRadius: "inherit",
      pointerEvents: "none",
      boxShadow: memoryCard.pocketRim,
    },
  },
  // Another memory's sheet: a 1px edge behind the top one, fanning up under the pointer.
  edge: {
    position: "absolute",
    insetBlockEnd: memoryCard.sheetRunOn,
    zIndex: 1,
    borderStartStartRadius: memoryCard.sheetCorner,
    borderStartEndRadius: memoryCard.sheetCorner,
    backgroundColor: `color-mix(in oklab, ${colors.background} 96%, ${colors.muted})`,
    boxShadow: memoryCard.stackEdge,
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  edgeNear: {
    insetBlockStart: `calc(${memoryCard.sheetInset} - 3px)`,
    insetInline: `calc(${memoryCard.sheetInset} + 3px)`,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", memoryCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${memoryCard.edgeRise})`,
        [media.reducedMotion]: "none",
      },
    },
  },
  edgeFar: {
    insetBlockStart: `calc(${memoryCard.sheetInset} - 6px)`,
    insetInline: `calc(${memoryCard.sheetInset} + 6px)`,
    backgroundColor: `color-mix(in oklab, ${colors.background} 92%, ${colors.muted})`,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", memoryCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${memoryCard.edgeRiseFar})`,
        [media.reducedMotion]: "none",
      },
    },
  },
  // The miniature dossier: white paper with a crisp edge, standing off the pocket. Its words fade
  // out towards the pocket's foot (sheetContent); the sheet itself is never masked.
  sheet: {
    position: "absolute",
    insetBlockStart: memoryCard.sheetInset,
    insetInline: memoryCard.sheetInset,
    insetBlockEnd: memoryCard.sheetRunOn,
    zIndex: 2,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxSizing: "border-box",
    paddingBlockStart: space[2],
    paddingInline: space[2],
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: memoryCard.sheetEdge,
    borderStartStartRadius: memoryCard.sheetCorner,
    borderStartEndRadius: memoryCard.sheetCorner,
    backgroundColor: colors.card,
    boxShadow: memoryCard.sheetLift,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", memoryCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${memoryCard.sheetRise})`,
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  sheetContent: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    maskImage: `linear-gradient(${colors.foreground} 62%, transparent 98%)`,
  },
  // The overline: whose or what kind, and how many, with its mark at the end.
  label: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "3px",
    fontFamily: font.mono,
    fontSize: memoryCard.labelSize,
    lineHeight: 1.4,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: colors.mutedForeground,
    [iconVars.size]: "7px",
  },
  labelWords: {
    display: "flex",
    gap: "3px",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  miniHeading: {
    marginBlockStart: "3px",
    marginBlockEnd: "4px",
    fontSize: memoryCard.headingSize,
    lineHeight: memoryCard.headingLine,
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
    fontSize: memoryCard.lineSize,
    lineHeight: memoryCard.lineLine,
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
    "::before": {
      content: "''",
      position: "absolute",
      insetInlineStart: "1px",
      insetBlockStart: "3.3px",
      width: memoryCard.bullet,
      height: memoryCard.bullet,
      borderRadius: "50%",
      backgroundColor: colors.pine,
      opacity: 0.7,
    },
  },
  warmLine: {
    "::before": { backgroundColor: colors.warning, opacity: 0.85 },
  },
  // Nothing to preview: quiet rules where lines would be.
  blank: {
    height: "3px",
    marginBlock: "3px",
    borderRadius: "2px",
    backgroundColor: colors.muted,
  },
  blankShort: { width: "60%" },
  // Under the pocket: the title row, a summary of two lines and the quiet line.
  words: {
    display: "grid",
    gap: "1px",
    minWidth: 0,
    paddingBlockStart: space[2],
    paddingBlockEnd: "2px",
    paddingInline: "6px",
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
  // The title is the link that opens the document; its ::after reaches over the whole card.
  open: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "inherit",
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
      borderRadius: memoryCard.corner,
    },
  },
  lock: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    [iconVars.size]: size.iconSm,
  },
  mark: { display: "inline-flex", flexShrink: 0 },
  // Two lines at most; where cards stand side by side, two lines kept on every card.
  summary: {
    minHeight: `calc(var(--memory-card-side, 0) * 2 * ${font.textXsLine})`,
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
  meta: { marginBlockStart: "3px" },
  // The shelf: one card a row on a narrow room, then two, three and four, as the skills'.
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
    "--memory-card-side": { default: "0", "@container (width >= 28rem)": "1" },
    columnGap: space[5],
    rowGap: space[6],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
});

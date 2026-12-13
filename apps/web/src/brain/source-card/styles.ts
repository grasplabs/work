// The source card's look: a white card, a pocket in its matte on a calm wash
// (frame/card-backdrop.tsx), the miniature sheet tucked in it and cropped by
// the pocket's foot, and the words under it. Every value is one of Damsko's
// tokens or the card's own (source-card.stylex.ts); every move is a motionVars
// time (0s with reduced motion), and nothing moves under reduced motion. A move
// under the pointer is made only on the card's open control (its press reaches
// over the card), never on the "…".
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { sourceCard, sourceCardMarker } from "./source-card.stylex.ts";

const ring = `${size.ringWidth} solid ${colors.ring}`;
const forcedRing = `calc(2 * ${size.ringWidth}) solid Highlight`;

export const styles = stylex.create({
  card: {
    position: "relative",
    display: "grid",
    gridTemplateRows: "auto auto",
    alignContent: "start",
    minWidth: 0,
    padding: sourceCard.matte,
    borderRadius: sourceCard.corner,
    backgroundColor: colors.card,
    fontFamily: font.sans,
    color: colors.bodyForeground,
    boxShadow: {
      default: sourceCard.edge,
      ":has([data-card-open]:hover)": {
        default: sourceCard.edge,
        [media.hover]: sourceCard.lift,
      },
    },
    transform: {
      default: "none",
      ":has([data-card-open]:hover)": {
        default: "none",
        [media.hover]: `translateY(${sourceCard.rise})`,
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
  // The pocket in its matte: the sheet stands in it, cropped by its foot.
  pocket: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    aspectRatio: sourceCard.ratio,
    width: "100%",
    borderRadius: sourceCard.pocketCorner,
    backgroundColor: colors.muted,
    // Its rim and the shade at its foot, over the sheet.
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      zIndex: 3,
      borderRadius: "inherit",
      pointerEvents: "none",
      boxShadow: sourceCard.pocketRim,
    },
  },
  // How it stands, in the pocket's corner over the sheet's faded foot.
  status: {
    position: "absolute",
    insetBlockEnd: space[2],
    insetInlineEnd: space[2],
    zIndex: 3,
  },
  // The miniature sheet: white paper with a crisp edge, standing off the
  // pocket. Its words fade out towards the pocket's foot (sheetContent); the
  // sheet itself is never masked, or its edge and shadow would fade with them.
  sheet: {
    position: "absolute",
    insetBlockStart: sourceCard.sheetInset,
    insetInline: sourceCard.sheetInset,
    insetBlockEnd: sourceCard.sheetRunOn,
    zIndex: 2,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxSizing: "border-box",
    paddingBlockStart: space[2],
    paddingInline: space[2],
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: sourceCard.sheetEdge,
    borderStartStartRadius: sourceCard.sheetCorner,
    borderStartEndRadius: sourceCard.sheetCorner,
    backgroundColor: colors.card,
    boxShadow: sourceCard.sheetLift,
    transform: {
      default: "none",
      [stylex.when.ancestor(":has([data-card-open]:hover)", sourceCardMarker)]:
        {
          default: "none",
          [media.hover]: `translateY(${sourceCard.sheetRise})`,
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
  // The format's mark beside the mini heading, the sheet's first row, and a
  // lock at its end for what only the person reads.
  head: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    marginBlockStart: "4px",
    marginBlockEnd: "2px",
  },
  lock: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    marginInlineStart: "auto",
    color: colors.mutedForeground,
    [iconVars.size]: "8px",
  },
  miniHeading: {
    display: "-webkit-box",
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    fontSize: sourceCard.headingSize,
    lineHeight: sourceCard.headingLine,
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
    marginBlock: "0 6px",
    marginInline: 0,
    padding: 0,
    listStyle: "none",
  },
  line: {
    fontSize: sourceCard.lineSize,
    lineHeight: sourceCard.lineLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  // Under the pocket: the title row and one line of when and for whom.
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
  // The title is the control that opens the source; its ::after reaches over the whole card.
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
      borderRadius: sourceCard.corner,
    },
  },
  // The "…" stands over the open control's reach, whole under the pointer or focus.
  more: {
    position: "relative",
    zIndex: 5,
    flexShrink: 0,
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0,
        [stylex.when.ancestor(":hover", sourceCardMarker)]: 1,
        ":focus-within": 1,
        ":has([aria-expanded=true])": 1,
      },
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  meta: {
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // One to four cards a row, by the room the shelf has.
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 14.5rem), 1fr))",
    columnGap: space[5],
    rowGap: space[6],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  cell: { display: "grid", minWidth: 0 },
});

/** The faint ink a sheet's anatomy is drawn in, and its stronger header. */
const faint = `color-mix(in oklab, ${colors.foreground} 8%, transparent)`;
const header = `color-mix(in oklab, ${colors.foreground} 12%, transparent)`;
const hairline = `1px solid color-mix(in oklab, ${colors.foreground} 7%, transparent)`;

// The sheet's anatomy under its words: a page of prose, a table, a slide, a
// picture or a thread, in faint bars, so the miniature reads as the paper it is.
export const anatomy = stylex.create({
  bar: {
    display: "block",
    flexShrink: 0,
    height: "3px",
    borderRadius: "2px",
    backgroundColor: faint,
  },
  line96: { width: "96%" },
  line92: { width: "92%" },
  line88: { width: "88%" },
  line74: { width: "74%" },
  line60: { width: "60%" },
  prose: {
    display: "grid",
    gap: "4.5px",
    paddingBlockStart: "1px",
  },
  table: {
    display: "grid",
    gridTemplateColumns: "1.3fr 1fr 1fr",
    borderTop: hairline,
    borderInlineStart: hairline,
    borderRadius: "2px",
    overflow: "hidden",
  },
  cell: {
    display: "flex",
    alignItems: "center",
    height: "11px",
    paddingInline: "3px",
    boxSizing: "border-box",
    borderBottom: hairline,
    borderInlineEnd: hairline,
  },
  headCell: { backgroundColor: faint },
  slide: {
    display: "grid",
    alignContent: "start",
    gap: "5px",
    aspectRatio: "16 / 9",
    padding: "6px",
    boxSizing: "border-box",
    border: hairline,
    borderRadius: "3px",
  },
  slideTitle: { width: "55%", height: "4px", backgroundColor: header },
  slideBlocks: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "5px",
  },
  block: {
    display: "block",
    height: "22px",
    borderRadius: "2px",
    backgroundColor: faint,
  },
  // A picture: one frame, a sun and a hill in it.
  picture: {
    position: "relative",
    display: "block",
    aspectRatio: "4 / 3",
    overflow: "hidden",
    borderRadius: "2px",
    backgroundColor: faint,
  },
  sun: {
    position: "absolute",
    insetBlockStart: "18%",
    insetInlineEnd: "20%",
    width: "14%",
    aspectRatio: "1",
    borderRadius: "50%",
    backgroundColor: header,
  },
  hill: {
    position: "absolute",
    insetInline: "-10%",
    insetBlockEnd: "-30%",
    height: "62%",
    borderRadius: "50% 50% 0 0",
    backgroundColor: header,
  },
  thread: { display: "grid", gap: "5px" },
  strip: {
    display: "block",
    height: "6px",
    borderRadius: "2px",
    backgroundColor: faint,
  },
  note: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
  },
  dot: {
    display: "block",
    flexShrink: 0,
    width: "6px",
    height: "6px",
    borderRadius: "50%",
    backgroundColor: header,
  },
});

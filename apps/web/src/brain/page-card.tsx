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
import type { StyleXStyles } from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { ReactNode } from "react";

import { CardBackdrop } from "../frame/card-backdrop.tsx";
import type { SheetLine } from "./overview-shelf.ts";
import { pageCard, pageCardMarker } from "./page-card.stylex.ts";

// A page of the Brain on the overview's shelf (brain-overview.tsx), as a piece of paper, in the
// language every library of cards shares: one white card holding a pocket in a thin matte, its
// ground the card's own calm green backdrop (CardBackdrop, chosen by the page's ID), and in it a
// miniature sheet of the page, legible and cropped by the pocket's foot, that glides up out of it
// under the pointer. The sheet and the words under the pocket say different things
// (overview-shelf.ts): the sheet the page's inside, its summary's other sentences, its points and
// what is still open; under it the title, its lead and a quiet line of facts.
//
// The card is one link and one tab stop: the title's link reaches over the whole card, its focus
// rings the card, and it is described by the lead. The sheet is a picture of the page, hidden from
// a screen reader, which reads the page itself once it is opened. Every move is a motionVars time
// (0s with reduced motion), and nothing moves under reduced motion.

/** The most lines a sheet holds: the pocket crops the rest anyway. */
const SHEET_LINES = 8;

const ring = `${size.ringWidth} solid ${colors.ring}`;
const forcedRing = `calc(2 * ${size.ringWidth}) solid Highlight`;
/**
 * Where the shelf has two columns or more: a featured card then takes two of them, its pocket in
 * the first and its words in the second.
 */
const ROOMY = "@container (width >= 30rem)";

const styles = stylex.create({
  card: {
    position: "relative",
    display: "grid",
    gridTemplateRows: "auto 1fr",
    alignContent: "start",
    minWidth: 0,
    padding: pageCard.matte,
    borderRadius: pageCard.corner,
    backgroundColor: colors.card,
    fontFamily: font.sans,
    color: colors.bodyForeground,
    boxShadow: {
      default: pageCard.edge,
      ":has([data-card-open]:hover)": {
        default: pageCard.edge,
        [media.hover]: pageCard.lift,
      },
    },
    transform: {
      default: "none",
      ":has([data-card-open]:hover)": {
        default: "none",
        [media.hover]: `translateY(${pageCard.rise})`,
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
  // The featured page: two of the shelf's columns, its pocket beside its words, each as wide as a
  // page's card; the whole row on a narrow shelf, its pocket over its words.
  wide: {
    gridColumn: { default: "1 / -1", [ROOMY]: "span 2" },
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [ROOMY]: "minmax(0, 1fr) minmax(0, 1fr)",
    },
    gridTemplateRows: { default: "auto 1fr", [ROOMY]: "auto" },
  },
  // The pocket in its matte: the sheet stands in it, cropped by its foot.
  pocket: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    aspectRatio: pageCard.ratio,
    width: "100%",
    borderRadius: pageCard.pocketCorner,
    // Its ground is the card's own backdrop (CardBackdrop); this tint shows only where it does not,
    // in forced colours.
    backgroundColor: colors.muted,
    // Its rim and the shade at its foot, over the sheet.
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      zIndex: 3,
      borderRadius: "inherit",
      pointerEvents: "none",
      boxShadow: pageCard.pocketRim,
    },
  },
  widePocket: {
    aspectRatio: { default: pageCard.ratio, [ROOMY]: "auto" },
    minHeight: { default: 0, [ROOMY]: pageCard.widePocket },
  },
  // The miniature sheet: white paper with a crisp edge, standing off the pocket. Its words fade
  // out towards the pocket's foot (sheetContent); the sheet itself is never masked, or its edge
  // and shadow would fade with them.
  sheet: {
    position: "absolute",
    insetBlockStart: pageCard.sheetInset,
    insetInline: pageCard.sheetInset,
    insetBlockEnd: pageCard.sheetRunOn,
    zIndex: 2,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    boxSizing: "border-box",
    paddingBlockStart: space[2],
    paddingInline: space[2],
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: pageCard.sheetEdge,
    borderStartStartRadius: pageCard.sheetCorner,
    borderStartEndRadius: pageCard.sheetCorner,
    backgroundColor: colors.card,
    boxShadow: pageCard.sheetLift,
    transform: {
      default: "none",
      [stylex.when.ancestor(":has([data-card-open]:hover)", pageCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${pageCard.sheetRise})`,
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  wideSheet: {
    insetInline: { default: pageCard.sheetInset, [ROOMY]: space[5] },
    insetBlockStart: { default: pageCard.sheetInset, [ROOMY]: space[5] },
    paddingBlockStart: { default: space[2], [ROOMY]: space[3] },
    paddingInline: { default: space[2], [ROOMY]: space[3] },
  },
  // The sheet's words, fading out towards the pocket's foot.
  sheetContent: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    maskImage: `linear-gradient(${colors.foreground} 62%, transparent 98%)`,
  },
  label: {
    fontFamily: font.mono,
    fontSize: pageCard.labelSize,
    lineHeight: 1.4,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  miniHeading: {
    marginBlockStart: "3px",
    fontFamily: font.serif,
    fontSize: pageCard.headingSize,
    lineHeight: pageCard.headingLine,
    fontWeight: font.weightNormal,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  wideMiniHeading: {
    fontSize: {
      default: pageCard.headingSize,
      [ROOMY]: pageCard.wideHeadingSize,
    },
    lineHeight: {
      default: pageCard.headingLine,
      [ROOMY]: pageCard.wideHeadingLine,
    },
  },
  rule: {
    flexShrink: 0,
    height: "1px",
    marginBlock: "5px",
    backgroundColor: colors.border,
  },
  lines: {
    display: "grid",
    gap: "3px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  line: {
    position: "relative",
    display: "grid",
    fontSize: pageCard.lineSize,
    lineHeight: pageCard.lineLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  // A point's name over what it says: the page's own sub-heading, in the brand's pine.
  pointName: {
    fontWeight: font.weightMedium,
    color: colors.pine,
  },
  pointText: { color: colors.bodyForeground },
  // Something still open: an empty ring before it.
  open: {
    paddingInlineStart: "7px",
    "::before": {
      content: "''",
      position: "absolute",
      insetInlineStart: "0.5px",
      insetBlockStart: "2.5px",
      width: pageCard.ring,
      height: pageCard.ring,
      borderRadius: "50%",
      boxShadow: `inset 0 0 0 0.7px ${colors.pine}`,
    },
  },
  // Under the pocket: the title, its lead and its facts.
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space[1],
    minWidth: 0,
    paddingBlockStart: space[3],
    paddingBlockEnd: space[2],
    paddingInline: space[2],
  },
  wideWords: {
    justifyContent: { default: "flex-start", [ROOMY]: "center" },
    gap: { default: space[1], [ROOMY]: space[2] },
    paddingBlock: { default: null, [ROOMY]: space[5] },
    paddingInline: { default: space[2], [ROOMY]: space[6] },
  },
  heading: {
    margin: 0,
    minWidth: 0,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingUi,
    color: colors.foreground,
  },
  // The featured page's title in the serif, as a page's own title.
  wideHeading: {
    fontFamily: { default: font.sans, [ROOMY]: font.serif },
    fontSize: { default: font.textBase, [ROOMY]: font.headingSm },
    lineHeight: { default: font.textBaseLine, [ROOMY]: font.headingSmLine },
    fontWeight: { default: font.weightMedium, [ROOMY]: font.weightNormal },
    letterSpacing: { default: font.trackingUi, [ROOMY]: "normal" },
  },
  // The title is the link that opens the page, two lines at most; its ::after reaches over the
  // whole card.
  link: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    overflowWrap: "anywhere",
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
      borderRadius: pageCard.corner,
    },
  },
  // Two lines at most; the featured page's three.
  lead: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  wideLead: { WebkitLineClamp: 3 },
  facts: {
    margin: 0,
    marginBlockStart: "auto",
    paddingBlockStart: space[1],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
});

/** One line on the sheet: prose, a point's name over what it says, or something still open. */
const Line = ({ line }: { line: SheetLine }) => {
  if (line.kind === "point") {
    return (
      <li {...stylex.props(styles.line)}>
        <span {...stylex.props(styles.pointName)}>{line.label}</span>
        <span {...stylex.props(styles.pointText)}>{line.text}</span>
      </li>
    );
  }
  return (
    <li {...stylex.props(styles.line, line.kind === "open" && styles.open)}>
      {line.text}
    </li>
  );
};

/** A page on the shelf: its miniature sheet in its pocket, its title, its lead and its facts. */
export const PageCard = ({
  noteId,
  title,
  kind,
  lead,
  sheet,
  facts,
  wide = false,
  style,
}: {
  noteId: string;
  /** The page's title: the card's heading, and the link that opens the page. */
  title: string;
  /** What kind of page it is, as the sheet's label says. */
  kind: string;
  /** What the page is, in a line, under the pocket; clamped to two lines (three when wide). */
  lead: string;
  /** The page's inside, on the sheet: never the lead again. */
  sheet: readonly SheetLine[];
  /** A quiet line of facts under the lead: what is still open, the day it changed. */
  facts?: ReactNode;
  /** The featured page: two of the shelf's columns, its pocket beside its words where there is room. */
  wide?: boolean;
  /** Layout only: its place and width on the shelf. */
  style?: StyleXStyles;
}) => {
  const id = useId();
  const described = lead !== "";
  return (
    <article
      {...stylex.props(styles.card, pageCardMarker, wide && styles.wide, style)}
    >
      <div
        aria-hidden="true"
        {...stylex.props(styles.pocket, wide && styles.widePocket)}
      >
        <CardBackdrop seed={noteId} tone="evergreen" />
        <div {...stylex.props(styles.sheet, wide && styles.wideSheet)}>
          <div {...stylex.props(styles.sheetContent)}>
            <span {...stylex.props(styles.label)}>{kind}</span>
            <span
              {...stylex.props(
                styles.miniHeading,
                wide && styles.wideMiniHeading
              )}
            >
              {title}
            </span>
            {sheet.length === 0 ? null : (
              <>
                <span {...stylex.props(styles.rule)} />
                <ul {...stylex.props(styles.lines)}>
                  {sheet.slice(0, SHEET_LINES).map((line, index) => (
                    // The page's own lines, in its order; two never say the same (overview-shelf.ts).
                    <Line key={`${line.kind}:${index}`} line={line} />
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      </div>
      <div {...stylex.props(styles.words, wide && styles.wideWords)}>
        <h3 {...stylex.props(styles.heading, wide && styles.wideHeading)}>
          <Link
            aria-describedby={described ? `${id}-lead` : undefined}
            data-card-open=""
            params={{ noteId }}
            to="/brain/$noteId"
            {...stylex.props(styles.link)}
          >
            {title}
          </Link>
        </h3>
        {described ? (
          <p
            id={`${id}-lead`}
            {...stylex.props(styles.lead, wide && styles.wideLead)}
          >
            {lead}
          </p>
        ) : null}
        {facts === undefined ? null : (
          <p {...stylex.props(styles.facts)}>{facts}</p>
        )}
      </div>
    </article>
  );
};

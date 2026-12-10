import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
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
import { Link } from "@tanstack/react-router";

import { folderCard, folderCardMarker } from "./folder-card.stylex.ts";

// One of the Brain's own collections in the overview's Library (brain-overview.tsx), as a folder:
// where the shelf above draws each page as a sheet of paper (page-card.tsx), the Library draws what
// holds many of them. A back wall with its tab rising at the top, two sheets tucked in it that peek
// over the front flap's rim, and on the flap the collection's icon, its name and one quiet line.
// Under the pointer the sheets fan up a little and the folder lifts off the page.
//
// The card is one link and one tab stop, named by its words; the folder itself is a picture,
// hidden from a screen reader. Every move is a motionVars time (0s with reduced motion), and
// nothing moves under reduced motion. In forced colours the walls' and flap's lines draw it.

const ring = `${size.ringWidth} solid ${colors.ring}`;
const forcedRing = `calc(2 * ${size.ringWidth}) solid Highlight`;

const styles = stylex.create({
  card: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    // The tab and the folder's mouth over the flap, where the sheets peek out.
    paddingBlockStart: `calc(${folderCard.tabHeight} + ${folderCard.mouth})`,
    borderRadius: folderCard.corner,
    fontFamily: font.sans,
    color: colors.bodyForeground,
    textDecorationLine: "none",
    WebkitTapHighlightColor: "transparent",
    outline: {
      default: "none",
      ":focus-visible": { default: ring, [media.forcedColors]: forcedRing },
    },
    outlineOffset: size.ringOffset,
  },
  // The back wall, its tab rising from its top at the start. The wall's corner under the tab is
  // square, so the tab's edge runs straight down into the wall's, as a folder's does.
  wall: {
    position: "absolute",
    insetBlockStart: folderCard.tabHeight,
    insetInline: 0,
    insetBlockEnd: 0,
    zIndex: 0,
    boxSizing: "border-box",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: folderCard.corner,
    borderStartStartRadius: 0,
    backgroundColor: folderCard.wall,
    boxShadow: {
      default: folderCard.edge,
      [stylex.when.ancestor(":hover", folderCardMarker)]: {
        default: folderCard.edge,
        [media.hover]: `${folderCard.edge}, ${folderCard.lift}`,
      },
    },
    transitionProperty: "box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    // The tab: it covers the wall's top line where it stands, so the two read as one board.
    "::before": {
      content: "''",
      position: "absolute",
      insetBlockEnd: "100%",
      insetInlineStart: "-1px",
      width: folderCard.tabWidth,
      height: `calc(${folderCard.tabHeight} + 1px)`,
      boxSizing: "border-box",
      borderWidth: "1px",
      borderBlockEndWidth: 0,
      borderStyle: "solid",
      borderColor: colors.border,
      borderStartStartRadius: folderCard.tabCorner,
      borderStartEndRadius: folderCard.tabCornerEnd,
      backgroundColor: folderCard.wall,
    },
  },
  // A sheet tucked in the folder: only its top shows, over the flap's rim.
  paper: {
    position: "absolute",
    zIndex: 1,
    insetBlockEnd: space[6],
    boxSizing: "border-box",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: folderCard.paperEdge,
    borderStartStartRadius: "4px",
    borderStartEndRadius: "4px",
    backgroundColor: folderCard.paper,
    boxShadow: `0 1px 2px ${colors.shadowColorFaint}`,
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  paperBack: {
    insetBlockStart: `calc(${folderCard.tabHeight} + ${folderCard.paperDropBack})`,
    insetInline: folderCard.paperInsetBack,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", folderCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${folderCard.paperRiseBack})`,
        [media.reducedMotion]: "none",
      },
    },
  },
  paperFront: {
    insetBlockStart: `calc(${folderCard.tabHeight} + ${folderCard.paperDropFront})`,
    insetInline: folderCard.paperInsetFront,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover", folderCardMarker)]: {
        default: "none",
        [media.hover]: `translateY(${folderCard.paperRiseFront})`,
        [media.reducedMotion]: "none",
      },
    },
  },
  // The front flap, inside the wall's line: its own rim along its top only, which thins out at
  // its rounded corners, as light along a board's edge does.
  flap: {
    position: "relative",
    zIndex: 2,
    display: "flex",
    flexDirection: "column",
    gap: space[4],
    flexGrow: 1,
    minWidth: 0,
    minHeight: "5.5rem",
    boxSizing: "border-box",
    marginInline: "1px",
    marginBlockEnd: "1px",
    paddingBlockStart: space[3],
    paddingBlockEnd: space[3],
    paddingInline: space[4],
    borderWidth: 0,
    borderBlockStartWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    borderStartStartRadius: folderCard.flapCorner,
    borderStartEndRadius: folderCard.flapCorner,
    borderEndStartRadius: `calc(${folderCard.corner} - 1px)`,
    borderEndEndRadius: `calc(${folderCard.corner} - 1px)`,
    backgroundColor: folderCard.flap,
    boxShadow: folderCard.flapRim,
  },
  mark: { display: "inline-flex", alignSelf: "flex-start", color: colors.pine },
  words: {
    display: "grid",
    gap: "2px",
    minWidth: 0,
    marginBlockStart: "auto",
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
    letterSpacing: font.trackingUi,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  line: {
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontVariantNumeric: "tabular-nums",
  },
});

/** A collection of the Brain's as a folder: its icon, its name and one line, opening its page. */
export const FolderCard = ({
  to,
  icon,
  title,
  line,
}: {
  to:
    | "/brain/sources"
    | "/brain/memories"
    | "/brain/skills"
    | "/brain/opportunities";
  icon: IconData;
  /** The collection's name: the link's name. */
  title: string;
  /** One quiet line under the name: how many it holds, or what it is. */
  line: string;
}) => (
  <Link to={to} {...stylex.props(styles.card, folderCardMarker)}>
    <span aria-hidden="true" {...stylex.props(styles.wall)} />
    <span
      aria-hidden="true"
      {...stylex.props(styles.paper, styles.paperBack)}
    />
    <span
      aria-hidden="true"
      {...stylex.props(styles.paper, styles.paperFront)}
    />
    <span {...stylex.props(styles.flap)}>
      <span {...stylex.props(styles.mark)}>
        <Icon icon={icon} />
      </span>
      <span {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.title)}>{title}</span>
        <span {...stylex.props(styles.line)}>{line}</span>
      </span>
    </span>
  </Link>
);

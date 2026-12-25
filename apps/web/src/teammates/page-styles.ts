import { media, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The page's own box, in the frame's card: its bar, then what scrolls.

/** The card's corner, inside its edge. */
const CORNER = {
  default: null,
  [media.lg]: `calc(${radius.md} - ${size.hairline})`,
};

export const page = stylex.create({
  root: {
    containerName: "agents",
    containerType: "inline-size",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    height: "100%",
    // Clipped, not hidden: the light under the composer reaches past the
    // page's end, and nothing may scroll to it.
    overflow: "clip",
    // It clips itself, a Soul's stage in the card's corners included.
    borderStartStartRadius: CORNER,
    cornerShape: radius.shape,
  },
  /** Where no panel stands at its end. */
  rounded: { borderStartEndRadius: CORNER },
  /** What fills it down to the card's lower edge. */
  foot: { borderEndStartRadius: CORNER, borderEndEndRadius: CORNER },
  /** What scrolls under the bar, and holds whatever it lays out of sight. */
  scroll: {
    position: "relative",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  /** The column of a page of rows and cards, with the room its parts stand apart by. */
  wide: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "62rem",
    marginInline: "auto",
    gap: space["6"],
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["12"],
  },
  /** What one of the page's pills shows, its parts as far apart. */
  view: {
    containerName: "agents",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    marginBlockStart: { default: space["6"], [media.maxSm]: 0 },
  },
  /** The search beside the first page's title. */
  search: { width: { default: "16rem", [media.maxSm]: "100%" } },
  /** The column of a thread: as wide as the box to write in, with room at its sides. */
  column: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: `calc(${size.promptInputWidth} + 2 * ${space["4"]})`,
    marginInline: "auto",
  },
});

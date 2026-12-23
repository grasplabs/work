import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The page's own box, in the frame's card: its bar, then what scrolls.

export const page = stylex.create({
  root: {
    containerName: "agents",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    height: "100%",
    // Clipped, not hidden: the light under the composer reaches past the
    // page's end, and nothing may scroll to it.
    overflow: "clip",
  },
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
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    marginBlockStart: space["6"],
  },
  /** The column of a thread: as wide as the box to write in, with room at its sides. */
  column: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: `calc(${size.promptInputWidth} + 2 * ${space["4"]})`,
    marginInline: "auto",
  },
});

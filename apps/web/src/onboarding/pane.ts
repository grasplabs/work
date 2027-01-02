import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { face } from "../interview/face.stylex.ts";
import { fits } from "../interview/talk.stylex.ts";

// What the setup's card is laid out with: things to press and lists on
// white over its glass, as round as the card is.

/** White over the glass, a shade firmer than the card. */
const white = {
  default: "rgb(255 255 255 / 0.82)",
  [media.forcedColors]: "Canvas",
};

const styles = stylex.create({
  /** A list, or what was found, on one sheet. */
  sheet: {
    boxSizing: "border-box",
    borderRadius: "18px",
    backgroundColor: white,
  },
  /** A sheet whose list takes the room the step leaves it (CardStep's `fills`), so that alone scrolls. */
  holds: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 1,
    minHeight: 0,
    padding: "6px",
  },
  /** That list. It holds what is laid out absolutely in its rows, so they scroll with it and end where it ends. */
  scrolls: {
    position: "relative",
    display: "grid",
    alignContent: "start",
    gap: "2px",
    flexShrink: 1,
    minHeight: "8rem",
    margin: 0,
    padding: 0,
    listStyle: "none",
    overflowY: "auto",
    overscrollBehavior: "contain",
    borderRadius: "12px",
  },
  few: { minHeight: 0 },
  /** One of a few ways, as large as a finger likes. */
  tile: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minHeight: "56px",
    margin: 0,
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderWidth: 0,
    borderRadius: "16px",
    backgroundColor: white,
    color: face.ink,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    textAlign: "start",
    touchAction: "manipulation",
  },
  /** What a press lies on lifts a little under the pointer. */
  lifts: {
    cursor: { default: "pointer", ":disabled": "default" },
    transform: {
      default: "none",
      [media.hover]: { default: null, ":hover:enabled": "translateY(-2px)" },
      [media.reducedMotion]: "none",
    },
    transitionProperty: { default: "transform", [media.reducedMotion]: "none" },
    transitionDuration: "200ms",
    transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  },
  chosen: {
    backgroundColor: { default: "#ffffff", [media.forcedColors]: "Canvas" },
    boxShadow: `inset 0 0 0 2px ${face.pill}`,
    outline: {
      default: null,
      [media.forcedColors]: "2px solid Highlight",
    },
  },
  /** Whose mark stands on a tile. */
  mark: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "28px",
    height: "28px",
    fontSize: "20px",
  },
  words: { display: "grid", gap: "2px", minWidth: 0 },
  /** What says less, under a name. */
  small: {
    color: face.soft,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  /** Two things said of a name: the first gives way to the second where there is no room for both. */
  about: { display: "flex", columnGap: "0.35em", minWidth: 0 },
  whole: {
    flexShrink: 0,
    maxWidth: "75%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  cut: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** One line on a sheet of its own. */
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minHeight: "48px",
    paddingInline: "14px 4px",
    borderRadius: "16px",
    backgroundColor: white,
  },
  grow: { flexGrow: 1, minWidth: 0 },
  list: {
    display: "grid",
    gap: "6px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  /** Two beside each other; on a phone one over the other. */
  two: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [fits.narrow]: "minmax(0, 1fr)",
    },
    gap: space["2"],
  },
  /** A small way on in words alone: they line up with what is above them. */
  aside: {
    justifySelf: "start",
    alignSelf: "flex-start",
    marginInlineStart: "-12px",
  },
});

/** The card's own sheets, tiles and rows. */
export const pane = styles;

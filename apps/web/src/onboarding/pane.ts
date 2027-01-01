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
    borderRadius: "28px",
    backgroundColor: white,
  },
  /** One of a few ways, as large as a finger likes. */
  tile: {
    display: "flex",
    alignItems: "center",
    gap: { default: "13px", [fits.narrow]: "9px" },
    boxSizing: "border-box",
    width: "100%",
    minHeight: { default: "76px", [fits.narrow]: "62px" },
    margin: 0,
    paddingBlock: space["3"],
    paddingInline: { default: space["4"], [fits.narrow]: space["3"] },
    borderWidth: 0,
    borderRadius: "24px",
    backgroundColor: white,
    color: face.ink,
    fontFamily: font.sans,
    fontSize: { default: "1.03125rem", [fits.narrow]: "0.96875rem" },
    lineHeight: 1.25,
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
    width: "36px",
    height: "36px",
    fontSize: "26px",
  },
  words: { display: "grid", gap: "3px", minWidth: 0 },
  /** What says less, under a name. */
  small: {
    color: face.soft,
    fontSize: "0.90625rem",
    lineHeight: 1.35,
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
    minHeight: "56px",
    paddingInline: "18px 6px",
    borderRadius: "28px",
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
    gap: "10px",
  },
  start: { justifySelf: "start", alignSelf: "flex-start" },
  /** A small way on in words alone: they line up with what is above them. */
  aside: {
    justifySelf: "start",
    alignSelf: "flex-start",
    marginInlineStart: "-12px",
  },
});

/** The card's own sheets, tiles and rows. */
export const pane = styles;

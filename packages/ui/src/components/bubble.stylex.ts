// The room a Bubble makes for a reaction on its top end corner (BubbleContent's `cut`).
import * as stylex from "@stylexjs/stylex";

/** Where that reaction's inner end is round: the middle of the cut, and how far the cut reaches. */
export const bubbleCorner = stylex.defineConsts({
  /** So far in from the Bubble's end. */
  inside: "1.5px",
  /** So far over its top. */
  over: "6px",
  /** A reaction 30px high, and a gap of 3px round it. */
  radius: "18px",
});

/** How far the cut reaches now: a length of its own, so it opens and closes evenly. */
export const bubbleCut = stylex.defineVars({
  radius: stylex.types.length("0px"),
});

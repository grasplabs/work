// The room a Bubble makes for a reaction on its top end corner (BubbleContent's `cut`).
import * as stylex from "@stylexjs/stylex";

/** Where that reaction's inner end is round: the middle of the cut, and how far the cut reaches. */
export const bubbleCorner = stylex.defineConsts({
  /** So far in from the Bubble's end. */
  inside: "0.09375rem",
  /** So far over its top. */
  over: "0.375rem",
  /** A reaction 1.875rem high, and a gap of 0.1875rem round it. */
  radius: "1.125rem",
});

/**
 * How far the cut reaches now: a length of its own, so it opens and closes evenly. It has a name of
 * its own too, as `transitionProperty` takes no variable.
 */
export const bubbleCut = stylex.defineVars({
  "--damsko-bubble-cut": stylex.types.length("0px"),
});

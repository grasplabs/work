// What a banner Alert reads from where it stands: a shell that lays it across its card's top, as a
// band, sets its corner to 0, so its square ends meet the card's edges, and its end inset to where
// the card's own corner buttons stand, so its close button stands on their line; anywhere else it
// keeps the system's corner and inset.
import * as stylex from "@stylexjs/stylex";

export const alertVars = stylex.defineVars({
  /** A banner's corner. */
  bannerCorner: "var(--damsko-radius-xl)",
  /** A banner's inset at its end, where its close button stands. */
  bannerInsetEnd: "var(--damsko-space-3)",
});

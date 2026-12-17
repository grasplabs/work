import { colors, radius } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What a connector's logo stands on wherever it is a picture (logoOf in
// saved-logos.ts), not a mark the product draws. A brand draws its picture
// for a light ground, and many are a dark mark on nothing, which would be
// lost on a dark one: so its ground stays light in dark too.

export const logoGround = stylex.create({
  /** On a tile or a circle that holds the logo. Its tokens read on their light side, its fallback's too. */
  tile: {
    colorScheme: "light",
    backgroundColor: colors.card,
    color: colors.foreground,
  },
  /** On the picture itself, where it stands bare beside words: a hair of ground around it. */
  bare: {
    boxSizing: "border-box",
    padding: "1px",
    borderRadius: radius.xs,
    colorScheme: "light",
    backgroundColor: colors.card,
  },
});

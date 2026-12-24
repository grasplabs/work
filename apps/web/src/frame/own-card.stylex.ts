import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The page's card as the frame draws it (app-frame.tsx), for a page that
// draws the card itself, marked `data-own-card`: the frame then lends it
// its card, whose own ground and edge go, and the page draws them where it
// wants, as these say they are in the theme it stands in. An App's studio
// does (apps/studio-frame.tsx): its bar on the window's ground, the card
// under it.

export const ownCard = stylex.defineVars({
  /** The card's ground. */
  ground: colors.sidebarCard,
  /** The card's edge, a hairline. */
  edge: colors.sidebarCardBorder,
});

/** The card, for what the frame lays over a page that begins dark, marked `data-night`. */
export const cardMarker = stylex.defineMarker();

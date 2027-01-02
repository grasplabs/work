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

/**
 * How what the frame lays over the card looks: white over a page that is dark
 * in both themes, marked `data-night`. The card sets these from what it holds
 * (app-frame.tsx) and the buttons inherit them. Never a rule on the buttons
 * that asks the card (`stylex.when.ancestor` of a `:has()`): the browser then
 * works out the whole page's styles again on every popup, tooltip and new word.
 */
export const overNight = stylex.defineVars({
  /** The start button's ink. */
  startInk: colors.foreground,
  /** The start button's ink in the sidebar's greys. */
  startQuietInk: colors.sidebarSecondaryForeground,
  /** The start button's fill under a pointer. */
  startHover: colors.sidebarHover,
  /** The chat button's ink. */
  endInk: colors.foreground,
  /** The chat button's fill under a pointer. */
  endHover: colors.accent,
  /** The chat button's fill while pressed. */
  endActive: colors.accentActive,
  /** Whether the chat button stands on a round of its own. */
  endDisc: "none",
});

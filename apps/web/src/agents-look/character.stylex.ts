import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The colours of one teammate, set by its hue (character-hues.ts) and read
// by everything drawn in it: its body, the ground of its card, its name on
// that ground, and what it touches on its screen.

export const hueVars = stylex.defineVars({
  /** Its body. */
  body: colors.mutedForeground,
  /** The light at the top of its body. */
  lit: colors.mutedForeground,
  /** Words in its colour: 4.5:1 and more on `ground` and on every card. */
  ink: colors.foreground,
  /** A soft ground in its colour. */
  ground: colors.muted,
});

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

/** Each colour's body by itself, for a mark drawn without styles (teammate-icon.ts). */
export const bodies = stylex.defineConsts({
  espresso: "light-dark(oklch(0.42 0.055 48), oklch(0.53 0.06 48))",
  coral: "oklch(0.64 0.205 25)",
  tangerine: "oklch(0.7 0.185 47)",
  amber: "oklch(0.77 0.163 74)",
  leaf: "oklch(0.61 0.165 142)",
  mint: "oklch(0.69 0.135 168)",
  cobalt: "oklch(0.55 0.2 262)",
  violet: "oklch(0.56 0.2 295)",
  rose: "oklch(0.68 0.185 355)",
  slate: "light-dark(oklch(0.5 0.032 255), oklch(0.59 0.034 255))",
});

import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// A step's tile, quietly tinted by what kind of step it is, the one place
// a kind shows in colour, on its row on the canvas and at the head of its
// panel alike (workflow-canvas.tsx `toneOf`): what starts the workflow a
// mint wash, an Ask AI step a lavender one, an Ask a person step a warm
// amber one, a step that acts in an app a plain white tile for the app's
// own mark or its logo, and the rest (branch, loop, wait, try, stop) a neutral tile
// with a pine mark. Only tones of Damsko's own, each mixed from a token:
// in dark they follow their tokens, and in forced colours the system
// draws the tile instead.

export const stepTones = stylex.create({
  start: { backgroundColor: colors.iconTileTint, color: colors.mintDeep },
  ai: {
    backgroundColor: `color-mix(in oklab, ${colors.lavender} 10%, ${colors.card})`,
    color: colors.lavender,
  },
  person: { backgroundColor: colors.warningSubtle, color: colors.warning },
  app: { backgroundColor: colors.card, color: colors.foreground },
  // Its logo is a picture: light in dark too (connections/logo-ground.ts).
  logo: {
    colorScheme: "light",
    backgroundColor: colors.card,
    color: colors.foreground,
  },
  plain: {
    backgroundColor: `color-mix(in oklab, ${colors.muted} 70%, ${colors.card})`,
    color: colors.pine,
  },
});

import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What a step's mark is drawn in, on the canvas, in the list a step is
// added from and at the head of its panel alike. The colour is that of the
// group it is added from (step-mark.tsx), a wash with its icon in the
// colour's ink, as Damsko's tinted IconTile is: Grasp's green for what is
// done in an app, lavender for the workflow's own work, amber for what
// chooses its way. The icon alone tells two of a group apart. Where a
// workflow starts and ends the green is solid, so the two hold the flow
// between them. An app's logo stands bare in its own colours. All are
// tokens, so dark follows.

export const stepTones = stylex.create({
  start: { backgroundColor: colors.mintDeep, color: colors.card },
  end: { backgroundColor: colors.mintDeep, color: colors.card },
  apps: {
    backgroundColor: colors.iconTileTint,
    color: colors.iconTileForeground,
  },
  work: {
    backgroundColor: `color-mix(in oklab, ${colors.lavender} 16%, transparent)`,
    color: colors.lavender,
  },
  // Its ink is brown in light: mixed into its own pale ground it stays gold.
  next: {
    backgroundColor: `light-dark(color-mix(in oklab, ${colors.warning} 12%, ${colors.warningSubtle}), color-mix(in oklab, ${colors.warning} 18%, transparent))`,
    color: colors.warning,
  },
  logo: { color: colors.foreground },
  // Whatever its group, one a test's run skipped: it did nothing.
  skipped: { backgroundColor: colors.accent, color: colors.mutedForeground },
});

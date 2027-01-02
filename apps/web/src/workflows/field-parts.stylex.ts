import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * What a field's head reads from the part round it. `toolInk` is the ink of
 * what is done with a field at its head's end (Insert data, Leave empty):
 * among several fields it rests quieter, and comes up to full as its own
 * field is reached for.
 */
export const fieldVars = stylex.defineVars({
  toolInk: colors.mutedForeground,
});

/** A field's head line (`HeadRow`): a note under its name follows what is done with it there. */
export const headRowMarker = stylex.defineMarker();

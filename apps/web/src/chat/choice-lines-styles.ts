import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** A choice in the box's menus, a mode or a thinking level: its name, and what it means on a quiet line under it. */
export const choiceLines = stylex.create({
  both: { display: "grid", gap: "1px" },
  words: {
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
  },
});

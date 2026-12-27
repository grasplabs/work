import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** What the parts of a test's window lay out alike. */
export const testStyles = stylex.create({
  section: { display: "grid", rowGap: space["2"], minWidth: 0 },
  heading: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
  },
  result: {
    minWidth: 0,
    padding: space["3"],
    backgroundColor: colors.muted,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
});

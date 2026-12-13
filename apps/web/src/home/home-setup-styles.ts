import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The layout of Home's setup's parts and rows (home-setup.tsx,
// home-setup-parts.tsx, home-preferences-part.tsx).

export const setupStyles = stylex.create({
  part: { display: "grid", rowGap: space["3"] },
  said: { display: "grid", rowGap: space["1"] },
  // A row stays on one line: the name gives way first, cut with an
  // ellipsis; words that end the row take at most half of it, a button
  // stays whole.
  words: { flexBasis: 0 },
  line: { display: "block" },
  end: { flexShrink: 1, minWidth: 0, maxWidth: "50%" },
});

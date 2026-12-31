import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** What the parts behind a teammate share: how far they stand apart, and a line with something at each end of it. */
export const section = stylex.create({
  box: { gap: space["3"] },
  line: { justifyContent: "space-between", gap: space["4"] },
});

import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** What the sections of a teammate's details share: their box, and a line with something at each end of it. */
export const section = stylex.create({
  box: { gap: space["3"], padding: space["4"] },
  line: { justifyContent: "space-between", gap: space["4"] },
});

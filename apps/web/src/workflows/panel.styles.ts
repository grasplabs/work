import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** What the parts of a panel lay out alike. */
export const panelStyles = stylex.create({
  // Fields with room between them.
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // The rows that open: one quiet list, set off from what decides the step
  // by a single hairline.
  rows: { display: "flex", flexDirection: "column", minWidth: 0 },
});

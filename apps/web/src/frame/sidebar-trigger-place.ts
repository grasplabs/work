import { size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  place: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    width: size.sidebarIconButton,
    height: size.sidebarIconButton,
  },
});

/**
 * Where a page puts the sidebar's button: as large as a mouse has it. A
 * finger's larger one grows evenly round it, so its icon stands in the same
 * spot on every page, level with what is beside it.
 */
export const sidebarTriggerPlace = styles.place;

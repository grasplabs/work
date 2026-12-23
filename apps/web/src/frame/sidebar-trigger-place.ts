import { duration, size } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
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
  corner: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineStart: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
  },
  fade: {
    transitionProperty: "opacity, visibility",
    transitionDuration: motionVars.sidebarFold,
    transitionTimingFunction: duration.easeDrawer,
  },
  away: { opacity: 0, visibility: "hidden" },
});

/**
 * Where a page puts the sidebar's button: as large as a mouse has it. A
 * finger's larger one grows evenly round it, so its icon stands in the same
 * spot on every page, level with what is beside it.
 */
export const sidebarTriggerPlace = styles.place;

/** The button at the page's top corner, at a bar's height, over a page with no bar across it. */
export const sidebarTriggerCorner = styles.corner;

/**
 * The button crossfading with the sidebar's own as it folds, on the fold's
 * own time, so the hand-over has no pop (at once with reduced motion).
 */
export const sidebarTriggerFade = styles.fade;

/** The button out of sight, beside the open sidebar, whose own is in reach. */
export const sidebarTriggerAway = styles.away;

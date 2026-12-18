import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// How the panes of `/agents-look` stand beside each other: the list, what
// is open, and a teammate's details. A window without room for all shows
// the details over the thread, and a phone one pane at a time.

/** Room for the list beside what is open. */
const beside = "@container agents (width >= 44rem)";
/** Room for the list, but the details still lie over the thread. */
const between = "@container agents (44rem <= width < 66rem)";
/** Room for the details beside both. */
const wide = "@container agents (width >= 66rem)";

// The sidebar's own button floats over the page's corner while the sidebar
// is folded or away (frame/calm-page-styles.ts).
const expanded = ':has([data-slot="sidebar"][data-state="expanded"])';

/** The line over a thread, which holds what opens and closes its details. */
const barHeight = "3.5rem";

export const pane = stylex.create({
  root: {
    containerName: "agents",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    // Clipped, not hidden: the light under the composer reaches past the
    // page's end, and nothing may scroll to it.
    overflow: "clip",
  },
  panes: {
    display: "flex",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
  list: {
    boxSizing: "border-box",
    flexDirection: "column",
    flexShrink: 0,
    width: { default: "100%", [beside]: "18rem" },
    minHeight: 0,
    paddingBlockStart: {
      default: size.appShellBar,
      [stylex.when.ancestor(expanded, sidebarWrapperMarker)]: 0,
    },
    borderInlineEndWidth: { default: 0, [beside]: size.hairline },
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  /** The list or what is open: the other is away where only one has room. */
  shown: { display: "flex" },
  awayOnPhone: {
    display: { default: "none", [beside]: "flex" },
  },
  // On a phone, under the buttons the shell lays over both its corners.
  stage: {
    position: "relative",
    boxSizing: "border-box",
    flexDirection: "row",
    paddingBlockStart: { default: size.appShellBar, [beside]: 0 },
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  /** The line over a pane, clear of the button the shell lays over its corner. */
  bar: {
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["3"],
    minHeight: barHeight,
    paddingInlineStart: { default: space["2"], [beside]: space["4"] },
    paddingInlineEnd: {
      default: space["2"],
      [beside]: `calc(${space["3"]} + ${appShellVars.barEndRoom})`,
    },
  },
  back: { display: { default: "inline-flex", [beside]: "none" } },
  details: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    // Over the thread it starts under that line; beside it, it is as tall.
    position: { default: "absolute", [wide]: "relative" },
    insetBlockStart: {
      default: `calc(${size.appShellBar} + ${barHeight})`,
      // Never two that match at once: which of them wins is not set.
      [between]: barHeight,
      [wide]: 0,
    },
    insetBlockEnd: 0,
    insetInlineEnd: 0,
    zIndex: 5,
    width: { default: "100%", [beside]: "20rem" },
    minHeight: 0,
    backgroundColor: colors.background,
    borderBlockStartWidth: { default: size.hairline, [wide]: 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  /** What scrolls in a pane of its own, and holds whatever it lays out of sight. */
  scroll: {
    position: "relative",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
});

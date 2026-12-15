import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Only an expanded desktop sidebar holds its own trigger. When folded or
// replaced by a sheet, the trigger floats above the page, below any banners.
const EXPANDED = ':has([data-slot="sidebar"][data-state="expanded"])';

export const calmPageStyles = stylex.create({
  clearance: {
    marginBlockStart: {
      default: space["6"],
      [stylex.when.ancestor(EXPANDED, sidebarWrapperMarker)]: 0,
    },
  },
  // Use the room PageWithPanel reserves for the chat button. The gap
  // beside it also goes to zero when the shell has no button.
  heading: {
    marginInlineEnd: {
      default: null,
      [stylex.when.ancestor(EXPANDED, sidebarWrapperMarker)]:
        `calc(${appShellVars.barEndRoom} + min(${appShellVars.barEndRoom}, ${space["3"]}))`,
    },
  },
  skeletonOffset: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // The way back's arrow on the page's edge, its empty rim hanging out past it.
  backPill: { marginInlineStart: `calc(-1 * ${space["3"]})` },
  backRow: {
    display: "flex",
    alignItems: "center",
    paddingBlockStart: space["7"],
    paddingInline: size.appShellPageInline,
  },
});

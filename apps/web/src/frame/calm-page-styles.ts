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
  // At the normal top inset, actions on the first line share the corner
  // with the chat toggle. Keep the rest of the page at its full width.
  heading: {
    marginInlineEnd: {
      default: null,
      [stylex.when.ancestor(
        `${EXPANDED}:has([data-slot="chat-toggle"])`,
        sidebarWrapperMarker
      )]: `calc(${size.sidebarIconButton} + ${space["3"]})`,
    },
  },
  skeletonOffset: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  crumbBand: {
    display: "flex",
    alignItems: "center",
    paddingBlockStart: {
      default: `calc(${size.appShellBar} + ${space["2"]})`,
      [stylex.when.ancestor(EXPANDED, sidebarWrapperMarker)]: space["6"],
    },
    paddingInline: size.appShellPageInline,
  },
});

import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Only an expanded desktop sidebar holds its own trigger. When folded or
// replaced by a sheet, the trigger floats above the page, below any banners.
const EXPANDED = ':has([data-slot="sidebar"][data-state="expanded"])';

/** Moves a page's first line, so high, up from the page's own room to the middle of a bar. */
const atBarFor = (height: string) =>
  `calc((${size.appShellBar} - ${height}) / 2 - ${space["7"]})`;
/** From a page's edge to what stands beside the sidebar's button there, a pill's own room in it. */
const AFTER_TRIGGER = `((${size.sidebarIcon} + ${size.sidebarIconButton}) / 2 + ${space["2"]} + ${space["3"]})`;
/** The room of the chat's button and a gap; none where the shell has no such button. */
const CHAT_BUTTON = `(${appShellVars.barEndRoom} + min(${appShellVars.barEndRoom}, ${space["3"]}))`;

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
        `calc(${CHAT_BUTTON})`,
    },
  },
  // Tabs that are a page's first line stand where another has its bar: on one
  // line with the chat's button and the sidebar's, beside that while it is there,
  // and else as far from the card's side as from its top.
  tabs: {
    marginBlockStart: atBarFor(size.controlDefault),
    marginInlineStart: {
      default: `calc(${AFTER_TRIGGER})`,
      [stylex.when.ancestor(EXPANDED, sidebarWrapperMarker)]:
        `calc(-1 * ${space["1"]})`,
    },
    marginInlineEnd: `calc(${CHAT_BUTTON})`,
  },
  // On a phone what goes with them has a line of its own under them, as wide as the page.
  tabsAlone: {
    marginBlockStart: {
      default: atBarFor(size.controlDefault),
      [media.maxSm]: atBarFor(size.controlSm),
    },
  },
  underTabs: {
    flexShrink: { default: null, [media.maxSm]: 0 },
    marginInlineStart: {
      default: "auto",
      [media.maxSm]: `calc(-1 * ${AFTER_TRIGGER})`,
    },
    width: {
      default: null,
      [media.maxSm]: `calc(100% + ${AFTER_TRIGGER} + ${CHAT_BUTTON})`,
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

// Sidebar's markers. StyleX resolves a marker only when it is imported straight from a .stylex.ts
// file, so they live here, beside sidebar.tsx.
import * as stylex from "@stylexjs/stylex";

import { duration } from "../lib/tokens.stylex";

/**
 * The sidebar itself, marked so its parts follow its state (`data-state`, `data-collapsible`) from
 * its attributes alone: the head script (`sidebarStateScript`) sets them before React wakes.
 */
export const sidebarMarker = stylex.defineMarker();

/** A menu item, marked so its action shows while the pointer or focus is anywhere on the item. */
export const sidebarMenuItemMarker = stylex.defineMarker();

/**
 * The row the sidebar and the page stand in (SidebarProvider's), marked so a part in the page
 * follows the sidebar's state from its attribute alone (`data-sidebar-state`), before React wakes: a
 * fold in the page's bar that shows only while the sidebar is folded away. Never asked by `:has()`
 * what it holds: the browser would work out the whole page's styles again on every change in it.
 */
export const sidebarWrapperMarker = stylex.defineMarker();

/**
 * How long a row's hover fill, its ink and its action take to change, set on the menu item so the
 * row and its action change in the same frame: at once while the pointer or focus comes onto the
 * item, and `sidebar-row-leave` as they go (0s with reduced motion). A transition takes its time
 * from the state it enters, so the fill never trails the pointer.
 */
export const sidebarRowVars = stylex.defineVars({
  fade: {
    default: duration.sidebarRowLeave,
    "@media (prefers-reduced-motion: reduce)": "0s",
  },
});

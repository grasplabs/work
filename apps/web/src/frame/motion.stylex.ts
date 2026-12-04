import * as stylex from "@stylexjs/stylex";

// The sidebar's glide (sidebar-glide.ts), proposed for Damsko, which has no
// drawer curve yet: a strong ease-out for what fades, a curve of its own for
// the page moving like a drawer. The glide takes 300 ms, AGENTS.md's most and
// Damsko's `duration.open`, written out because the glide's animation reads it
// as a number. When Damsko has these, this file goes.
export const motion = stylex.defineConsts({
  /** What fades in or out: a strong ease-out. */
  easeOut: "cubic-bezier(0.23, 1, 0.32, 1)",
  /** The page gliding over the sidebar, as a drawer moves. */
  easeDrawer: "cubic-bezier(0.32, 0.72, 0, 1)",
  /** The glide's whole move. */
  drawer: "300ms",
  /** The sidebar's content fading: done well before the page lands. */
  fade: "250ms",
  /** A card snapping into place, a bar moving between places. */
  snap: "250ms",
});

import * as stylex from "@stylexjs/stylex";

// The sidebar's glide (sidebar-glide.ts), proposed for Damsko, which has no
// drawer curve yet: a strong ease-out for what fades, a curve of its own for
// the page moving like a drawer. The glide takes 450 ms, past AGENTS.md's
// 300 ms: the page crosses the sidebar's whole width, and at 300 ms it reads
// as a jump. When Damsko has these, this file goes.
export const motion = stylex.defineConsts({
  /** What fades in or out: a strong ease-out. */
  easeOut: "cubic-bezier(0.23, 1, 0.32, 1)",
  /** The page gliding over the sidebar, as a drawer moves. */
  easeDrawer: "cubic-bezier(0.32, 0.72, 0, 1)",
  /** The glide's whole move. */
  drawer: "450ms",
  /** The sidebar's content fading: done well before the page lands. */
  fade: "250ms",
});

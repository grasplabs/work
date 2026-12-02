import * as stylex from "@stylexjs/stylex";

// Motion for the concept (concept/workflow-canvas only), proposed for
// Damsko: ease-out for everything that enters or leaves, a curve of its own
// for drawers and sheets, never ease-in for the interface. Damsko's own
// curves are an ease-in-out and a spring, and its times stop at 300 ms; a
// drawer here takes 450 ms, past AGENTS.md's 300 ms, which the person chose
// for the sidebar's glide. When Damsko has these, this file goes.
export const motion = stylex.defineConsts({
  /** Enter and leave: a strong ease-out. */
  easeOut: "cubic-bezier(0.23, 1, 0.32, 1)",
  /** Drawers, sheets and the page gliding over the sidebar. */
  easeDrawer: "cubic-bezier(0.32, 0.72, 0, 1)",
  /** A drawer's or a sheet's whole move. */
  drawer: "450ms",
  /** A fade that goes with a drawer: done well before it lands. */
  fade: "250ms",
  /** A card snapping into place, a bar moving between places. */
  snap: "250ms",
});

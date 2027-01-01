import * as stylex from "@stylexjs/stylex";

// Where the open step's panel, or a tool's window (panel-place.ts
// `useCanvasDock`), stands on a workflow's canvas, for what makes room for
// it: over the full-bleed canvas at its right edge where the canvas is
// 720px wide, itself 420px wide and 12px in from its edges; else a sheet over the
// canvas's foot, 8px in from its edges and at most 60% of its height.

export const canvasDock = stylex.defineConsts({
  docked: "@container workflow-canvas (width >= 720px)",
  /** It docks, with no room left beside it for the bar at the canvas's foot between its two arrows. */
  snug: "@container workflow-canvas (720px <= width < 880px)",
  width: "420px",
  room: "12px",
  /** How far from the canvas's right edge it reaches. */
  reach: "432px",
  /** What keeps the canvas's own controls clear of it. */
  clear: "calc(432px + 1rem)",
  sheetRoom: "8px",
  sheetMost: "60%",
});

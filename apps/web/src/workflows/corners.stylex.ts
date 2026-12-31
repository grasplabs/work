import * as stylex from "@stylexjs/stylex";

// The corners of a workflow's canvas and its step panel: plain round arcs,
// and wherever one thing stands in another, the inner corner is the outer
// less the room between them, so the two run round one middle.

export const corners = stylex.defineConsts({
  /** A field in the step panel, and a list or well that stands with its fields. */
  field: "8px",
  /** The step panel, and a block of steps on the canvas: a field's corner plus the 16px the panel keeps round its fields. */
  panel: "24px",
  /** A step's card in a block: the block's corner less the 8px round its cards (canvas-layout.ts `STAGE_PAD`). */
  card: "16px",
});

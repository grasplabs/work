import * as stylex from "@stylexjs/stylex";

/**
 * How wide what opens from a step's panel is (a menu, a list to choose from):
 * as its words, up to a panel's width. It opens inside the canvas, so its
 * corners are those set there (workflow-flow.tsx).
 */
export const popup = stylex.create({
  compact: { minWidth: "8rem", maxWidth: "min(20rem, 100vw - 2rem)" },
});

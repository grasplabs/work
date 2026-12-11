// The docked panels' open margin (panels.tsx `docked`): no card of their own beside the page, their
// words on the window's ground, the gutter's engraved seam their only edge.
import * as stylex from "@stylexjs/stylex";

/**
 * How far the box at the panels' foot stands in from their sides and foot (chat-body.tsx `footer`).
 * The page's room everywhere (the token app-shell-page-inline); docked, the panels set it to the
 * room that puts the box as far from the seam as from the window's end and foot.
 */
export const panelFoot = stylex.defineVars({
  room: "var(--damsko-app-shell-page-inline)",
});

/** The gutter that resizes the panels: its seam and grip light up while it is hovered, held or focused. */
export const gutterMarker = stylex.defineMarker();

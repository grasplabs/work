// The App card's marker and its own values: the card lifts and rings when it is hovered or its
// link has focus. The values are the card's alone, so they live beside it, not in Damsko's tokens;
// each is built from Damsko's.
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const cardMarker = stylex.defineMarker();

/** The card's own measures and shadows. */
export const appCard = stylex.defineVars({
  /** The stage over the plate: a gallery print's, taller than a screen, so the window has room to peek. */
  ratio: "5 / 4",
  /** The card's corner, a squircle. */
  corner: "18px",
  /** The app window's top corner inside the stage. */
  windowCorner: "10px",
  /** How far the window stands in from the stage's top and start: a share of its width (cqi). */
  inset: "9cqi",
  /** How far the window runs on past the stage's end, which crops it: a peek into a living App. */
  bleed: "-4cqi",
  /** The window standing on its ground. */
  windowLift: `0 0 0 1px ${colors.borderStrongColor}, 0 1px 2px ${colors.shadowColorFaint}, 0 22px 40px -18px ${colors.shadowColorSoft}`,
  /** The card at rest: a whisper of shadow under its edge. */
  rest: `0 1px 2px ${colors.shadowColorFaint}`,
  /** The card lifted under the pointer. */
  lift: `0 18px 36px -20px ${colors.shadowColorSoft}`,
  /** How far the card rises under the pointer. */
  rise: "-3px",
});

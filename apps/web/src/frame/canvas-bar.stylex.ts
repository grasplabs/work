import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Where the groups floating over a canvas stand (canvas-bar.tsx), for what
// the canvas lays over its own corners, such as a workflow's Undo and Redo
// and its open step's panel. On a narrow window they are centred on the
// line of the chat's button, which the frame lays at the card's end there
// (app-frame.tsx).

/** A floating group's height: a small control and the padding round it. */
const GROUP = `(${size.controlSm} + 2 * ${space["1"]})`;
const NARROW_TOP = `(${size.appShellBar} - ${GROUP}) / 2`;

export const canvasBar = stylex.defineVars({
  height: `calc(${GROUP})`,
  top: space["4"],
  topNarrow: `calc(${NARROW_TOP})`,
  /** The line under the floating groups, a gap below them. */
  under: `calc(${space["4"]} + ${GROUP} + ${space["2"]})`,
  underNarrow: `calc(${NARROW_TOP} + ${GROUP} + ${space["2"]})`,
});

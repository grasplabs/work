import { size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What the frame says of itself (app-frame.tsx) to what lies beside the
// page's card, or over the window round it.

export const frameVars = stylex.defineVars({
  /**
   * How far down the window a studio's stage (studio-frame.tsx) starts now:
   * under the notices across the card's top and the studio's bar, as many
   * rows as that has.
   */
  stageTop: "0px",
  /**
   * Where what reaches along the page's end starts, the chat's edge and the
   * panels' handle: the window's top, but beside a studio its stage's, clear
   * of the bar's last control. The frame says so, which knows a studio is
   * there, never a rule on them that asks what the whole page holds
   * (`stylex.when.ancestor` of a `:has()`): the browser would work out the
   * page's styles again on every popup, tooltip and new word.
   */
  edgeTop: "0px",
  /** The same for the handle under a finger, which it catches up to 9px off. */
  touchEdgeTop: "0px",
  /** Where the chat edge's mist starts in it: inside the card's own line, or the stage's. */
  mistTop: `calc(${size.sidebarCardGap} + ${size.hairline})`,
});

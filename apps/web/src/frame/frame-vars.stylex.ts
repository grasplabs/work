import { size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What the frame says of itself (app-frame.tsx) to what lies beside the
// page's card, or over the window round it.

export const frameVars = stylex.defineVars({
  /**
   * Where what reaches along the page's end starts, the chat's edge and the
   * panels' handle: the window's top, but beside a studio (studio-frame.tsx)
   * its stage's, under the notices and the studio's bar, as many rows as
   * that has, clear of the bar's last control. The frame says so, which knows
   * a studio is there, never a rule on them that asks what the whole page
   * holds (`stylex.when.ancestor` of a `:has()`): the browser would work out
   * the page's styles again on every popup, tooltip and new word.
   */
  edgeTop: "0px",
  /** The same under a finger, a little lower: the handle catches touches up to 9px away. */
  touchEdgeTop: "0px",
  /** Where the chat edge's mist starts in it: inside the card's own line, or the stage's. */
  mistTop: `calc(${size.sidebarCardGap} + ${size.hairline})`,
});

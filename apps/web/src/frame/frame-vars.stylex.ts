import * as stylex from "@stylexjs/stylex";

// What the frame says of itself (app-frame.tsx) to what lies beside the
// page's card, or over the window round it.

export const frameVars = stylex.defineVars({
  /**
   * How far down the window a studio's stage (studio-frame.tsx) starts now:
   * under the notices across the card's top and the studio's bar, as many
   * rows as that has. What reaches along the stage, the chat's edge and the
   * panels' handle, starts there too, clear of the bar's last control.
   */
  stageTop: "0px",
});

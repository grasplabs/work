// What stands over a log, set round the scroller by the page that puts it there.
import * as stylex from "@stylexjs/stylex";

export const messageScrollerVars = stylex.defineVars({
  /**
   * How high something floats over the log's foot, such as the box to write in: rows scroll on
   * behind it, and the last one comes to rest above it.
   */
  foot: "0px",
});

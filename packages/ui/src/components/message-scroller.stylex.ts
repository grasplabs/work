// How a log fades at an edge with rows past it, as the stops of a gradient from its top to its foot.
// A page sets them round the scroller where something else ends the rows, such as a bar that floats
// over the log's top.
import * as stylex from "@stylexjs/stylex";

import { space } from "../lib/tokens.stylex";

export const messageScrollerVars = stylex.defineVars({
  /** From the top edge down: short, so the first readable line stays clear. */
  fadeTop: `transparent, rgb(0 0 0 / 20%) ${space["1"]}, rgb(0 0 0 / 60%) ${space["2"]}, rgb(0 0 0 / 90%) ${space["3"]}, black ${space["4"]}`,
  /** Down to the foot: gone just before it, so no row touches the box under the log or stands beside its round corners. */
  fadeBottom: `black calc(100% - ${space["12"]}), rgb(0 0 0 / 65%) calc(100% - ${space["8"]}), rgb(0 0 0 / 30%) calc(100% - ${space["6"]}), rgb(0 0 0 / 8%) calc(100% - ${space["4"]}), transparent calc(100% - ${space["2"]})`,
});

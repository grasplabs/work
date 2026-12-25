// How a log fades at an edge with rows past it, as the stops of a gradient from its top to its foot.
// A page sets them round the scroller where something else ends the rows: a bar that floats over
// the log's top, or a box they run up to (`"black, black"` for no fade).
import * as stylex from "@stylexjs/stylex";

import { space } from "../lib/tokens.stylex";

export const messageScrollerVars = stylex.defineVars({
  /** From the top edge down: short, so the first readable line stays clear. */
  fadeTop: `transparent, rgb(0 0 0 / 20%) ${space["1"]}, rgb(0 0 0 / 60%) ${space["2"]}, rgb(0 0 0 / 90%) ${space["3"]}, black ${space["4"]}`,
  /** Down to the foot. */
  fadeBottom: `black calc(100% - ${space["6"]}), transparent`,
  /** The `inset-block-end` of a row's own part that stays at the log's foot (`data-stays-at-foot`, sticky): outside a log it stays nowhere. */
  foot: "auto",
  /** The room such a part takes there. */
  footRoom: "0px",
  /** The `visibility` of a jump that has somewhere to go. */
  jump: "visible",
});

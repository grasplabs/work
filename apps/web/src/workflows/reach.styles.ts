import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * A tool of a row that is there for whoever reaches for the row: pointed
 * at, or in it by the keyboard; always where nothing points, and while what
 * it opened is open. The row carries `stylex.defaultMarker()`.
 */
export const reach = stylex.create({
  tool: {
    display: "inline-flex",
    alignItems: "center",
    opacity: {
      default: 1,
      [media.hover]: {
        default: 0,
        ":focus-within": 1,
        ":has([aria-expanded=true])": 1,
        [stylex.when.ancestor(":hover")]: 1,
        [stylex.when.ancestor(":focus-within")]: 1,
      },
    },
  },
});

import { radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { ground } from "./interview.stylex.ts";

// The grounds and edges of the interview, as Home's contrast tray has them:
// a soft tray on the page, and in it blocks with the same hairline, white by
// day and a clear step over the tray by night. Nothing here is coloured:
// the only accents are Stephen himself and the one button.

const edge = {
  borderWidth: size.hairline,
  borderStyle: "solid",
  borderColor: ground.edge,
  cornerShape: radius.shape,
} as const;

export const surface = stylex.create({
  /** What holds the blocks. */
  tray: {
    ...edge,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    boxSizing: "border-box",
    minWidth: 0,
    padding: space["2"],
    backgroundColor: ground.tray,
    borderRadius: radius["2xl"],
  },
  /** A block in the tray. */
  block: {
    ...edge,
    boxSizing: "border-box",
    minWidth: 0,
    backgroundColor: ground.block,
    borderRadius: radius.lg,
  },
  /** A part of a block that steps back in it. */
  recessed: {
    ...edge,
    boxSizing: "border-box",
    minWidth: 0,
    backgroundColor: ground.recessed,
    borderRadius: radius.lg,
  },
});

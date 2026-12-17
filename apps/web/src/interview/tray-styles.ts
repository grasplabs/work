import { media, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { ground } from "./interview.stylex.ts";

// The grounds and edges of the interview, as Home's contrast tray has them:
// a soft tray on the page, and in it blocks with the same hairline, white by
// day and a clear step over the tray by night. Nothing here is coloured:
// the only accents are Stephen himself and the one button.
// A phone has no tray (Ruben, 2026-12-17): boxes in a box leave what is read
// hardly any room there. The screen is the page itself, from edge to edge.

/** A hairline from the tray's size up; none on a phone. */
const trayEdge = { default: 0, [media.sm]: size.hairline };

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
    borderWidth: trayEdge,
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    boxSizing: "border-box",
    minWidth: 0,
    padding: { default: 0, [media.sm]: space["2"] },
    backgroundColor: { default: "transparent", [media.sm]: ground.tray },
    borderRadius: { default: 0, [media.sm]: radius["2xl"] },
  },
  /** A block in the tray; on a phone a part of the page. */
  block: {
    ...edge,
    borderWidth: trayEdge,
    boxSizing: "border-box",
    minWidth: 0,
    backgroundColor: { default: "transparent", [media.sm]: ground.block },
    borderRadius: { default: 0, [media.sm]: radius.lg },
  },
});

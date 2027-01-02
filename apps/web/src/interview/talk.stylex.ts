import * as stylex from "@stylexjs/stylex";

import { face } from "./face.stylex.ts";

// Where the talk puts things: Stephen across from them, the transcript on the
// window's own edge beside him. Where there is no room beside, as on a phone,
// the room is all his, and the transcript comes over it when they ask for it.
// His side of it is worked out in stage/stephen.ts (`paneWide`).

export const fits = stylex.defineConsts({
  /** No room for the transcript beside him. */
  narrow: "@container interview (width < 760px)",
  /** The smallest phones: what stands in the header and the pill stands closer. */
  tight: "@container interview (width < 360px)",
  /** A keyboard, or a phone on its side, takes most of the height. */
  low: "@container interview (height < 36rem)",
});

export const room = stylex.defineConsts({
  paneWide: "min(470px, 38cqw)",
  /** How far the transcript goes on behind the box, on a phone. */
  behindBox: "38px",
});

/** What he tells about in the guide lights up where it is. */
export const pointed = stylex.create({
  at: {
    boxShadow: `0 0 0 2px ${face.mark}, 0 0 70px -4px rgb(70 54 214 / 0.55)`,
  },
});

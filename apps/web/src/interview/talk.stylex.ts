import * as stylex from "@stylexjs/stylex";

import { face } from "./face.stylex.ts";

// Where the talk puts things: Stephen across from them, the transcript on the
// window's own edge beside him, under him where there is no room beside. His
// side of it is worked out in stage/stephen.ts (`paneWide`, `paneHigh`).

export const fits = stylex.defineConsts({
  /** No room for the transcript beside him. */
  narrow: "@container interview (width < 760px)",
  /** A keyboard, or a phone on its side, takes most of the height. */
  low: "@container interview (height < 36rem)",
});

export const room = stylex.defineConsts({
  paneWide: "min(470px, 38cqw)",
  paneHigh: "calc(40cqh + 76px)",
  /** How far the transcript goes on behind the box, on a phone. */
  behindBox: "38px",
});

/** What he tells about in the guide lights up where it is. */
export const pointed = stylex.create({
  at: {
    boxShadow: `0 0 0 2px ${face.mark}, 0 0 70px -4px rgb(70 54 214 / 0.55)`,
  },
});

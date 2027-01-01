import * as stylex from "@stylexjs/stylex";

/**
 * The colours of the interview: one light room, whoever's theme it is. Deep
 * indigo ink on white glass, so what is said reads the same over every
 * feeling the room takes on (stage/feels.ts).
 */
export const face = stylex.defineConsts({
  ink: "#17164a",
  /** Words that say less: 4.5:1 on the glass over the room. */
  soft: "rgb(38 38 94 / 0.78)",
  /** What there is to press. */
  pill: "#1d1b57",
  pillLit: "#2a2778",
  /** What matters in what they said, and what is chosen. */
  mark: "#4636d6",
  glass: "rgb(255 255 255 / 0.66)",
  glassFirm: "rgb(255 255 255 / 0.84)",
  /** What covers the whole screen, on a phone. */
  sheet: "#fbfbff",
  /** The light on the glass's edge. */
  edge: "inset 0 0 0 1px rgb(255 255 255 / 0.9)",
  lift: "0 40px 90px -50px rgb(30 30 120 / 0.7)",
  blur: "blur(30px)",
  /** A quiet place to press, on the glass. */
  touch: "rgb(90 100 210 / 0.12)",
  touchLit: "rgb(90 100 210 / 0.2)",
  /** What he says, and what they say. */
  his: "#e9e9f1",
  theirs: "#e4e7ff",
  /** The room before it is drawn, and where it can't be. */
  ground: "#e8ebff",
  /** The last minutes. */
  late: "#a8420f",
});

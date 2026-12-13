// The source card's marker and its own values: a white card holding a pocket
// in a thin matte, its ground a calm wash (frame/card-backdrop.tsx), with a
// miniature sheet of the source tucked in it. The proportions are the skill
// card's, so the Brain's libraries read as one; each colour is built from
// Damsko's.
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const sourceCardMarker = stylex.defineMarker();

/** The card's own measures and shadows. */
export const sourceCard = stylex.defineVars({
  /** The card's corner: a piece of paper rather than a picture. */
  corner: "14px",
  /** The matte between the card's edge and its pocket. */
  matte: "6px",
  /** The pocket's corner, inside the matte. */
  pocketCorner: "9px",
  /** The pocket: a little wider than high. */
  ratio: "5 / 4",
  /** How far the sheet stands in from the pocket's top and sides. */
  sheetInset: "15px",
  /** How far the sheet runs on past the pocket's foot, which crops it. */
  sheetRunOn: "-14px",
  /** The sheet's top corners. */
  sheetCorner: "7px",
  /** The card's edge and its rest on the page. */
  edge: `0 0 0 1px ${colors.border}, 0 1px 2px ${colors.shadowColorFaint}`,
  /** The card lifted under the pointer. */
  lift: `0 0 0 1px ${colors.border}, 0 12px 24px -16px ${colors.shadowColorSoft}`,
  /** The sheet's own edge: a crisp line of ink, so the paper stands off its pocket. */
  sheetEdge: `color-mix(in oklab, ${colors.foreground} 12%, transparent)`,
  /** The sheet standing in its pocket. */
  sheetLift: `0 1px 2px ${colors.shadowColorFaint}, 0 12px 28px -12px ${colors.shadowColorSoft}`,
  /** The pocket's rim and the shade at its foot, over the sheet. */
  pocketRim: `inset 0 0 0 1px ${colors.border}, inset 0 -10px 14px -12px color-mix(in oklab, ${colors.pine} 25%, transparent)`,
  /** The miniature's words: a mini heading and its lines. */
  headingSize: "8.5px",
  headingLine: "10px",
  lineSize: "6.5px",
  lineLine: "8.5px",
  /** How far the sheet glides up out of its pocket under the pointer. */
  sheetRise: "-6px",
  /** How far the card rises under the pointer. */
  rise: "-2px",
});

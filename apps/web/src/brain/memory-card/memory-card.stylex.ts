// The memory card's marker and its own values: a white card that holds a pocket in a thin matte,
// with a miniature dossier of what the Brain remembers tucked in it, as the skill card's. The
// values are the card's alone, so they live beside it, not in Damsko's tokens; each colour is
// built from Damsko's.
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const memoryCardMarker = stylex.defineMarker();

/** The card's own measures, shadows and edges. */
export const memoryCard = stylex.defineVars({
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
  /** Sources disagree on something here: a warm hairline. */
  contestedEdge: `0 0 0 1px color-mix(in oklab, ${colors.warning} 36%, ${colors.border}), 0 1px 2px ${colors.shadowColorFaint}`,
  /** The card lifted under the pointer. */
  lift: `0 0 0 1px ${colors.border}, 0 12px 24px -16px ${colors.shadowColorSoft}`,
  contestedLift: `0 0 0 1px color-mix(in oklab, ${colors.warning} 36%, ${colors.border}), 0 12px 24px -16px ${colors.shadowColorSoft}`,
  /** The sheet's own edge: a crisp line of ink, so the paper stands off its pocket. */
  sheetEdge: `color-mix(in oklab, ${colors.foreground} 12%, transparent)`,
  /** The sheet standing in its pocket. */
  sheetLift: `0 1px 2px ${colors.shadowColorFaint}, 0 12px 28px -12px ${colors.shadowColorSoft}`,
  /** The pocket's own rim and the shade at its foot, over the sheet. */
  pocketRim: `inset 0 0 0 1px ${colors.border}, inset 0 -10px 14px -12px color-mix(in oklab, ${colors.pine} 25%, transparent)`,
  /** A memory sheet's edge behind the top one. */
  stackEdge: `0 0 0 1px ${colors.borderStrongColor}`,
  /** The miniature's words: a quiet label, a mini heading, and its lines. */
  labelSize: "6px",
  headingSize: "8.5px",
  headingLine: "10px",
  lineSize: "6.5px",
  lineLine: "8.5px",
  bullet: "2.5px",
  /** How far the sheet glides up out of its pocket under the pointer, and the edges behind it. */
  sheetRise: "-6px",
  edgeRise: "-7px",
  edgeRiseFar: "-9px",
  /** How far the card rises under the pointer. */
  rise: "-2px",
});

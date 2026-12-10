// The skill card's marker and its own values: a white card that holds a pocket in a thin matte, on
// the card ground (frame/card-backdrop.tsx), with a miniature sheet of the skill tucked in it. The
// values are the card's alone, so they live beside it, not in Damsko's tokens; each colour is built
// from Damsko's.
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const skillCardMarker = stylex.defineMarker();

/** The card's own measures, shadows and grounds. */
export const skillCard = stylex.defineVars({
  /** The card's corner: smaller than an App card's, a piece of paper rather than a picture. */
  corner: "14px",
  /** The matte between the card's edge and its pocket. */
  matte: "6px",
  /** The pocket's corner, inside the matte. */
  pocketCorner: "9px",
  /** The pocket: wider than high, so a library of dozens shows many cards at once. */
  ratio: "3 / 2",
  /** How far the sheet stands in from the pocket's top and sides. */
  sheetInset: "14px",
  /** How far the sheet runs on past the pocket's foot, which crops it. */
  sheetRunOn: "-14px",
  /** The sheet's top corners. */
  sheetCorner: "7px",
  /** The card's edge and its rest on the page. */
  edge: `0 0 0 1px ${colors.border}, 0 1px 2px ${colors.shadowColorFaint}`,
  /** The card lifted under the pointer. */
  lift: `0 0 0 1px ${colors.border}, 0 12px 24px -16px ${colors.shadowColorSoft}`,
  /** A draft's edge: a breath of the warning's amber. */
  draftEdge: `0 0 0 1px color-mix(in oklab, ${colors.warning} 28%, ${colors.border})`,
  /** The sheet's own edge: a crisp line of ink, so the paper stands off its pocket. */
  sheetEdge: `color-mix(in oklab, ${colors.foreground} 12%, transparent)`,
  /** The sheet standing in its pocket. */
  sheetLift: `0 1px 2px ${colors.shadowColorFaint}, 0 12px 28px -12px ${colors.shadowColorSoft}`,
  /** The pocket's own rim and the shade at its foot, over the sheet. */
  pocketRim: `inset 0 0 0 1px ${colors.border}, inset 0 -10px 14px -12px ${colors.shadowColorSoft}`,
  /** An earlier version's edge behind the sheet. */
  stackEdge: `0 0 0 1px ${colors.borderStrongColor}`,
  /** A draft's sheet: its edge dashed in amber, not yet the skill's own. */
  draftLine: `color-mix(in oklab, ${colors.warning} 55%, transparent)`,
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

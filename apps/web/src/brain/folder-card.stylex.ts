// The Library's folder card's marker and its own values (folder-card.tsx): a folder's back wall
// with its tab, two sheets of paper tucked in it, and the front flap over them. The values are the
// card's alone, so they live beside it, not in Damsko's tokens; each colour is built from Damsko's,
// so the folder reads in light and dark alike, as the overview's page cards do (page-card.stylex.ts).
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const folderCardMarker = stylex.defineMarker();

/** The folder's own measures, shadows and grounds. */
export const folderCard = stylex.defineVars({
  /** The folder's corner, a little tighter than a page card's, as stiff board is. */
  corner: "12px",
  /** The front flap's corner. */
  flapCorner: "10px",
  /** The tab's height over the back wall's top. */
  tabHeight: "9px",
  /** The tab's width along the back wall. */
  tabWidth: "42%",
  /** The tab's top corners: the end one rounder, so the tab rises out of the wall softly. */
  tabCorner: "6px",
  tabCornerEnd: "10px",
  /** How much of the back wall shows over the front flap, where the papers peek out. */
  mouth: "14px",
  /** How far each sheet stands in from the folder's sides, the one behind further. */
  paperInsetBack: "18px",
  paperInsetFront: "11px",
  /** How far below the back wall's top each sheet's edge stands, the one behind higher. */
  paperDropBack: "4px",
  paperDropFront: "8px",
  /** How far each sheet fans up out of the folder under the pointer. */
  paperRiseBack: "-3px",
  paperRiseFront: "-2px",
  /** The back wall: the deepest tint, behind everything. */
  wall: `color-mix(in oklab, ${colors.pine} 12%, ${colors.card})`,
  /** The front flap: lighter than the wall, so the folder has depth. */
  flap: `color-mix(in oklab, ${colors.pine} 5%, ${colors.card})`,
  /** The papers: white in light, a raised paper tone in dark, the lightest in the folder. */
  paper: `light-dark(${colors.card}, color-mix(in oklab, ${colors.foreground} 14%, ${colors.card}))`,
  /** The papers' edge: a crisp line of ink, as a page card's sheet has. */
  paperEdge: `color-mix(in oklab, ${colors.foreground} 12%, transparent)`,
  /** The wall's rest on the page. */
  edge: `0 1px 2px ${colors.shadowColorFaint}`,
  /** The folder lifted under the pointer. */
  lift: `0 12px 24px -16px ${colors.shadowColorSoft}`,
  /** The flap's light along its rim, and the soft shade it casts up onto the papers. */
  flapRim: `inset 0 1px 0 color-mix(in oklab, ${colors.card} 70%, transparent), 0 -1px 3px -1px ${colors.shadowColorFaint}`,
});

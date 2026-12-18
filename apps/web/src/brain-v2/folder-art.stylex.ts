// The folder a tile of the library draws (folder-art.tsx), in the colours Ruben chose it in: a
// tabbed board folder in a quiet grey-green, its sheets of paper, and the shade it casts. They are
// the drawing's alone, so they live beside it, not in Damsko's tokens.
import * as stylex from "@stylexjs/stylex";

/** On the tile: its drawing answers to a pointer over it. */
export const folderTileMarker = stylex.defineMarker();

export const folderArt = stylex.defineVars({
  wallTop: "light-dark(#d5dcd5, #48554e)",
  wallFoot: "light-dark(#bbc8bf, #283c33)",
  flapTop: "light-dark(#f5f6ef, #38483e)",
  flapFoot: "light-dark(#e6e9df, #2d3b34)",
  edge: "light-dark(#2d4d3959, #d4e4dc36)",
  light: "light-dark(#ffffff80, #ffffff13)",
  sheet: "light-dark(#ffffff, #c9dcd5)",
  sheetBehind: "light-dark(#eaf2ed, #9ab7aa)",
  sheetShade: "light-dark(#15362929, #08130e77)",
  rule: "light-dark(#13302738, #f0f7f23d)",
  print: "#3f7261",
  shade: "light-dark(#13352820, #00000044)",
});

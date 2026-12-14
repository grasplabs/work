// Command's marker. StyleX resolves a marker only when it is imported straight from a .stylex.ts
// file, so it lives here, beside command.tsx.
import * as stylex from "@stylexjs/stylex";

/** A command's row, marked so its More can answer a pointer anywhere on the row. */
export const commandRowMarker = stylex.defineMarker();

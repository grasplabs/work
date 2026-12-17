import * as stylex from "@stylexjs/stylex";

/** The grounds of the interview's tray and its blocks (tray-styles.ts), from Damsko's own. */
export const ground = stylex.defineConsts({
  tray: "var(--damsko-muted)",
  edge: "var(--damsko-border)",
  /** White by day, a clear step over the tray by night. */
  block:
    "light-dark(var(--damsko-card), color-mix(in oklab, var(--damsko-card) 94%, var(--damsko-foreground)))",
  recessed: "light-dark(var(--damsko-muted), var(--damsko-card))",
});

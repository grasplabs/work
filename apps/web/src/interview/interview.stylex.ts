import * as stylex from "@stylexjs/stylex";

/** The grounds of the interview's tray and its blocks (tray-styles.ts), from Damsko's own. */
export const ground = stylex.defineConsts({
  jade: "#36BD7F",
  tray: "var(--damsko-muted)",
  edge: "var(--damsko-border)",
  /** White by day, a clear step over the tray by night. */
  block:
    "light-dark(var(--damsko-card), color-mix(in oklab, var(--damsko-card) 94%, var(--damsko-foreground)))",
});

/** A phone with only enough height for one row above the composer. */
export const layout = stylex.defineConsts({
  compact: "@container interview (width < 40rem) and (height < 26rem)",
});

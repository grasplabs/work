/** The fonts only Office brings, and the nearest a computer without it has. */
const near: Readonly<Record<string, string>> = {
  Calibri: "Calibri, Carlito, 'Helvetica Neue', Arial, sans-serif",
  Consolas: "Consolas, Menlo, Monaco, monospace",
};

/** `font`, as a page names it, with what to draw it in where it is missing. */
export const nearFonts = (font: string): string => near[font] ?? font;

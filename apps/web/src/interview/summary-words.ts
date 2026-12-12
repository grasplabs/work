// Words that tell his summary apart, in every language of the interview: for the page that shows
// it (summary.tsx) and the conversation that sees it coming (loop.ts).

/**
 * A first sentence that only leads in to the summary, in any of the interview's languages. German
 * "fasse … zusammen", never "zusammen" alone: "… zusammen mit Nick" took the summary's first point
 * for a lead-in (2026-12-10).
 */
export const leadsIn =
  /samenvatting|op een rij|summary|sum up|recap|zusammenfass|fasse\b[^.!?]*\bzusammen|resumen|resumo|résumé|récapitul/iu;

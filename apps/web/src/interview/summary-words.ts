import { CLOSING_LINES } from "@grasp-os/shared/interviewers/stephen";

// Words that tell his summary apart, in every language of the interview: for the page that shows
// it (summary.tsx) and the conversation that sees it coming (loop.ts).

/** How long his announced summary is, so the few words before it do not count. */
export const summaryChars = 160;

/** `text` matched as it is, every character of it plain. */
const literally = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * A first sentence that only leads in to the summary, in any of the interview's languages: the
 * sentence core tells him to open it with (shared `CLOSING_LINES`), or one of his own that says a
 * summary follows. German "fasse … zusammen", never "zusammen" alone: "… zusammen mit Nick" took
 * the summary's first point for a lead-in (2026-12-10).
 */
export const leadsIn = new RegExp(
  [
    ...Object.values(CLOSING_LINES).map(({ opens }) => literally(opens)),
    String.raw`samenvatting|op een rij|summary|sum up|recap|zusammenfass|fasse\b[^.!?]*\bzusammen|resumen|resumo|résumé|récapitul`,
  ].join("|"),
  "iu"
);

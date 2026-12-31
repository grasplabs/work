import { hasRewriteText } from "@grasp-os/shared/home-skills";

// Which words a pick in a text means.

/** Part of a text, by its first character and the one after its last. */
export interface Span {
  start: number;
  end: number;
}

/**
 * What is never cut in two: a word with its accents, hyphens and
 * apostrophes, and a number with what makes it one: 10:00, €4,800,
 * 2026-118, 8%.
 */
const token =
  /\p{Sc}?[\p{L}\p{M}\p{N}]+(?:(?:['’‐‑-]|(?<=\p{N})[.,:/](?=\p{N}))[\p{L}\p{M}\p{N}]+)*[%\p{Sc}]?/gu;

/**
 * The part meant by a pick made by hand: without the spaces at its ends,
 * each word and number at its edges whole, and the full stop too of a
 * sentence picked from its start. Nothing when only spaces were picked.
 */
export const meantSpan = (
  text: string,
  { start, end }: Span
): Span | undefined => {
  const part = text.slice(start, end);
  const inner = part.trim();
  if (!hasRewriteText(inner)) {
    return undefined;
  }
  const from = start + part.indexOf(inner);
  const to = from + inner.length;
  const whole = { start: from, end: to };
  for (const found of text.matchAll(token)) {
    const last = found.index + found[0].length;
    if (found.index < from && from < last) {
      whole.start = found.index;
    }
    if (found.index < to && to < last) {
      whole.end = last;
    }
  }
  const begins = /(?:^|\n|[.!?][”"’)]?\s)$/u.test(text.slice(0, whole.start));
  const stop = /^[.!?][”"’)]?/u.exec(text.slice(whole.end))?.[0] ?? "";
  return begins ? { ...whole, end: whole.end + stop.length } : whole;
};

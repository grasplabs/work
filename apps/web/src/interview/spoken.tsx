import { readingSeconds } from "../onboarding/setup.ts";

const wordPattern = /\S+\s*/gu;

/** A text's words, each with the spaces after it, and where it starts and ends. */
export const wordsOf = (
  text: string
): { word: string; start: number; end: number }[] =>
  Array.from(text.matchAll(wordPattern), (match) => ({
    word: match[0],
    start: match.index,
    end: match.index + match[0].trimEnd().length,
  }));

/**
 * When each word of `line` from `from` on is said, in milliseconds from
 * the start, and how far the line is said then: one past the first letter
 * of the next word, which is the one being said.
 */
export const scheduleOf = (
  line: string,
  from: number
): { after: number; reached: number }[] => {
  const words = wordsOf(line).filter(({ end }) => end > from);
  let after = 0;
  return words.map(({ start, end }, at) => {
    after += readingSeconds(line.slice(Math.max(start, from), end + 1)) * 1000;
    const next = words[at + 1];
    return {
      after,
      reached: next === undefined ? line.length : next.start + 1,
    };
  });
};

/** A first sentence shorter than this is a word of thanks before the question: they stand large together. */
const titleAtLeast = 32;

/**
 * A line as it is shown: its first sentence large and the rest under it,
 * from where the rest starts in the line; a short first sentence ("Got
 * it.") stays large with the one after it, which carries the question.
 * The cut is where a sentence ends, decided by what comes before it alone,
 * so it never moves while the line grows as he says it: a word once shown
 * stays where it stands, never taken from the title into the text under it.
 */
export const shownAs = (
  line: string
): { title: string; rest: string; restAt: number } => {
  for (const end of line.matchAll(/(?<=[.?!…])\s+(?=\S)/gu)) {
    if (end.index >= titleAtLeast) {
      const restAt = end.index + end[0].length;
      return {
        title: line.slice(0, end.index),
        rest: line.slice(restAt),
        restAt,
      };
    }
  }
  return { title: line, rest: "", restAt: line.length };
};

/**
 * The question a line of his ends in, as their screen shows it while he
 * talks around it out loud: its last sentence that asks, and where it
 * starts in the line; null when it asks nothing (yet). A sentence ends
 * where `shownAs` cuts one, so a Spanish "¿" and a French " ?" stay in it.
 */
export const questionOf = (
  line: string
): { question: string; at: number } | null => {
  let found: { question: string; at: number } | null = null;
  let start = 0;
  const ends = [
    ...Array.from(line.matchAll(/(?<=[.?!…])\s+(?=\S)/gu), (end) => ({
      at: end.index,
      next: end.index + end[0].length,
    })),
    { at: line.trimEnd().length, next: line.length },
  ];
  for (const { at, next } of ends) {
    const sentence = line.slice(start, at).trim();
    if (/[?？]$/u.test(sentence)) {
      found = {
        question: sentence,
        at: start + line.slice(start).search(/\S/u),
      };
    }
    start = next;
  }
  return found;
};

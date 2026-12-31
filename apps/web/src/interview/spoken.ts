import { readingSeconds } from "../onboarding/setup.ts";

// What Stephen says, word by word: when each of them is said, and the
// question a line of his ends in.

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

/**
 * The question a line of his ends in, as their screen shows it while he
 * talks around it out loud: its last sentence that asks, and where it
 * starts in the line; null when it asks nothing (yet). A sentence ends
 * at a space after its mark, so a Spanish "¿" and a French " ?" stay in it.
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

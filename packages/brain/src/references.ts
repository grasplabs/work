/** Fewest digits in a row that make a word an ID: a reference, not a year. */
const referenceDigits = 5;

/** Fewest digits that make a word with a letter an ID. */
const idDigits = 2;

/** A pair of double quotes of any kind, and what they hold. */
export const quoted = /["“”„«»](?<inner>[^"“”„«»]+)["“”„«»]/gu;

/**
 * A word that may be an ID: letters and digits, with - / . or _ between
 * them, one at a time. Anything else around or between ends it.
 */
const idWord = /[\p{L}\p{N}]+(?:[-/._][\p{L}\p{N}]+)*/gu;

const digits = /\p{N}/gu;
const letter = /\p{L}/u;
const reference = new RegExp(`\\p{N}{${referenceDigits}}`, "u");

/** Whether a word, as the question wrote it, is an ID (rule 2). */
const isId = (word: string): boolean =>
  (letter.test(word) && (word.match(digits) ?? []).length >= idDigits) ||
  reference.test(word);

/** Identifiers as written, shared by search and recall planning. */
export const identifiersOf = (text: string): string[] =>
  (text.match(idWord) ?? []).filter(isId);

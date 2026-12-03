/**
 * Text spelt in Unicode tag characters (U+E0000 to U+E007F), which mirror
 * ASCII one to one: nothing is drawn, and a model reads the letters. For
 * tests of what a run hands the model (unseen-shown.ts).
 */

/** `ascii` spelt in tag characters. */
export const tagged = (ascii: string): string =>
  Array.from(ascii, (letter) =>
    String.fromCodePoint(0xe_00_00 + (letter.codePointAt(0) ?? 0))
  ).join("");

/** `ascii` spelt in tag characters, as the model is shown them: an escape each. */
export const taggedShown = (ascii: string): string =>
  Array.from(
    ascii,
    (letter) =>
      `\\u{${(0xe_00_00 + (letter.codePointAt(0) ?? 0)).toString(16).toUpperCase()}}`
  ).join("");

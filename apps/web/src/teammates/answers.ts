import { cleanTeammateText } from "@grasp-os/shared/teammates";

// What somebody says while a Soul is made, as core takes it
// (`teammateInputs.create` in packages/shared/src/teammates.ts): what a box
// lets in and core refuses is mended as it is said, not at the very end.

/** The longest name, in code points. */
export const NAME = 60;
/** The longest of the other answers. */
export const WORDS = 2000;

/** At most so many code points, so that no emoji is cut in half. */
export const upTo = (words: string, most: number): string =>
  Array.from(words, (point) => point)
    .slice(0, most)
    .join("");

/** What is said, on as many lines as it has; nothing where there is nothing to read in it. */
export const wordsIn = (said: string): string => {
  const words = said
    .replaceAll(/\r\n?|[\p{Zl}\p{Zp}]/gu, "\n")
    // Half of a surrogate pair, and every control character but a tab and a new line.
    .replaceAll(/\p{Cs}|(?![\t\n])\p{Cc}/gu, "");
  return upTo(cleanTeammateText(words), WORDS).trim();
};

/** The same on one line, at most `most` long. */
export const lineIn = (said: string, most: number): string =>
  upTo(wordsIn(said).replaceAll(/\s+/gu, " "), most).trim();

export const nameIn = (said: string): string => lineIn(said, NAME);

// How the rules read a name by its words (tool-rules.ts, web-addresses.ts).

/** A name in plain printable ASCII, which the rules can read by words. */
export const plainName = /^[ -~]*$/u;

/**
 * A name's words, lowercase: split at anything not a letter or digit, at
 * camelCase, and at the end of an acronym (`HTTPDelete`), keeping an
 * acronym's plural whole (`getACLs`, `URLs`).
 */
export const wordsOf = (name: string): string[] =>
  name
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(
      /(?<run>[A-Z])(?<word>[A-Z](?!s(?![a-z]))[a-z])/gu,
      "$<run> $<word>"
    )
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "");

/**
 * How the rules read a name, a path's piece, an input's property or a
 * value by its words (`wordsOf`): as written, and lowercase, as a vendor
 * may read it in any case (`cReate`, `sEnd`, `nOtifyPolicy` are `c reate`,
 * `s end`, `n otify policy` as written, and `create`, `send`,
 * `notifypolicy` lowercase). Every rule reads words through it. One that
 * finds what makes a class higher finds it in either reading; one that
 * lets a class be lower (a name that reads, a draft, a custom method
 * that only reads) finds that in the reading as written, and a word of
 * either reading that makes it higher undoes it.
 */
export const readingsOf = (
  text: string
): [written: string[], lowercase: string[]] => [
  wordsOf(text),
  wordsOf(text.toLowerCase()),
];

/** The words of both of `text`'s readings (`readingsOf`). */
export const allWordsOf = (text: string): string[] => readingsOf(text).flat();

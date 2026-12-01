// Whether a line holds a colleague's name, for what the next interview is
// told of a piece of work (told-work.ts): a line that does is left out
// whole. It is strict on purpose, and so loses lines that hold an ordinary
// word someone is also called ("will", "price"): a told line lost costs
// the interviewer one hint, a name kept points at a colleague. That is why
// it is not the Brain's filter (brain-intake.ts `withoutNames`), which
// rewrites text people read and must leave their words alone.
//
// It is a backstop, not a guarantee: it knows only the names on the staff
// list, so a customer's name, someone who left or a pet name passes. What
// holds a name back first is that nothing is told until two colleagues
// told the work, and that the drawing is asked for roles, never names.

const notWord = /[^\p{L}\p{N}\p{M}]+/u;
const marks = /\p{M}/gu;

/** A word as it is compared: without its accents ("José" is written "Jose" as often as not), in small letters. */
const folded = (word: string): string =>
  word.normalize("NFD").replace(marks, "").toLowerCase();

const wordsOf = (text: string): string[] =>
  text
    .split(notWord)
    .map(folded)
    .filter((word) => word !== "");

/**
 * Whether a line holds a word of a name in `names`: any word of anyone's
 * name, whatever its capitals or accents, also with the "s" of "Noors
 * list".
 */
export const namedIn = (
  names: readonly string[]
): ((line: string) => boolean) => {
  // A single letter is an initial, and half of all lines hold one.
  const known = new Set(
    names.flatMap(wordsOf).filter((word) => word.length > 1)
  );
  return (line) =>
    wordsOf(line).some(
      (word) =>
        known.has(word) || (word.endsWith("s") && known.has(word.slice(0, -1)))
    );
};

// How a name on the staff list is looked for in text people read: the
// one rule both the Brain's filter (brain-intake.ts `withoutNames`) and
// the map's name check (opportunity-map-checks.ts) go by.

/** The shortest part of someone's name looked for alone: a single letter is an initial, or a word. */
const namePartMin = 2;

/**
 * The small words names are made with, in the company's languages: never
 * a name alone, whatever their capitals ("De Smet", "Van den Broeck"),
 * for each is an ordinary word too, at a sentence's start as well.
 */
const particles = new Set([
  "van",
  "von",
  "de",
  "den",
  "der",
  "des",
  "del",
  "della",
  "di",
  "da",
  "du",
  "la",
  "le",
  "ter",
  "ten",
  "te",
  "zu",
]);

/** What of a name is looked for, and how. */
export interface NameMark {
  word: string;
  /** Any way of case (the whole name), or only as written. */
  caseless: boolean;
  /** Not as the first word of a sentence in a drawn step (a first name alone). */
  midSentence: boolean;
  /** How many of its first letters match any way of case though it is matched as written: a surname's small words. */
  freeCase?: number;
}

/**
 * What of someone's name gives them away. A name of two parts or more:
 * whole, any way of case; its surname with the small words before it
 * ("De Smet", "van den Broeck"), those words any way of case and the
 * surname as written, so "de boer" stays a farmer; and each other part as
 * the staff list writes it, with its capital, so "Bo" and not "bonus" or
 * "bo". A part the list writes in lower case ("bin"), or one of the small
 * words names are made with (`particles`) in the middle of a name, is part
 * of it only inside it, never alone; as a first or last name ("Linh Le",
 * "Van Nguyen") it is a name like any other: better a word lost than a
 * name kept. A name of one part counts only as written ("Bo", "Will"). A
 * first name alone is marked (`midSentence`) for a check that reads
 * steps, which start with a verb that may be a name ("Mark the invoice").
 */
export const nameMarks = (name: string): NameMark[] => {
  const whole = name.trim();
  // An erased entry's empty name, or an initial alone, is no one's name.
  if (whole.length < namePartMin) {
    return [];
  }
  const parts = whole.split(/\s+/u);
  if (parts.length === 1) {
    return [{ word: whole, caseless: false, midSentence: false }];
  }
  const last = parts.length - 1;
  const small = (part: string, at: number): boolean =>
    part === part.toLowerCase() ||
    (at > 0 && at < last && particles.has(part.toLowerCase()));
  return [
    { word: whole, caseless: true, midSentence: false },
    ...parts.flatMap((part, at) =>
      at > 0 &&
      at < last &&
      small(part, at) &&
      !small(parts[at - 1] ?? "", at - 1)
        ? [
            {
              word: parts.slice(at).join(" "),
              caseless: false,
              midSentence: false,
              freeCase: parts.slice(at, last).join(" ").length,
            },
          ]
        : []
    ),
    ...parts.flatMap((part, at) =>
      part.length < namePartMin || small(part, at)
        ? []
        : [{ word: part, caseless: false, midSentence: at === 0 }]
    ),
  ];
};

const escaped = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** `text` as a pattern any way of case, letter by letter. */
const anyCaseOf = (text: string): string =>
  Array.from(text, (letter) => letter)
    .map((letter) => {
      const [lower, upper] = [letter.toLowerCase(), letter.toUpperCase()];
      return lower === upper || upper.length > 1
        ? escaped(letter)
        : `[${lower}${upper}]`;
    })
    .join("");

/** Where `looked` are in a text, each as it is looked for (`NameMark`), all of them `caseless` or none. */
export const marksPattern = (
  looked: readonly NameMark[],
  caseless: boolean
): RegExp =>
  looked.length === 0
    ? /(?!)/gu
    : new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${looked
          .map(
            ({ word, freeCase = 0 }) =>
              anyCaseOf(word.slice(0, freeCase)) + escaped(word.slice(freeCase))
          )
          .join("|")})(?![\\p{L}\\p{N}])`,
        caseless ? "giu" : "gu"
      );

/** Any of `words` as a whole word, as `caseless` says, every one of them; with none, nothing. */
export const wordsPattern = (
  words: readonly string[],
  caseless: boolean
): RegExp =>
  words.length === 0
    ? /(?!)/gu
    : new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${words.map(escaped).join("|")})(?![\\p{L}\\p{N}])`,
        caseless ? "giu" : "gu"
      );

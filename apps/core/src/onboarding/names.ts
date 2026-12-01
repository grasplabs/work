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
}

/**
 * What of someone's name gives them away: the whole name, any way of
 * case; each part as the staff list writes it, with its capital, so "Bo"
 * and not "bonus" or "bo". A part the list writes in lower case ("bin"),
 * or one of the small words names are made with (`particles`), is part of
 * a name only inside it, never alone. A first name alone is marked
 * (`midSentence`) for a check that reads steps, which start with a verb
 * that may be a name ("Mark the invoice as paid").
 */
export const nameMarks = (name: string): NameMark[] => {
  const whole = name.trim();
  // An erased entry's empty name, or an initial alone, is no one's name.
  if (whole.length < namePartMin) {
    return [];
  }
  const parts = whole.split(/\s+/u);
  return [
    { word: whole, caseless: true, midSentence: false },
    ...parts.flatMap((part, at) =>
      part.length < namePartMin ||
      part === part.toLowerCase() ||
      particles.has(part.toLowerCase())
        ? []
        : [
            {
              word: part,
              caseless: false,
              midSentence: at === 0 && parts.length > 1,
            },
          ]
    ),
  ];
};

const escaped = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** Any of `words` as a whole word, as `caseless` says, every one of them. */
export const wordsPattern = (
  words: readonly string[],
  caseless: boolean
): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words.map(escaped).join("|")})(?![\\p{L}\\p{N}])`,
    caseless ? "giu" : "gu"
  );

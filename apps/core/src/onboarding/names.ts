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
 * surname as the list writes it or with its capital, so "de boer" stays a
 * farmer; and each other part as the list writes it or with its capital
 * ("jan" and "Jan", "KEES" and "Kees"), so "Bo" and not "bonus" or "bo".
 * A part in lower case, or one of the small words names are made with
 * (`particles`), in the middle of a name is part of it only inside it,
 * never alone; as a first or last name ("Linh Le", "Van Nguyen") it is a
 * name like any other: better a word lost than a name kept. A name of
 * one part counts only as the list writes it or with its capital ("Bo",
 * "Will"). A first name alone is marked (`midSentence`) for a check that
 * reads steps, which start with a verb that may be a name ("Mark the
 * invoice"). Between parts any spacing counts (`sourceOf`).
 */
/** A part as the list writes it, and with its capital ("jan" and "Jan", "KEES" and "Kees"). */
const formsOf = (part: string): string[] => [
  ...new Set([
    part,
    part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
  ]),
];

export const nameMarks = (name: string): NameMark[] => {
  // The list's own spacing, as one space between parts.
  const parts = name.trim().split(/\s+/u);
  const whole = parts.join(" ");
  // An erased entry's empty name, or an initial alone, is no one's name.
  if (whole.length < namePartMin) {
    return [];
  }
  if (parts.length === 1) {
    return formsOf(whole).map((word) => ({
      word,
      caseless: false,
      midSentence: false,
    }));
  }
  const last = parts.length - 1;
  const small = (part: string, at: number): boolean =>
    at > 0 &&
    at < last &&
    (part === part.toLowerCase() || particles.has(part.toLowerCase()));
  return [
    { word: whole, caseless: true, midSentence: false },
    ...parts.flatMap((part, at) => {
      if (!small(part, at) || small(parts[at - 1] ?? "", at - 1)) {
        return [];
      }
      const run = parts.slice(at).findIndex((one, k) => !small(one, at + k));
      const words = parts.slice(at, at + run).join(" ");
      const rest = parts.slice(at + run).join(" ");
      return formsOf(rest).map((surname) => ({
        word: `${words} ${surname}`,
        caseless: false,
        midSentence: false,
        freeCase: words.length,
      }));
    }),
    ...parts.flatMap((part, at) =>
      part.length < namePartMin || small(part, at)
        ? []
        : formsOf(part).map((word) => ({
            word,
            caseless: false,
            midSentence: at === 0,
          }))
    ),
  ];
};

const escaped = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/**
 * A mark as a pattern: any run of space between its parts (a no-break
 * space and a line break too), either apostrophe ("O'Brien", "O’Brien"),
 * and its first `freeCase` letters any way of case.
 */
const sourceOf = ({ word, freeCase = 0 }: NameMark): string => {
  let at = 0;
  return Array.from(word, (letter) => {
    const from = at;
    at += letter.length;
    if (letter === " ") {
      return String.raw`\s+`;
    }
    if (letter === "'" || letter === "’") {
      return "['’]";
    }
    const [lower, upper] = [letter.toLowerCase(), letter.toUpperCase()];
    return from >= freeCase || lower === upper || upper.length > 1
      ? escaped(letter)
      : `[${lower}${upper}]`;
  }).join("");
};

/** Where `looked` are in a text, each as it is looked for (`NameMark`), all of them `caseless` or none. */
export const marksPattern = (
  looked: readonly NameMark[],
  caseless: boolean
): RegExp =>
  looked.length === 0
    ? /(?!)/gu
    : new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${looked.map(sourceOf).join("|")})(?![\\p{L}\\p{N}])`,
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

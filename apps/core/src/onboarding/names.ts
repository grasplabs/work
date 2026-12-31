// Whether a line holds a colleague's name, for what the next interview is
// told of a piece of work (known-work.ts): a line that does is left out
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
  word.normalize("NFD").replaceAll(marks, "").toLowerCase();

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
 * The small words names are made with, in the company's languages: in
 * the middle of a name never a name alone, whatever their capitals ("De
 * Smet", "Van den Broeck"), for each is an ordinary word too.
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

/** A part in capitals this short or shorter counts only as written: "IT", never "It". */
const capitalsAsWrittenTo = 3;

/** What of a name is looked for, and how. */
interface NameMark {
  word: string;
  /** Any way of case (the whole name), or only as written. */
  caseless: boolean;
  /** Not as the first word of a sentence in a drawn step (a first name alone). */
  midSentence: boolean;
  /** How many of its first letters match any way of case though it is matched as written: a surname's small words. */
  freeCase?: number;
}

/**
 * A part as the list writes it, and with its capitals: the first letter,
 * and each after a hyphen or an apostrophe ("jan" and "Jan", "KEES" and
 * "Kees", "anne-marie" and "Anne-Marie", "O'BRIEN" and "O'Brien").
 */
const formsOf = (part: string): string[] =>
  part.length <= capitalsAsWrittenTo &&
  part === part.toUpperCase() &&
  part !== part.toLowerCase()
    ? [part]
    : [
        ...new Set([
          part,
          part
            .toLowerCase()
            .replaceAll(
              /(?<before>^|[-'’])(?<letter>\p{L})/gu,
              (_whole, before: string, letter: string) =>
                `${before}${letter.toUpperCase()}`
            ),
        ]),
      ];

const alone = (part: string, midSentence: boolean): NameMark[] =>
  formsOf(part).map((word) => ({ word, caseless: false, midSentence }));

/**
 * What of someone's name gives them away. A name of two parts or more:
 * whole, any way of case; its surname with the small words before it
 * ("De Smet", "van den Broeck"), those words any way of case and the
 * surname as the list writes it or with its capitals, so "de boer" stays
 * a farmer; and each other part as the list writes it or with its
 * capitals (`formsOf`), so "Bo" and not "bonus" or "bo", "BOER" and
 * "Boer" but never "boer"; one in capitals of three letters or fewer only
 * as written ("IT"). A part in lower case, or one of the small words names
 * are made with (`particles`), in the middle of a name is part of it only
 * inside it, never alone; as a first or last name ("Linh Le", "Van
 * Nguyen") it is a name like any other: better a word lost than a name
 * kept. A name of one part counts as its parts do. A first name alone is
 * marked (`midSentence`) for a check that reads steps, which start with a
 * verb that may be a name ("Mark the invoice"). Between parts any spacing
 * counts (`sourceOf`).
 */
const nameMarks = (name: string): NameMark[] => {
  // The list's own spacing, as one space between parts.
  const parts = name.trim().split(/\s+/u);
  const whole = parts.join(" ");
  // An erased entry's empty name, or an initial alone, is no one's name.
  if (whole.length < namePartMin) {
    return [];
  }
  if (parts.length === 1) {
    return alone(whole, false);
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
      part.length < namePartMin || small(part, at) ? [] : alone(part, at === 0)
    ),
  ];
};

const escaped = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** `word` as a pattern as written, but for its spacing, its apostrophes and its first `free` letters (`sourceOf`). */
const sourceAsWritten = (word: string, free: number): string => {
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
    return from >= free || lower === upper || upper.length > 1
      ? escaped(letter)
      : `[${lower}${upper}]`;
  }).join("");
};

/**
 * A mark as a pattern of its own case: any run of space between its parts
 * (a no-break space and a line break too), either apostrophe ("O'Brien",
 * "O’Brien"), and any way of case for a caseless mark (a group of its
 * own, `(?i:…)`), or for its first `freeCase` letters.
 */
const sourceOf = ({ word, caseless, freeCase = 0 }: NameMark): string =>
  caseless
    ? `(?i:${sourceAsWritten(word, 0)})`
    : sourceAsWritten(word, freeCase);

/**
 * Characters that don't show: inside a word, a soft hyphen and the
 * zero-width joiners (`unseenInWord`), which are read as nothing (a soft hyphen in "Dijk");
 * between words, a zero-width space, word joiner or byte-order mark
 * (`unseenSpace`), each read as a space (between "Jan" and "van").
 */
const unseenInWord = /[\u00AD\u200C\u200D]/u;
const unseenSpace = /[\u200B\u2060\uFEFF]/u;
const unseen = /[\u00AD\u200B-\u200D\u2060\uFEFF]/u;

/**
 * `text` as names are looked for in it, its unseen characters (`unseen`,
 * each one code unit) read as nothing or as a space, with where each code
 * unit of it stands in `text`; none of that when it has none.
 */
const readOf = (text: string): { read: string; at: number[] | null } => {
  if (!unseen.test(text)) {
    return { read: text, at: null };
  }
  let read = "";
  const at: number[] = [];
  for (let unit = 0; unit < text.length; unit += 1) {
    const letter = text.charAt(unit);
    if (!unseenInWord.test(letter)) {
      read += unseenSpace.test(letter) ? " " : letter;
      at.push(unit);
    }
  }
  at.push(text.length);
  return { read, at };
};

/** A name found in a text read without its unseen characters (`readOf`): whose, the words as written there, and where. */
export interface FoundName {
  name: string;
  words: string;
  /** Found by a mark for a first name alone (`NameMark.midSentence`). */
  midSentence: boolean;
  index: number;
  read: string;
}

/** Words with one space between them and one kind of apostrophe, as a mark's are kept. */
const plainOf = (words: string): string =>
  words.replaceAll(/\s+/gu, " ").replaceAll("’", "'");

/** A match's words as a mark's are kept, to find whose they may be: plain (`plainOf`), in small letters. */
const keyOf = (words: string): string => plainOf(words).toLowerCase();

/** Whether `words`, found, are `mark` in the case it asks for: any for a caseless one, else as written but its first `freeCase` letters. */
const fits = (mark: NameMark, words: string): boolean => {
  if (mark.caseless) {
    return true;
  }
  const [found, word] = [plainOf(words), plainOf(mark.word)];
  const free = mark.freeCase ?? 0;
  return (
    found.slice(0, free).toLowerCase() === word.slice(0, free).toLowerCase() &&
    found.slice(free) === word.slice(free)
  );
};

/**
 * The staff list's names, prepared once to be looked for in any number of
 * texts: every mark of every name (`nameMarks`) in one pattern, compiled
 * once, the longest first, so a whole name is found before a part of it.
 * A text is read without its soft hyphens and zero-width characters
 * (a soft hyphen in "Dijk"), and keeps them where no name is.
 */
export const namesOn = (names: readonly string[]) => {
  const owners = new Map<string, { name: string; mark: NameMark }[]>();
  const looked: NameMark[] = [];
  for (const name of names) {
    for (const mark of nameMarks(name)) {
      looked.push(mark);
      const key = keyOf(mark.word);
      owners.set(key, [...(owners.get(key) ?? []), { name, mark }]);
    }
  }
  const pattern =
    looked.length === 0
      ? null
      : new RegExp(
          `(?<![\\p{L}\\p{N}])(?:${looked
            .toSorted((one, other) => other.word.length - one.word.length)
            .map(sourceOf)
            .join("|")})(?![\\p{L}\\p{N}])`,
          "gu"
        );
  return {
    /**
     * Each name `text` holds, once, with the words as written there; a
     * find `skip` says isn't a name where it stands is left out. Words the
     * pattern found whose owner can't be told (a letter that reads as
     * another in any case, "ſofie") are `unowned`: still a name, never
     * missed.
     */
    namedIn: (
      text: string,
      skip: (found: FoundName) => boolean = () => false
    ): { named: Map<string, string>; unowned: string[] } => {
      const named = new Map<string, string>();
      const unowned: string[] = [];
      if (pattern === null) {
        return { named, unowned };
      }
      const { read } = readOf(text);
      for (const { 0: words, index } of read.matchAll(pattern)) {
        // Whose they are: each whose mark they are in the case it asks for.
        const owned = (owners.get(keyOf(words)) ?? []).filter(({ mark }) =>
          fits(mark, words)
        );
        if (owned.length === 0) {
          unowned.push(words);
        }
        for (const { name, mark } of owned) {
          if (
            !named.has(name) &&
            !skip({ name, midSentence: mark.midSentence, words, index, read })
          ) {
            named.set(name, words);
          }
        }
      }
      return { named, unowned };
    },
    /** `text` with each name in it put as `by`, the rest of it as it was. */
    without: (text: string, by: string): string => {
      if (pattern === null) {
        return text;
      }
      const { read, at } = readOf(text);
      if (at === null) {
        return text.replaceAll(pattern, by);
      }
      let said = "";
      let from = 0;
      for (const { 0: words, index } of read.matchAll(pattern)) {
        said += text.slice(from, at[index]) + by;
        from = (at[index + words.length - 1] ?? text.length) + 1;
      }
      return said + text.slice(from);
    },
  };
};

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

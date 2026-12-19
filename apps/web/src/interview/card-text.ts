import {
  clauseWords,
  danglingWords,
  joiningWords,
  leaningWords,
  namesItsSubject,
  phraseWords,
} from "./summary-words.ts";

// A point of his summary as its card shows it: a headline to scan, and what
// the sentence goes on to say. Only how it reads: the point itself, what
// they edit and agree to, stays the whole sentence (summary-points.ts).

export interface CardText {
  title: string;
  /** None where the sentence is short, or has no place to fall in two. */
  detail: string | null;
}

/** A headline is no longer than this, in characters. */
const headlineChars = 55;
/** A sentence this short is a headline as it is. */
const shortChars = 48;

interface Word {
  word: string;
  start: number;
  end: number;
  /** As the lists have it: small letters, nothing round it. */
  plain: string;
}

/** Where a sentence falls in two: the headline ends before word `at`, the detail begins at `next`. */
interface Cut {
  at: number;
  next: number;
}

const wordsOf = (text: string): Word[] =>
  Array.from(text.matchAll(/\S+/gu), ({ 0: word, index }) => ({
    word,
    start: index,
    end: index + word.length,
    plain: word
      .toLowerCase()
      .replaceAll("'", "’")
      .replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""),
  }));

const isIn = (
  list: ReadonlySet<string>,
  words: readonly Word[],
  at: number
): boolean => list.has(words[at]?.plain ?? "");

const hasComma = (words: readonly Word[], at: number): boolean =>
  words[at]?.word.endsWith(",") === true;

/** Whether both halves of a cut read: a headline of `least` words or more that isn't cut off, and more than a word or two after it. */
const reads = (
  words: readonly Word[],
  { at, next }: Cut,
  least: number
): boolean => {
  const last = words[at - 1];
  return (
    last !== undefined &&
    at >= least &&
    words.length - next >= 3 &&
    last.end <= headlineChars &&
    // "Line for line" is one thing.
    last.plain !== words[at + 1]?.plain &&
    (hasComma(words, at - 1) ||
      !(danglingWords.has(last.plain) || /\d$/u.test(last.plain)))
  );
};

/** Word `at` stands among the things of a list: its comma ends no clause. */
const inList = (words: readonly Word[], at: number): boolean =>
  hasComma(words, at) ||
  hasComma(words, at + 1) ||
  isIn(joiningWords, words, at + 1) ||
  isIn(joiningWords, words, at + 2) ||
  (isIn(joiningWords, words, at) &&
    (hasComma(words, at - 2) || hasComma(words, at - 3)));

/** Whether what stands before word `at` is closed there, by a comma or as a sentence. */
const closedBefore = (words: readonly Word[], at: number): boolean =>
  hasComma(words, at - 1)
    ? !inList(words, at)
    : /[.!?…]$/u.test(words[at - 1]?.word ?? "") &&
      /^\p{Lu}/u.test(words[at]?.word ?? "");

/** Where its first clause ends. */
const clauseEnd = (words: readonly Word[]): Cut | undefined => {
  const first = words[0]?.plain ?? "";
  // "When it is right" says too little to head what they do then.
  const least = clauseWords.has(first) ? 5 : 3;
  let subordinate = false;
  for (const [at, { plain }] of words.entries()) {
    const names = !subordinate && namesItsSubject(first, plain);
    const here = { at, next: names ? at + 1 : at };
    if (closedBefore(words, at) && reads(words, here, least)) {
      return here;
    }
    if (clauseWords.has(plain)) {
      const leans =
        isIn(leaningWords, words, at - 1) || isIn(joiningWords, words, at - 1);
      const from = leans ? at - 1 : at;
      if (reads(words, { at: from, next: from }, 3)) {
        return { at: from, next: from };
      }
      subordinate = true;
    } else if (names && reads(words, here, 5)) {
      return here;
    }
  }
  return undefined;
};

/** Else, where a phrase begins that can stand by itself. */
const phraseStart = (words: readonly Word[]): Cut | undefined => {
  for (const [begins, least] of [
    [phraseWords, 4],
    [joiningWords, 4],
    [phraseWords, 3],
  ] as const) {
    const at = words.findIndex(
      ({ plain }, index) =>
        begins.has(plain) &&
        !inList(words, index) &&
        reads(words, { at: index, next: index }, least)
    );
    if (at !== -1) {
      return { at, next: at };
    }
  }
  return undefined;
};

/** Its own sentence now; a name written as "iDEAL" keeps its small letter. */
const asSentence = (text: string): string =>
  text.replace(/^\P{L}*\p{Ll}(?!\p{Lu})/u, (first) => first.toUpperCase());

/** Without the sign it was cut at, or the full stop a headline has none of. */
const asHeadline = (text: string): string =>
  text.replace(/[\s,;:—–-]+$/u, "").replace(/(?<=[^.])\.$/u, "");

/**
 * A sentence of the summary as a headline and its detail, in any of the interview's languages. It
 * is only ever cut between two of its own words, where one part of it ends: at a colon or a dash,
 * else where its first clause ends, else before a phrase that can stand by itself. A sentence with
 * no such place stays whole, rather than cut where it doesn't read.
 */
export const splitCardText = (said: string): CardText => {
  const text = said.trim();
  const sign = /\s*—\s*|\s+[–-]\s+|[:;]\s+/u.exec(text);
  const after = sign === null ? "" : text.slice(sign.index + sign[0].length);
  if (
    sign !== null &&
    sign.index > 0 &&
    sign.index <= headlineChars &&
    after !== ""
  ) {
    return {
      title: asHeadline(text.slice(0, sign.index)),
      detail: asSentence(after),
    };
  }
  const words = wordsOf(text);
  const cut =
    text.length <= shortChars
      ? undefined
      : (clauseEnd(words) ?? phraseStart(words));
  return cut === undefined
    ? { title: asHeadline(text), detail: null }
    : {
        title: asHeadline(text.slice(0, words[cut.at - 1]?.end)),
        detail: asSentence(text.slice(words[cut.next]?.start)),
      };
};

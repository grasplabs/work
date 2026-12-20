import { lazy } from "@grasp-os/shared/lazy";
import { shownEscape } from "@grasp-os/shared/unseen-shown";
import { z } from "zod";

import { indexDays } from "./dates.ts";
import DutchStemmer from "./snowball/dutch-stemmer.js";
import EnglishStemmer from "./snowball/english-stemmer.js";
import FrenchStemmer from "./snowball/french-stemmer.js";
import GermanStemmer from "./snowball/german-stemmer.js";
import SpanishStemmer from "./snowball/spanish-stemmer.js";
import { stopWordLists } from "./stop-words.ts";

// How text becomes words to search: one way for what is indexed and for
// what is asked, so the two can never drift apart. A chunk and a question
// both go through `wordsOf`: each word as written, folded (`foldForSearch`)
// into the word search holds, with its stems. A source is kept whole as
// given; only its chunks' words go into the word index (`chunk_words`),
// and their stems beside them (`chunk_stems`, migration 0005); each index
// keeps its own copy of what it took, so a deleted chunk's terms leave its
// pages at once (migration 0006).
//
// Stems, so "facturen" finds "factuur" and "Rechnungen" finds "Rechnung":
// every word is reduced by the Snowball stemmers of all five languages
// recall serves (English, Dutch, German, French, Spanish; Snowball 3.2,
// src/snowball/), and two words match when they share a stem, or one is
// the other's stem. Nothing decides a language: a company writes in
// several, a document mixes them, and a reader whose screens are in
// English still asks in Dutch for a Dutch document; a guess from a
// handful of words is often wrong, and a wrong guess loses the match.
// The price is matches across languages: a word gains, besides its own
// forms, words that another language's stemmer reduces to the same stem.
// Some help (French "factures" and Spanish "facturas"), some don't
// (English "rate" and "rat", "arts" and "art"); they rank below a word
// found as written. Automatic recall gives each stem-only match half
// the weight of the same term found verbatim (order.ts).
//
// A word is stemmed twice: as written, its stem then folded, and folded,
// so the French and Spanish stemmers see the accents their rules turn on
// ("employée", "arrivée", "comió"), and a word typed without its accents
// is stemmed too.
//
// What stemming can't do is left to vectors (GRA-1766): irregular forms
// ("liep" and "lopen", "steden" and "stad", "paid" and "pay", "travaux"
// and "travail"), and compounds ("zaterdagrooster" does not find "rooster
// voor de zaterdag": splitting them needs a dictionary per language). Nor
// is Chinese or Japanese text, written without spaces, cut into words: a
// run of it is one word, found when asked for whole.

/**
 * The marks folding removes, once a character is decomposed: those on a
 * Latin, Greek or Cyrillic letter (its accents: "ë", "é", "ñ", "ά"), and
 * the optional vowel points of Hebrew and Arabic, which most text leaves
 * out, so a pointed word is found by its plain spelling. Everywhere else a
 * mark is part of the letter (Japanese "が" and "か", Devanagari vowel
 * signs, Thai vowels) and stays, so distinct words stay distinct.
 *
 * Matched as the letter and the whole run of marks after it, and replaced
 * by the letter: one pass, linear in the text however many marks follow a
 * letter. (A lookbehind over the run would scan it again for every mark:
 * quadratic, seconds for a letter with 20,000 marks.)
 */
const marks =
  /(?<letter>[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{sc=Hebrew}\p{sc=Arabic}])\p{M}+/gu;

/**
 * Letters with no decomposition that Unicode's root collation still counts
 * as other letters at primary strength, the strength a search compares
 * at: "ø" is "o", "æ" is "ae", "œ" is "oe", "ß" is "ss", Greek final "ς"
 * is "σ" (as full case folding has it too). Each one is the lowercase
 * Latin or Greek letter, as folded, that `Intl.Collator("und", {
 * sensitivity: "base" })` finds equal to one or two letters of a–z (or a
 * Greek letter); a test holds the list to that. Every other letter stays
 * itself: Turkish dotless "ı" stays apart from "i", as both full case
 * folding and the root collation keep it (a dotted capital "İ" folds to
 * "i", its dot being a mark).
 */
export const primaryLetters: Readonly<Record<string, string>> = {
  æ: "ae",
  ð: "d",
  ø: "o",
  ß: "ss",
  đ: "d",
  ħ: "h",
  ł: "l",
  œ: "oe",
  ƍ: "zw",
  ƾ: "ts",
  ȸ: "db",
  ȹ: "qp",
  ʣ: "dz",
  ʦ: "ts",
  ʪ: "ls",
  ʫ: "lz",
  ς: "σ",
  ᵹ: "g",
  ᵺ: "th",
  ỻ: "ll",
  ꜩ: "tz",
  ꜳ: "aa",
  ꜵ: "ao",
  ꜷ: "au",
  ꜹ: "av",
  ꜻ: "av",
  ꜽ: "ay",
  ꝏ: "oo",
  ꝛ: "r",
  ꝡ: "vy",
  ꝺ: "d",
  ꝼ: "f",
  ꞃ: "r",
  ꞅ: "s",
  ꞇ: "t",
  ꞛ: "a",
  ꞝ: "o",
  ꞟ: "u",
  ꞡ: "g",
  ꞣ: "k",
  ꞥ: "n",
  ꞧ: "r",
  ꞩ: "s",
  ꟁ: "a",
  ꟃ: "w",
  ꟙ: "s",
  𐞀: "aa",
};

/** Any letter of `primaryLetters`, one at a time: a single linear pass. */
const primaryLetter = new RegExp(
  `[${Object.keys(primaryLetters).join("")}]`,
  "gu"
);

/**
 * What a word is made of: letters, digits, the marks that are part of
 * them, and private-use characters. Anything else separates words, as for
 * the word index's tokenizer (migrations 0002 and 0005: the same
 * categories), which so only splits the words written to it at the spaces
 * between them.
 */
const wordPattern = /[\p{L}\p{N}\p{M}\p{Co}]+/gu;

/** A word holds a letter or a digit: marks alone ("❤️"'s U+FE0F) are none. */
const letterOrDigit = /[\p{L}\p{N}]/u;

/** A stem the word index takes as one word. */
const oneWord = /^[\p{L}\p{N}\p{M}\p{Co}]+$/u;

/** Most words of each kind (telling, stop) of a question that count. */
const maxTerms = 16;

/**
 * Longest word the stemmers reduce: longer than any word of the five
 * languages, compounds included. A longer run of letters is a code or
 * noise, matched only as written, and no stemmer ever sees more than this
 * many characters, so stemming stays linear in the text.
 */
const maxStemmedLength = 64;

/** Each language's Snowball stemmer, as a function of a lowercase word. */
const stemmers: readonly ((word: string) => string)[] = [
  new EnglishStemmer(),
  new DutchStemmer(),
  new GermanStemmer(),
  new FrenchStemmer(),
  new SpanishStemmer(),
].map((stemmer) => (word: string) => stemmer.stemWord(word));

/**
 * `text` as search reads it: compatibility forms folded ("ﬁ" is "fi",
 * full-width "Ａ" is "a"), accents removed ("financiële" is
 * "financiele", composed or decomposed alike), lowercased, and the
 * letters search counts as others written as those ("ß" is "ss", "ø" is
 * "o"). Never more UTF-8 bytes than its compatibility form lowercased:
 * each of `primaryLetters` is replaced by as few bytes or fewer.
 */
export const foldForSearch = (text: string): string =>
  text
    .normalize("NFKD")
    .replaceAll(marks, "$<letter>")
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(primaryLetter, (letter) => primaryLetters[letter] ?? letter);

/**
 * A word as search holds it (folded), and its stems: each distinct stem
 * any of the five stemmers gives it, as written or folded, that differs
 * from the word and is no longer than it.
 */
export interface Word {
  readonly word: string;
  readonly stems: readonly string[];
}

/** The words a word as written folds into, without their stems. */
const foldedOf = (written: string): string[] =>
  (foldForSearch(written).match(wordPattern) ?? []).filter((word) =>
    letterOrDigit.test(word)
  );

/** `text`'s words as written, as both `wordsOf` and `sequenceOf` cut it. */
const writtenOf = (text: string): string[] =>
  // Cut after compatibility folding (NFKC), so a symbol that folds into
  // letters is words too ("㍿" is "株式会社", "℡" is "tel", "Ⓐ" is "a"),
  // as `foldForSearch` reads it; NFKC keeps accents, which the stemmers
  // need, composed.
  text.normalize("NFKC").toLowerCase().match(wordPattern) ?? [];

/** The words a word as written folds into, with their stems. */
const wordsOfWritten = (written: string): Word[] => {
  const folded = foldedOf(written);
  // As written too, when it is written otherwise (accented) and folds
  // into one word alone.
  const asWritten =
    folded.length === 1 &&
    folded[0] !== written &&
    written.length <= maxStemmedLength;
  return folded.map((word) => {
    const stems = new Set<string>();
    if (word.length <= maxStemmedLength) {
      for (const stem of stemmers) {
        stems.add(stem(word));
        if (asWritten) {
          stems.add(foldForSearch(stem(written)));
        }
      }
    }
    stems.delete(word);
    return {
      word,
      stems: [...stems].filter(
        (stem) => stem.length <= word.length && oneWord.test(stem)
      ),
    };
  });
};

/**
 * The words of the texts one add indexes, by how they are written: a word
 * as written is stemmed once per add, however often its chunks hold it.
 */
export type WordMemo = Map<string, Word[]>;

/**
 * `text`'s distinct words, folded, in the order they first appear, each
 * with its stems: what the index holds of a chunk, and what a question
 * asks for. `memo` keeps the words of one add.
 */
export const wordsOf = (text: string, memo: WordMemo = new Map()): Word[] => {
  const words = new Map<string, Set<string>>();
  for (const written of new Set(writtenOf(text))) {
    let found = memo.get(written);
    if (found === undefined) {
      found = wordsOfWritten(written);
      memo.set(written, found);
    }
    for (const { word, stems } of found) {
      const known = words.get(word) ?? new Set<string>();
      for (const stem of stems) {
        known.add(stem);
      }
      words.set(word, known);
    }
  }
  return [...words].map(([word, stems]) => ({ word, stems: [...stems] }));
};

/** Every language's stop words, folded and cut as a question's words are. */
const stopWords: ReadonlySet<string> = new Set(
  Object.values(stopWordLists).flatMap(
    (list) => foldForSearch(list).match(wordPattern) ?? []
  )
);

/** Whether a folded word is outside the shared stop lists. */
export const isTelling = (word: string): boolean => !stopWords.has(word);

// For the extraction threshold, one unspaced run may be a whole sentence.
// Keep the word index and its single-word presence check unchanged.
const unspaced =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
const wordSegments = lazy(
  () => new Intl.Segmenter("und", { granularity: "word" })
);

/**
 * Count telling words, including repeats, only up to the threshold.
 * Stop words depend on the folded word alone, so no stemming is needed.
 */
export const hasTellingWords = (question: string, minimum: number): boolean => {
  let count = 0;
  if (minimum > 1 && unspaced.test(question)) {
    for (const { segment, isWordLike } of wordSegments().segment(question)) {
      if (isWordLike === true && isTelling(foldForSearch(segment))) {
        count += 1;
        if (count >= minimum) {
          return true;
        }
      }
    }
    return false;
  }
  return writtenOf(question).some((written) =>
    foldedOf(written).some((word) => {
      if (isTelling(word)) {
        count += 1;
      }
      return count >= minimum;
    })
  );
};

export const hasTellingWord = (question: string): boolean =>
  hasTellingWords(question, 1);

/**
 * A chunk's words as the index holds them, each space-separated: its
 * distinct words as written (folded), and the distinct stems of them that
 * are not the word itself. `words` is never longer than the folded chunk
 * (distinct words, one space apart); `stems` at most ten times as long (a
 * word has at most two stems per language, none longer than the word),
 * and in prose about half as long as the chunk.
 */
export interface Indexed {
  words: string;
  stems: string;
}

/** `text`'s words and stems, as `indexWords` writes them. */
export const indexedOf = (text: string, memo?: WordMemo): Indexed => {
  const words = wordsOf(text, memo);
  return {
    words: words.map(({ word }) => word).join(" "),
    stems: [...new Set(words.flatMap(({ stems }) => stems))].join(" "),
  };
};

/** `words` as one FTS5 query: any of them, each a quoted word. */
const anyOf = (words: readonly string[]): string =>
  words.map((word) => `"${word}"`).join(" OR ");

/**
 * A telling word of a question, as two FTS5 queries: `exact` finds it as
 * written; `forms` finds it or any of its stems, asked of `chunk_words`
 * (a chunk's word is one of them) and of `chunk_stems` (one of them is
 * among a chunk's word's stems). So a chunk's word matches when the two
 * share a stem, or one is the other's stem (`holdsTerm`). Built here from
 * quoted words alone, so nothing of FTS5's query syntax comes from the
 * question. `word` and `stems` are the word itself, folded, and its stems
 * that are no stop word (`termsOf`).
 */
export interface Term extends Word {
  exact: string;
  forms: string;
}

/**
 * A question's words, as recall asks for them: `telling`, the words that
 * say what it is about; `stops`, its stop words, each a quoted word, which
 * only order what the telling words found. At most `maxTerms` of each.
 *
 * A question of stop words alone, or of no word at all ("and him?",
 * "what about that?", "👍"), has no telling words and no stop words, so
 * recall searches it neither by words nor by meaning, only for the
 * entities it names by their names ("Who is Will?": recall.ts `find`).
 * Whatever words or meaning found would be unrelated, yet would take the
 * budget and mark the chat for what it read. A follow-up such as "and
 * him?" is searched in the words the chat's analysis gives it (core's
 * turn-recall.ts), and a phrase of common words is found when quoted, as
 * an exact part (exact.ts).
 */
export interface Terms {
  telling: Term[];
  stops: string[];
}

/** `question`'s terms (above). */
export const termsOf = (question: string): Terms => {
  const words = wordsOf(question);
  const telling = words.filter(({ word }) => isTelling(word));
  if (telling.length === 0) {
    return { telling: [], stops: [] };
  }
  return {
    telling: telling.slice(0, maxTerms).map(({ word, stems }) => {
      // Every stemmer stems every word, so a word can get a stem that is
      // a stop word of one of the languages (Dutch "weer" the English
      // "we", "vorige" the Dutch "voor"). Such a stem says no more than
      // the stop word: as a form, it would find every text that has it.
      const forms = stems.filter((stem) => !stopWords.has(stem));
      return {
        word,
        stems: forms,
        exact: anyOf([word]),
        forms: anyOf([word, ...forms]),
      };
    }),
    stops: words
      .filter(({ word }) => stopWords.has(word))
      .slice(0, maxTerms)
      .map(({ word }) => anyOf([word])),
  };
};

/** Match any of the terms against many words with one set of forms. */
export const matchesAny = (terms: readonly Word[]) => {
  const forms = new Set(terms.flatMap(({ word, stems }) => [word, ...stems]));
  return ({ word, stems }: Word) =>
    forms.has(word) || stems.some((stem) => forms.has(stem));
};

/**
 * Whether `words` (a text's, `wordsOf`) hold `term` in one of its forms,
 * as the word indexes match it: the same word, a word among its stems, a
 * word whose stems hold it, or a shared stem.
 */
export const holdsTerm = (words: readonly Word[], term: Word): boolean =>
  words.some(matchesAny([term]));

/**
 * `text`'s words in order, folded, repeats kept: the words `wordsOf` holds,
 * cut the same way, without their stems. What an exact match compares, a
 * question's phrase against a chunk's text (exact.ts).
 */
export const sequenceOf = (text: string): string[] =>
  writtenOf(text).flatMap(foldedOf);

/** A word of a text, folded, and where it is written: `[start, end)`. */
export interface PlacedWord {
  word: string;
  start: number;
  end: number;
}

/** Direction marks may be escaped or literal depending on the surrounding
 * script. Keep the same offsets in both cases by masking them in place. */
const directionMark = /[\u{200E}\u{200F}\u{61C}]|\\u\{(?:200E|200F|61C)\}/giu;

// Evidence is stricter than search. Keep a number with its operator, sign,
// currency and unit, so even a quote beginning or ending there cannot
// silently drop one. Keep punctuation inside identifiers, but allow prose
// punctuation and quotation marks around a run of words to vary.
// A list marker is separate. Only a sign touching the currency or
// number belongs to it. Never take the currency of the next amount.
const amount = String.raw`(?:[+\p{Dash}]?\p{Sc}[ \t]*|\p{Sc}[ \t]*[+\p{Dash}]|[+\p{Dash}])?[.,]?(?=\p{N})`;
// Only negations bind to words. Other operators need an amount so markup,
// email addresses and key=value pairs still read as ordinary words.
const comparison = String.raw`(?<![!<>=≠≤≥+*/\p{Dash}])(?:!==?|≠|(?<![\p{L}\p{N}])<>(?=[ \t])|(?:={1,3}|[<>]=?|<>|[≤≥])(?=[ \t]*${amount}))[ \t]*`;
const identifier = String.raw`${wordPattern.source}(?:[.@_/#\p{Dash}]${wordPattern.source}|(?<=\p{N}),\p{N}+)*`;
const suffix = String.raw`(?:[ \t]*[%‰]|(?<=\p{N})[ \t]*\p{Sc}(?![ \t]*[+\p{Dash}]?[.,]?\p{N})|\+\+|#)?`;
const quoteToken = new RegExp(
  `${shownEscape}|(?:${comparison})?(?:${amount})?${identifier}${suffix}`,
  "gu"
);

// Mask in place so offsets still address the original UTF-16 text.
// Match Unicode dashes as written, including supplementary code points.
const quotePunctuation = /[＋％＄＜＞＝！＃．，]/gu;
// At the start of a line, read "> 3 people" as quoted text. A currency
// after the marker ("> £50") still makes it a comparison. A quote may
// start mid-line, so only a source has a known line start at offset zero.
const blockquote = /^(?:[ \t]*>)+[ \t]+(?=\p{N})/gmu;

type QuoteInput = "source" | "quote";
const leadingBlockquote = new RegExp(blockquote.source, "u");

// Try a comparison first. The second reading requires a marked source word.
export const quoteInputs = (quote: string): QuoteInput[] =>
  leadingBlockquote.test(quote) ? ["quote", "source"] : ["quote"];

export interface QuoteToken extends PlacedWord {
  blockquote: boolean;
}

export const quoteTokens = function* quoteTokens(
  text: string,
  input: QuoteInput = "quote"
): Generator<QuoteToken> {
  let marked: Set<number> | undefined;
  const masked = text
    .replaceAll(directionMark, (mark) => " ".repeat(mark.length))
    .replaceAll(blockquote, (mark, offset: number) => {
      if (offset === 0 && input === "quote") {
        // Keep only the last sign as a possible comparison, even in ">> 3".
        return mark.replaceAll(/>(?=[ \t]*>)/gu, " ");
      }
      marked ??= new Set<number>();
      marked.add(offset + mark.length);
      return " ".repeat(mark.length);
    })
    .replaceAll(quotePunctuation, (mark) => mark.normalize("NFKC"));
  for (const match of masked.matchAll(quoteToken)) {
    const word = foldForSearch(match[0])
      .replaceAll(/\p{Dash}/gu, "-")
      .replaceAll(/\s+/gu, "");
    if (letterOrDigit.test(word)) {
      yield {
        word,
        start: match.index,
        end: match.index + match[0].length,
        blockquote: marked?.has(match.index) ?? false,
      };
    }
  }
};

export const quoteSlice = (whole: string, start: number, end: number) =>
  quoteTokens(
    whole.slice(start, end),
    start === 0 || whole[start - 1] === "\n" || whole[start - 1] === "\r"
      ? "source"
      : "quote"
  );

export const quoteWordsOf = (
  text: string,
  input: QuoteInput = "quote"
): string[] => Array.from(quoteTokens(text, input), ({ word }) => word);

/**
 * `text`'s words in order, folded, each with where it is written in
 * `text` itself, so a part of the text can be cut around them. Cut word
 * by word as written (without `sequenceOf`'s compatibility folding of the
 * whole text first), so for the rare text whose compatibility forms join
 * or part words, it may differ from `sequenceOf`; a caller falls back then.
 */
export const placedOf = (text: string): PlacedWord[] =>
  [...text.matchAll(wordPattern)].flatMap((match) =>
    foldedOf(match[0].normalize("NFKC").toLowerCase()).map((word) => ({
      word,
      start: match.index,
      end: match.index + match[0].length,
    }))
  );

/** `words` as one FTS5 query: all of them, each a quoted word. */
export const allOf = (words: readonly string[]): string =>
  [...new Set(words)].map((word) => `"${word}"`).join(" AND ");

/**
 * Indexes the words of the chunk at `row`, in the caller's transaction,
 * and the days it mentions (dates.ts `indexDays`). `memo` keeps the words
 * of the add's other chunks.
 */
export const indexWords = (
  sql: SqlStorage,
  row: number,
  text: string,
  memo: WordMemo,
  context = ""
): void => {
  const body = indexedOf(text, memo);
  const prefix = context ? indexedOf(context, memo) : undefined;
  sql.exec(
    "INSERT INTO chunk_words (rowid, text, context) VALUES (?, ?, ?)",
    row,
    body.words,
    prefix?.words ?? ""
  );
  sql.exec(
    "INSERT INTO chunk_stems (rowid, stems, context) VALUES (?, ?, ?)",
    row,
    body.stems,
    prefix?.stems ?? ""
  );
  indexDays(sql, row, text);
};

/**
 * The number of the rules by which words are indexed: bump it whenever
 * folding, the word pattern, the stemmers (a Snowball upgrade) or what the
 * indexes hold of a chunk change, and every store rebuilds its word
 * indexes from its chunks' text (`reindexWords`). The stop words are read
 * from the question alone, so changing them needs no bump. 1: words folded
 * without the primary letters, no stems; 2: stems (GRA-1725). The days a
 * chunk mentions (`chunk_days`, dates.ts) are rebuilt with them, so a
 * change to how dates are read bumps it too; their arrival did not
 * (GRA-1798): a bump clears every source's judged quotes for the catch-up
 * to judge again (catch-up.ts), a cost a new index beside the others need
 * not pay, so chunks added before it mention no day until the next
 * rebuild and are found by their words alone, as before. A store's
 * number is 0 when its indexes were made anew and empty (migration 0006,
 * GRA-1729), so it rebuilds them whatever the rules.
 */
export const wordsVersion = 2;

/**
 * Most chunks a tick re-indexes while a store's word indexes are behind
 * (`reindexWords`), in one transaction, before its queue: the store's
 * `work`. Measured in workerd on this machine on full-size chunks (1,930
 * characters, every word different, the most stemming a chunk asks): 171
 * to 202 ms a tick for 200, about 1 ms a chunk; prose, whose words repeat,
 * costs less. A store of 100,000 chunks rebuilds in 500 ticks, some eight
 * hours at a tick a minute, while the queue runs every tick.
 */
export const reindexPerTick = 200;

/**
 * Indexes the words of the memory at `row`, its statement, in the
 * caller's transaction, as a chunk's (`indexWords`): in `memory_words`
 * and `memory_stems` (migration 0008).
 */
export const indexMemoryWords = (
  sql: SqlStorage,
  row: number,
  statement: string,
  memo: WordMemo
): void => {
  const { words, stems } = indexedOf(statement, memo);
  sql.exec("INSERT INTO memory_words (rowid, text) VALUES (?, ?)", row, words);
  sql.exec("INSERT INTO memory_stems (rowid, stems) VALUES (?, ?)", row, stems);
};

const skillTerms = z.array(z.string());

/** Both a new card and a word rebuild use the same stored metadata. */
export const indexSkillWords = (sql: SqlStorage, row: number): void => {
  const card = sql
    .exec<{
      title: string;
      summary: string;
      triggers: string;
      tags: string;
      tools: string;
    }>(
      "SELECT title, summary, triggers, tags, tools FROM skill_cards WHERE version_row = ?",
      row
    )
    .one();
  const fields = [card.triggers, card.tags, card.tools].flatMap((field) =>
    skillTerms.parse(JSON.parse(field))
  );
  const { words, stems } = indexedOf(
    [card.title, card.summary, ...fields].join(" ")
  );
  sql.exec(
    "INSERT INTO skill_words (rowid, terms) VALUES (?, ?)",
    row,
    `${words} ${stems}`
  );
};

/**
 * Marks the store's word indexes as built by the current rules when it
 * holds no chunks, memories or skill cards: nothing to rebuild. Run as the store
 * starts: a new store's migrations leave its rules number 0 (migration
 * 0006), and an empty store has nothing to rebuild after a change of
 * `wordsVersion` either.
 */
export const markWordsCurrentIfEmpty = (sql: SqlStorage): void => {
  sql.exec(
    `UPDATE word_index SET version = ?1, target = ?1, cursor = 0, memory_cursor = 0, skill_cursor = 0
    WHERE id = 1 AND version <> ?1 AND NOT EXISTS (SELECT 1 FROM chunks)
      AND NOT EXISTS (SELECT 1 FROM memories) AND NOT EXISTS (SELECT 1 FROM skill_cards)`,
    wordsVersion
  );
};

/**
 * The next `limit` memories after `cursor` re-indexed (`indexMemoryWords`):
 * the last one's row, or null past the last memory.
 */
const reindexMemories = (
  sql: SqlStorage,
  cursor: number,
  limit: number
): number | null => {
  const batch = sql
    .exec<{ row: number; statement: string }>(
      "SELECT row, statement FROM memories WHERE row > ? ORDER BY row LIMIT ?",
      cursor,
      limit
    )
    .toArray();
  const memo: WordMemo = new Map();
  for (const { row, statement } of batch) {
    sql.exec("DELETE FROM memory_words WHERE rowid = ?", row);
    sql.exec("DELETE FROM memory_stems WHERE rowid = ?", row);
    indexMemoryWords(sql, row, statement, memo);
  }
  const last = batch.at(-1);
  return last === undefined || batch.length < limit ? null : last.row;
};

/**
 * Rebuilds the word indexes of the next `limit` chunks, in chunk order
 * from where the last batch stopped, when the store's are behind the
 * current rules: each chunk's rows in both indexes deleted and written
 * again from its text, then the place reached saved. Run it in one
 * transaction, so a stop at any point leaves each chunk's rows whole, by
 * the old rules or the new, and the next batch starts after the last one
 * written. Past the last chunk, the memories' word indexes the same way
 * (`memory_words`, `memory_stems`), then the skill cards, before marking the store current.
 * Answers whether more are left.
 *
 * Recall goes on meanwhile: a chunk not yet rebuilt answers by the rules
 * it was indexed by, so a word folded or stemmed otherwise now may miss it
 * until its turn; after migration 0006 made the indexes anew and empty
 * (rules number 0), a chunk is found by no word at all until the rebuild
 * reaches it, `reindexPerTick` (200) chunks a tick, so a store of 100,000
 * chunks is whole again after 500 ticks. New and changed sources are
 * indexed by the current rules
 * as they are added; one added during a rebuild may be rewritten once more
 * by it, the same.
 */
export const reindexWords = (
  sql: SqlStorage,
  limit: number = reindexPerTick
): boolean => {
  const state = sql
    .exec<{
      version: number;
      target: number;
      cursor: number;
      memory_cursor: number;
      skill_cursor: number;
    }>(
      "SELECT version, target, cursor, memory_cursor, skill_cursor FROM word_index WHERE id = 1"
    )
    .one();
  if (state.version === wordsVersion) {
    return false;
  }
  // A rebuild to other rules than these starts over. The chunks first;
  // past the last one (`cursor` -1), the memories, by `memory_cursor`.
  const again = state.target === wordsVersion;
  const cursor = again ? state.cursor : 0;
  const memoryCursor = again ? state.memory_cursor : 0;
  if (!again) {
    // Quotes were judged by the rules before (quotes.ts): no source's
    // judgment counts until it is judged by these, from its first memory
    // (a pass of the catch-up under way starts over: catch-up.ts).
    sql.exec(
      "UPDATE current_versions SET judged_row = NULL WHERE judged_row IS NOT NULL"
    );
    sql.exec("DELETE FROM memory_judging_places");
  }
  if (cursor >= 0) {
    const batch = sql
      .exec<{ row: number; text: string; context: string }>(
        "SELECT row, text, context FROM chunks WHERE row > ? ORDER BY row LIMIT ?",
        cursor,
        limit
      )
      .toArray();
    const memo: WordMemo = new Map();
    for (const { row, text, context } of batch) {
      sql.exec("DELETE FROM chunk_words WHERE rowid = ?", row);
      sql.exec("DELETE FROM chunk_stems WHERE rowid = ?", row);
      sql.exec("DELETE FROM chunk_days WHERE chunk = ?", row);
      indexWords(sql, row, text, memo, context);
    }
    const last = batch.at(-1);
    if (last !== undefined && batch.length === limit) {
      sql.exec(
        "UPDATE word_index SET target = ?, cursor = ?, memory_cursor = 0, skill_cursor = 0 WHERE id = 1",
        wordsVersion,
        last.row
      );
      return true;
    }
  }
  const reached =
    memoryCursor < 0 ? null : reindexMemories(sql, memoryCursor, limit);
  if (reached !== null) {
    sql.exec(
      "UPDATE word_index SET target = ?, cursor = -1, memory_cursor = ?, skill_cursor = 0 WHERE id = 1",
      wordsVersion,
      reached
    );
    return true;
  }
  const cards = sql
    .exec<{ version_row: number }>(
      "SELECT version_row FROM skill_cards WHERE title IS NOT NULL AND version_row > ? ORDER BY version_row LIMIT ?",
      again ? state.skill_cursor : 0,
      limit
    )
    .toArray();
  for (const { version_row: row } of cards) {
    sql.exec("DELETE FROM skill_words WHERE rowid = ?", row);
    indexSkillWords(sql, row);
  }
  const last = cards.at(-1);
  if (last && cards.length === limit) {
    sql.exec(
      "UPDATE word_index SET target = ?, cursor = -1, memory_cursor = -1, skill_cursor = ? WHERE id = 1",
      wordsVersion,
      last.version_row
    );
    return true;
  }
  sql.exec(
    `UPDATE word_index SET version = ?1, target = ?1, cursor = 0, memory_cursor = 0, skill_cursor = 0
    WHERE id = 1`,
    wordsVersion
  );
  return false;
};

/** Whether the word indexes are behind the current rules: a rebuild under way. */
export const wordsRebuilding = (sql: SqlStorage): boolean =>
  sql
    .exec<{ behind: number }>(
      "SELECT version <> ? AS behind FROM word_index WHERE id = 1",
      wordsVersion
    )
    .one().behind === 1;

/**
 * Starts a rebuild of the word indexes from the first chunk, when none is
 * under way: their rules marked as none (0), so the tick rebuilds them a
 * batch at a time (`reindexWords`), by the current rules, while recall
 * goes on with each chunk's rows as they are until its turn. One under
 * way goes on as it is. Answers whether it started one.
 */
export const startWordsRebuild = (sql: SqlStorage): boolean => {
  const started = sql.exec(
    "UPDATE word_index SET version = 0, target = 0, cursor = 0, memory_cursor = 0, skill_cursor = 0 WHERE id = 1 AND version = ?",
    wordsVersion
  );
  started.toArray();
  return started.rowsWritten > 0;
};

// Orders that must agree wherever passages and memories are ranked: in
// one store's statements or its own cut of their lists, and in a merge of
// several stores' lists (recall-across-stores.ts).

import type { FoundMemory } from "./contract.ts";

/** What UTF-8 writes for a surrogate with no partner: U+FFFD. */
const replacement = 0xff_fd;

/** The code point of `text` at `index`, a lone surrogate as UTF-8 writes it. */
const codePointOf = (text: string, index: number): number => {
  const point = text.codePointAt(index) ?? 0;
  return point >= 0xd8_00 && point <= 0xdf_ff ? replacement : point;
};

/**
 * `a` and `b` as SQLite orders text (BINARY: by their UTF-8 bytes): by
 * code point, which is the same order, so nothing is encoded; a lone
 * surrogate counts as the U+FFFD UTF-8 writes for it. On every tie of
 * recall's orders, so it allocates nothing.
 */
export const byBytes = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  let left = 0;
  let right = 0;
  while (left < a.length && right < b.length) {
    const fromA = codePointOf(a, left);
    const fromB = codePointOf(b, right);
    if (fromA !== fromB) {
      return fromA - fromB;
    }
    left += fromA > 0xff_ff ? 2 : 1;
    right += fromB > 0xff_ff ? 2 : 1;
  }
  return Number(left < a.length) - Number(right < b.length);
};

/** A passage found by meaning, as both orders read it. */
export interface NearPassage {
  score: number;
  addedAt: number;
  source: string;
  position: number;
}

/**
 * The meaning way's order: nearer first; on a tie, the newer version, then
 * by source and place. Of the passage alone, so one store ranks its own
 * and a merge ranks several stores' alike: the nearest of all are among
 * each store's nearest.
 */
export const byNearness = (a: NearPassage, b: NearPassage): number =>
  b.score - a.score ||
  b.addedAt - a.addedAt ||
  byBytes(a.source, b.source) ||
  a.position - b.position;

/** How recall orders valid memories after scoring relevance. */
export interface MemoryOrder {
  confirmed: boolean;
  learnedAt: number;
  confirmedByReader: boolean;
  id: string;
}

/**
 * Each way has already checked validity and scored relevance. Prefer
 * confirmed memories, then newer evidence. Only on a tie prefer the
 * reader's own confirmation. Repeated recall changes nothing. Use
 * this order both for each store's cut and when merging across stores.
 */
export const byFreshness = (a: MemoryOrder, b: MemoryOrder): number =>
  Number(!a.confirmed) - Number(!b.confirmed) ||
  b.learnedAt - a.learnedAt ||
  Number(b.confirmedByReader) - Number(a.confirmedByReader) ||
  byBytes(b.id, a.id);

/** A memory the words way found, as it orders them: its counts first. */
export interface WordsOrder extends MemoryOrder {
  words: number;
  exact: number;
}

/**
 * The words way's order of memories: more of the question's telling words
 * first, then more of them as written, then `byFreshness`.
 */
export const byWordsFound = (a: WordsOrder, b: WordsOrder): number =>
  b.words - a.words || b.exact - a.exact || byFreshness(a, b);

/** At equal coverage prefer a focused passage. One matching stop word
 * offsets roughly one sentence or two of extra text. */
export const charactersPerStop = 560;

export const phrasingOf = (stops: number, length: number): number =>
  stops * charactersPerStop - length;

/** Keep the total swing below the log10(11/2) gap between a
 * common term and one ten times rarer, even with many stop words. */
export const maxLengthPenalty = 0.7;
export const lengthPenalty = (phrasing: number): number =>
  maxLengthPenalty * Math.min(1, Math.max(0, -phrasing / charactersPerStop));

/** Inverse document frequency among the readable hits of this question.
 * The largest posting count is a shared scale, independent of how the
 * hits were split between stores. A stem carries half a literal match. */
export const termWeights = (counts: readonly number[]) => {
  // Checked-only matches have no count. Give them the weight of one hit.
  const scale = Math.max(1, ...counts);
  const weights = counts.map((count) =>
    Math.log10(1 + scale / Math.max(1, count))
  );
  return ({
    terms,
    verbatim,
  }: {
    terms: number[];
    verbatim: number[];
  }): number =>
    terms.reduce(
      (sum, term) =>
        sum + (weights[term] ?? 0) * (verbatim.includes(term) ? 1 : 0.5),
      0
    );
};

/** `memory` as order.ts `byFreshness` orders it. */
export const foundOrder = ({
  confirmed,
  learnedAt,
  confirmedByReader,
  id,
}: FoundMemory): MemoryOrder => ({
  confirmed: confirmed !== null,
  learnedAt: learnedAt.getTime(),
  confirmedByReader,
  id,
});

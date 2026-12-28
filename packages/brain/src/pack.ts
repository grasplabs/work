import { lazy } from "@grasp-os/shared/lazy";

import { packItemTokens, packMemoryTokens } from "./contract.ts";
import type {
  FoundMemory,
  MemoryFoundBy,
  Pack,
  PackContested,
  PackItem,
  PackMemory,
} from "./contract.ts";
import { datesIn, sameDay } from "./dates.ts";
import { foundIn } from "./exact-match.ts";
import type { Exact } from "./exact-match.ts";
import { holdsTerm, placedOf, wordsOf } from "./words.ts";
import type { Word, WordMemo } from "./words.ts";

// How what recall found becomes a pack: fused by rank, then fitted to the
// reader's token budget. Everything here works on what the reader may
// read and nothing else: the lists it is given were found inside the
// store's SQL, joined on the reader's sets (recall.ts). So the order, the
// quotes, what the budget leaves out and whether it was cut short are the
// same as in a store where nothing hidden from the reader exists.

/** A chunk one way of recall found, and how it matched. */
export interface Found extends Omit<PackItem, "whole"> {
  /** The chunk's row: the same chunk in two lists is one item. */
  row: number;
}

/**
 * What a way's list holds: a passage, or a memory with the other sides
 * of its fact when contested (`rivals`, packed right after it). `key` is
 * the same for the same passage or memory in any list.
 */
export type Entry =
  | { kind: "passage"; key: string; passage: Found; asked?: Asked }
  | {
      kind: "memory";
      key: string;
      memory: FoundMemory;
      found: MemoryFoundBy;
      previous?: { key: string; memory: FoundMemory };
      rivals: readonly { key: string; memory: FoundMemory }[];
      support?: {
        key: string;
        memory: FoundMemory;
        rivals: readonly { key: string; memory: FoundMemory }[];
      };
    };

/**
 * Reciprocal rank fusion's constant: a list's first result scores 1/61,
 * its tenth 1/70. The usual value (Cormack, Clarke and Büttcher, 2009),
 * kept: the evaluation showed no reason to move it.
 */
const fusionK = 60;
// A lower cap lost supporting text in multilingual follow-ups and on
// embedding timeout. Lower ranks can still contribute cited excerpts.
const wholePassages = 8;

/**
 * `lists`, each best first, as one list by reciprocal rank fusion: an
 * entry scores the sum of 1 / (60 + its rank) over the lists that hold
 * it, so one found high by any way comes near the top, and one found by
 * several ways above one found by one. Ties go to the entry with the
 * better rank in a list, then to the list given first. An entry in
 * several lists keeps how the first list given found it. Only ranks
 * count, never a list's own scores (a cosine and a count of words don't
 * compare), so vectors are one more list, given last: a chunk found by
 * meaning alone says so. Passages and memories are fused alike.
 */
export const fuseRanks = (
  lists: readonly (readonly Entry[])[],
  automatic = false,
  dates: ReadonlySet<number> = new Set()
): { ranked: Entry[]; trimmed: boolean } => {
  const scored = new Map<
    string,
    { entry: Entry; score: number; signals: number; best: number; list: number }
  >();
  for (const [list, ranked] of lists.entries()) {
    for (const [index, entry] of ranked.entries()) {
      const rank = index + 1;
      const known = scored.get(entry.key);
      if (known === undefined) {
        scored.set(entry.key, {
          entry,
          score: 1 / (fusionK + rank),
          signals: 1,
          best: rank,
          list,
        });
      } else {
        known.signals += 1;
        known.score += 1 / (fusionK + rank);
        if (rank < known.best) {
          known.best = rank;
          known.list = list;
        }
      }
    }
  }
  const sorted = [...scored.values()].toSorted(
    (a, b) => b.score - a.score || a.best - b.best || a.list - b.list
  );
  const [first] = sorted;
  // A follow-up may need the next passage of the corroborated source,
  // even when that passage only shares one word with the question.
  const cited =
    first && first.signals > 1 && first.entry.kind === "passage"
      ? first.entry.passage
      : undefined;
  const supportsLeader = ({ source, version }: Found) =>
    cited?.source === source && cited.version === version;
  const leader = Math.min(first?.score ?? 0, 2 / (fusionK + 1));
  // Against two firsts a lone signal must rank in the widening window.
  // With less corroboration allow one more passage excerpt. Memory
  // statements have no widening window and use only the relative floor.
  const floor = automatic
    ? (leader * (fusionK + 1)) / (2 * (fusionK + wholePassages))
    : 0;
  const passageFloor = automatic
    ? Math.max(floor, 1 / (fusionK + wholePassages + 1))
    : 0;
  const ranked = sorted
    .filter(
      ({ score, signals, entry }) =>
        score >= (entry.kind === "memory" ? floor : passageFloor) ||
        signals >= 2 ||
        (entry.kind === "memory"
          ? entry.memory.contested || entry.found === "entities"
          : entry.passage.found === "exact" ||
            dates.has(entry.passage.row) ||
            supportsLeader(entry.passage))
    )
    .map(({ entry }) => entry);
  return { ranked, trimmed: ranked.length < sorted.length };
};

/** Most characters of a quote: about a sentence or two. */
export const quoteMaxLength = 400;

// On first use: making the first segmenter of a kind loads its break rules.
const sentences = lazy(
  () => new Intl.Segmenter("und", { granularity: "sentence" })
);

const whitespace = /\s/u;

/** `text` in pieces of at most `quoteMaxLength`, cut at whitespace where it can. */
const piecesOf = (text: string): string[] => {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > quoteMaxLength) {
    let cut = quoteMaxLength;
    while (cut > 0 && !whitespace.test(rest.charAt(cut))) {
      cut -= 1;
    }
    if (cut === 0) {
      // No whitespace: cut at the most, never inside a surrogate pair.
      cut =
        (rest.codePointAt(quoteMaxLength - 1) ?? 0) > 0xff_ff
          ? quoteMaxLength - 1
          : quoteMaxLength;
    }
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  pieces.push(rest);
  return pieces.filter((piece) => piece.length > 0);
};

/** What a quote is chosen for: the question's telling words and exact parts. */
export interface Asked {
  terms: readonly Word[];
  exacts: readonly Exact[];
}

/**
 * Where in `text` the first of `exacts` it holds is written, `[start,
 * end)`, or none.
 */
const placeOfExact = (
  text: string,
  exacts: readonly Exact[]
): [number, number] | undefined => {
  const placed = placedOf(text);
  for (const exact of exacts) {
    if (exact.kind === "date") {
      const dated = datesIn(text).find(({ days }) =>
        days.some((day) => exact.days.some((asked) => sameDay(day, asked)))
      );
      if (dated !== undefined) {
        return [dated.start, dated.end];
      }
      continue;
    }
    const { words } = exact;
    for (let start = 0; start + words.length <= placed.length; start += 1) {
      if (words.every((word, at) => placed[start + at]?.word === word)) {
        return [
          placed[start]?.start ?? 0,
          placed[start + words.length - 1]?.end ?? 0,
        ];
      }
    }
  }
  return undefined;
};

/**
 * A part of `text` of at most `quoteMaxLength` around `[start, end)`,
 * cut at whitespace on both sides (so never inside a word or a surrogate
 * pair), or the span itself when it is longer.
 */
const windowOf = (text: string, start: number, end: number): string => {
  const room = quoteMaxLength - (end - start);
  if (room <= 0) {
    return text.slice(start, end);
  }
  const to = Math.min(
    text.length,
    Math.max(0, start - Math.floor(room / 2)) + quoteMaxLength
  );
  let from = Math.max(0, to - quoteMaxLength);
  let cut = to;
  // Whole words only: start just past whitespace, end just before it,
  // never into the span.
  while (from < start && !whitespace.test(text.charAt(from - 1)) && from > 0) {
    from += 1;
  }
  while (cut > end && cut < text.length && !whitespace.test(text.charAt(cut))) {
    cut -= 1;
  }
  return text.slice(from, cut).trim();
};

/**
 * The part of `text` that best answers `asked`: its sentence (or, for a
 * sentence over `quoteMaxLength`, its piece) holding the most of the
 * question's exact parts, then the most of its telling words in any form;
 * the first on a tie. The text itself when it is one such part. When the
 * text holds an exact part that no piece holds whole (it crosses where a
 * long sentence is cut), a window of at most `quoteMaxLength` around it
 * instead, so a quote of a chunk found as exact always holds what it was
 * found by. A chunk found by meaning alone may hold none of the question's
 * words: then every part ties and the quote is its first sentence, its
 * opening, the one part that claims nothing about which sentence carries
 * the meaning (the store has a vector of the chunk only, never of its
 * sentences).
 */
export const quoteOf = (
  text: string,
  { terms, exacts }: Asked,
  memo: WordMemo = new Map()
): string => {
  const parts = [...sentences().segment(text)].flatMap(({ segment }) =>
    piecesOf(segment.trim())
  );
  const every = exacts.map((_, index) => index);
  let best = parts[0] ?? text;
  let bestScore = -1;
  let bestExact = 0;
  for (const part of parts) {
    const words = wordsOf(part, memo);
    const exact = foundIn(part, exacts, every).length;
    const score =
      exact * (terms.length + 1) +
      terms.filter((term) => holdsTerm(words, term)).length;
    if (score > bestScore) {
      best = part;
      bestScore = score;
      bestExact = exact;
    }
  }
  if (bestExact > 0) {
    return best;
  }
  const place = placeOfExact(text, exacts);
  return place === undefined ? best : windowOf(text, place[0], place[1]);
};

/** `found` as an item of the pack, given `text`. */
const itemOf = (
  {
    source,
    version,
    position,
    found: how,
    addedAt,
    evidenceWeek,
    readAt,
  }: Found,
  text: string,
  whole: boolean
): PackItem => ({
  source,
  version,
  position,
  text,
  whole,
  found: how,
  addedAt,
  ...(evidenceWeek === undefined ? {} : { evidenceWeek }),
  ...(readAt === undefined ? {} : { readAt }),
});

/** `memory` as a memory of the pack, its statement alone. */
const memoryItemOf = (
  memory: FoundMemory,
  found: MemoryFoundBy
): PackMemory => ({
  memory: memory.id,
  about: memory.about,
  attribute: memory.attribute,
  object: memory.object,
  type: memory.type,
  statement: memory.statement,
  quote: null,
  context: null,
  source: memory.source,
  ...(memory.evidenceWeek === undefined
    ? {}
    : { evidenceWeek: memory.evidenceWeek }),
  writer: memory.writer,
  speaker: memory.speaker,
  validFrom: memory.validFrom,
  validUntil: memory.validUntil,
  learnedAt: memory.learnedAt,
  contested: memory.contested,
  ...(memory.supersededBy === undefined
    ? {}
    : { supersededBy: memory.supersededBy, supersededAt: memory.supersededAt }),
  confirmed: memory.confirmed !== null,
  found,
});

/** What the pack holds of an entry so far. */
type Held =
  | { kind: "passage"; found: Found; item: PackItem | null }
  | {
      kind: "memory";
      found: FoundMemory;
      item: PackMemory;
      dedupedQuote: boolean;
    };

/** Two neighbouring chunks can select the same boundary sentence. Pay
 * for that quote once, but keep both places for the whole-passage pass. */
const sharesQuote = (held: Held, found: Found, quote: string): boolean => {
  if (
    held.kind !== "passage" ||
    held.item?.text !== quote ||
    held.found.source !== found.source ||
    held.found.version !== found.version
  ) {
    return false;
  }
  const [first, second] =
    held.found.position < found.position
      ? [held.found, found]
      : [found, held.found];
  return (
    first.position + 1 === second.position &&
    first.text.endsWith(quote) &&
    second.text.startsWith(quote)
  );
};

/**
 * The contested facts among `memories`: each entity's attribute for
 * which the pack holds more than one side, in the order of its first.
 */
const contestedOf = (packed: readonly Held[]): PackContested[] => {
  const facts = new Map<string, PackContested>();
  for (const hold of packed) {
    if (hold.kind !== "memory") {
      continue;
    }
    const { memory, attribute, contested } = hold.item;
    const about = hold.found.linkedAbout ?? hold.item.about;
    if (!contested || attribute === null) {
      continue;
    }
    const key = JSON.stringify([about, attribute]);
    const fact = facts.get(key) ?? { about, attribute, memories: [] };
    fact.memories.push(memory);
    facts.set(key, fact);
  }
  return [...facts.values()].filter(({ memories }) => memories.length > 1);
};

/** Only a packed span at this exact citation can replace a copy.
 * A matching excerpt need not include the rest of the context. */
const packedSpan = (
  held: readonly Held[],
  { source, context }: FoundMemory,
  text: string
): boolean =>
  source !== null &&
  context !== null &&
  held.some(
    (hold) =>
      hold.kind === "passage" &&
      hold.item?.source === source.source &&
      hold.item.version === source.version &&
      hold.item.position === context.position &&
      hold.item.text.includes(text)
  );

type HeldMemory = Extract<Held, { kind: "memory" }>;

const addQuote = (
  held: readonly Held[] | undefined,
  hold: HeldMemory,
  fits: (more: number) => boolean
): void => {
  const { found, item } = hold;
  const { quote } = found;
  if (quote === null) {
    return;
  }
  if (held && packedSpan(held, found, quote)) {
    hold.dedupedQuote = true;
    return;
  }
  if (fits(packMemoryTokens({ ...item, quote }) - packMemoryTokens(item))) {
    item.quote = quote;
  }
};

// A later passage may now cover an earlier quote. Return its cost
// before fitting context, without changing who got first claim on it.
const refundCoveredQuotes = (held: readonly Held[]): number => {
  let refund = 0;
  for (const hold of held) {
    if (
      hold.kind === "memory" &&
      hold.item.quote !== null &&
      packedSpan(held, hold.found, hold.item.quote)
    ) {
      const before = packMemoryTokens(hold.item);
      hold.item.quote = null;
      hold.dedupedQuote = true;
      refund += before - packMemoryTokens(hold.item);
    }
  }
  return refund;
};

const addContext = (
  held: readonly Held[] | undefined,
  { found, item, dedupedQuote }: HeldMemory,
  fits: (more: number) => boolean
): void => {
  const { context } = found;
  if (
    context === null ||
    (item.quote === null && !dedupedQuote) ||
    (held && packedSpan(held, found, context.text))
  ) {
    return;
  }
  if (fits(packMemoryTokens({ ...item, context }) - packMemoryTokens(item))) {
    item.context = context;
  }
};

/**
 * `fused`, best first, fitted to `budget` tokens (contract.ts
 * `packItemTokens`, `packMemoryTokens`), in three passes, each best first,
 * leaving out what no longer fits and going on with the next: first each
 * passage's quote and each memory's statement (a contested memory's other
 * sides right after it, all of them or none: `contested` lists only facts
 * whose every side is packed); then whole chunks (the leading passages
 * only in automatic mode) and each memory's quote; then each memory's
 * surrounding passage unless it was already packed. Cut
 * short when the budget left anything out.
 */
export const packOf = (
  fused: readonly Entry[],
  asked: Asked,
  budget: number,
  notFound: string[],
  automatic = false
): Pack => {
  let left = budget;
  let truncated = false;
  const held: Held[] = [];
  const placed = new Set<string>();
  // Each word is stemmed once for the whole pack, however many quotes
  // hold it.
  const memo: WordMemo = new Map();
  // A memory with the other sides of its contested fact, held or left
  // out together: a contested fact is packed with every side the reader
  // may read, or with none, and nothing of a group left out takes room.
  // A side left out once (its group didn't fit) keeps the rest of its
  // fact out too.
  const skipped = new Set<string>();
  const holdGroup = (
    group: readonly { key: string; memory: FoundMemory; found: MemoryFoundBy }[]
  ): void => {
    const fresh = group.filter(({ key }) => !placed.has(key));
    for (const { key } of fresh) {
      placed.add(key);
    }
    if (fresh.length === 0) {
      return;
    }
    const items = fresh.map(({ memory, found }) => ({
      memory,
      item: memoryItemOf(memory, found),
    }));
    const cost = items.reduce(
      (sum, { item }) => sum + packMemoryTokens(item),
      0
    );
    if (group.some(({ key }) => skipped.has(key)) || cost > left) {
      truncated = true;
      for (const { key } of fresh) {
        skipped.add(key);
      }
      return;
    }
    left -= cost;
    for (const { memory, item } of items) {
      held.push({ kind: "memory", found: memory, item, dedupedQuote: false });
    }
  };
  const holdMemory = (entry: Extract<Entry, { kind: "memory" }>) => {
    if (entry.support) {
      const { key, memory, rivals } = entry.support;
      holdGroup([
        { key, memory, found: "entities" },
        ...rivals.map((rival) => ({ ...rival, found: "contested" as const })),
      ]);
      if (skipped.has(key)) {
        // A later step may have found another side of this dispute.
        // It cannot reintroduce the group without its evidence.
        truncated = true;
        for (const side of [entry, ...entry.rivals]) {
          skipped.add(side.key);
          placed.add(side.key);
        }
        return;
      }
    }
    holdGroup([
      { key: entry.key, memory: entry.memory, found: entry.found },
      ...entry.rivals.map((rival) => ({
        key: rival.key,
        memory: rival.memory,
        found: "contested" as const,
      })),
    ]);
    if (entry.previous && !skipped.has(entry.key)) {
      holdGroup([{ ...entry.previous, found: entry.found }]);
    }
  };
  for (const entry of fused) {
    if (entry.kind === "memory") {
      holdMemory(entry);
      continue;
    }
    const found = entry.passage;
    // A quote is never empty, so an item costs at least its citation and
    // a token: one that can't fit is left out without choosing its quote.
    if (packItemTokens(itemOf(found, "", false)) + 1 > left) {
      truncated = true;
      continue;
    }
    const quote = quoteOf(found.text, entry.asked ?? asked, memo);
    if (held.some((prior) => sharesQuote(prior, found, quote))) {
      held.push({ kind: "passage", found, item: null });
      continue;
    }
    const item = itemOf(found, quote, quote === found.text);
    const cost = packItemTokens(item);
    if (cost <= left) {
      left -= cost;
      held.push({ kind: "passage", found, item });
    } else {
      truncated = true;
    }
  }
  // Then more of each, in two passes: what a memory says it rests on comes
  // before the passage around it.
  const fits = (more: number): boolean => {
    if (more <= left) {
      left -= more;
      return true;
    }
    truncated = true;
    return false;
  };
  const deduplicateAgainst = automatic ? held : undefined;
  let passages = 0;
  for (const hold of held) {
    if (hold.kind === "passage") {
      passages += 1;
      if (automatic && passages > wholePassages) {
        continue;
      }
      const whole = itemOf(hold.found, hold.found.text, true);
      if (
        hold.item?.whole !== true &&
        fits(
          packItemTokens(whole) -
            (hold.item === null ? 0 : packItemTokens(hold.item))
        )
      ) {
        hold.item = whole;
      }
    } else {
      addQuote(deduplicateAgainst, hold, fits);
    }
  }
  if (automatic) {
    left += refundCoveredQuotes(held);
  }
  for (const hold of held) {
    if (hold.kind === "memory") {
      addContext(deduplicateAgainst, hold, fits);
    }
  }
  const items = held.flatMap((hold) =>
    hold.kind === "passage" && hold.item !== null ? [hold.item] : []
  );
  const memories = held.flatMap((hold) =>
    hold.kind === "memory" ? [hold.item] : []
  );
  return {
    items,
    memories,
    contested: contestedOf(held),
    notFound,
    truncated,
  };
};

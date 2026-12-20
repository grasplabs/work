import { shownEscape, unseenShown } from "@grasp-os/shared/unseen-shown";

import { failureOf, runStart } from "./word-run.ts";
import { quoteInputs, quoteTokens } from "./words.ts";
import type { QuoteToken } from "./words.ts";

/** Half-open UTF-16 offsets in chunks.text, excluding its search context. */
export interface EvidenceSpan {
  chunkPosition: number;
  quoteStart: number;
  quoteEnd: number;
}

const escape = new RegExp(shownEscape, "gu");

/** A token covers a whole escape. A matching punctuation wrapper can
 * still stop inside one, in which case leave that wrapper out. */
const bodyOffset = (
  shown: string,
  offset: number,
  edge: "start" | "end" | "wrapper"
): number | null => {
  let removed = 0;
  for (const match of shown.matchAll(escape)) {
    if (match.index >= offset) {
      break;
    }
    const units = Number.parseInt(match[0].slice(3, -1), 16) > 0xff_ff ? 2 : 1;
    const end = match.index + match[0].length;
    if (offset < end) {
      if (edge === "wrapper") {
        return null;
      }
      return match.index - removed + (edge === "end" ? units : 0);
    }
    removed += match[0].length - units;
  }
  return offset - removed;
};

interface Passage {
  text: string;
  position: number;
}

interface IndexedPassage {
  position: number;
  length: number;
  shown: string;
  tokens: QuoteToken[];
  words: string[];
}

const locateQuote = (
  { shown, position, length, tokens }: IndexedPassage,
  at: number,
  quote: string,
  quoted: QuoteToken[]
): EvidenceSpan | null => {
  const first = tokens[at];
  const last = tokens[at + quoted.length - 1];
  if (!first || !last) {
    return null;
  }
  const prefix = quote.slice(0, quoted[0]?.start);
  const suffix = quote.slice(quoted.at(-1)?.end);
  const start = shown.endsWith(prefix, first.start)
    ? first.start - prefix.length
    : first.start;
  const end = shown.startsWith(suffix, last.end)
    ? last.end + suffix.length
    : last.end;
  const quoteStart =
    bodyOffset(shown, start, "wrapper") ??
    bodyOffset(shown, first.start, "start");
  const quoteEnd =
    bodyOffset(shown, end, "wrapper") ?? bodyOffset(shown, last.end, "end");
  return quoteStart !== null &&
    quoteEnd !== null &&
    quoteStart >= 0 &&
    quoteStart < quoteEnd &&
    quoteEnd <= length
    ? { chunkPosition: position, quoteStart, quoteEnd }
    : null;
};

export const storedChunks = (
  sql: SqlStorage,
  source: string,
  version: number
) =>
  sql.exec<{ position: number; text: string }>(
    `SELECT c.position,c.text FROM source_versions v
  JOIN chunks c ON c.version_row=v.row WHERE v.source=? AND v.version=? ORDER BY c.position`,
    source,
    version
  );

/** One lazy pass over a version per write. Only compare passages holding
 * the rarest token. A quote split over a cut has no single-chunk span. */
export const evidenceIn = (
  chunks: () => Iterable<Passage>,
  budget?: { steps: number }
) => {
  const work = budget ?? { steps: 0 };
  const byWord = new Map<string, IndexedPassage[]>();
  let indexed = false;
  const spans = new Map<string, EvidenceSpan | null>();
  const find = (
    quote: string,
    quoted: QuoteToken[],
    requireMarker: boolean
  ): EvidenceSpan | null => {
    const run = quoted.map(({ word }) => word);
    let candidates: IndexedPassage[] | undefined;
    for (const word of run) {
      const places = byWord.get(word);
      if (!places) {
        return null;
      }
      if (!candidates || places.length < candidates.length) {
        candidates = places;
      }
    }
    const failure = failureOf(run, work);
    for (const passage of candidates ?? []) {
      const at = runStart(
        passage.words,
        { from: 0, to: passage.words.length },
        run,
        failure,
        work,
        requireMarker
          ? (start) => passage.tokens[start]?.blockquote === true
          : undefined
      );
      if (at !== -1) {
        // Mapping a match back to the body scans the shown escapes.
        work.steps += passage.shown.length;
        return locateQuote(passage, at, quote, quoted);
      }
    }
    return null;
  };
  const resolve = (quote: string): EvidenceSpan | null => {
    if (!indexed) {
      for (const { text, position } of chunks()) {
        work.steps += text.length;
        const shown = unseenShown(text);
        const tokens = [...quoteTokens(shown, "source")];
        const words = tokens.map(({ word }) => word);
        const passage = { position, length: text.length, shown, tokens, words };
        for (const word of new Set(words)) {
          const places = byWord.get(word);
          if (places) {
            places.push(passage);
          } else {
            byWord.set(word, [passage]);
          }
        }
      }
      indexed = true;
    }
    const known = spans.get(quote);
    if (known !== undefined) {
      return known;
    }
    for (const input of quoteInputs(quote)) {
      const span = find(
        quote,
        [...quoteTokens(quote, input)],
        input === "source"
      );
      if (span) {
        spans.set(quote, span);
        return span;
      }
    }
    spans.set(quote, null);
    return null;
  };
  return resolve;
};

export const spanColumns = (span: EvidenceSpan | null | undefined) =>
  [
    span?.chunkPosition ?? null,
    span?.quoteStart ?? null,
    span?.quoteEnd ?? null,
  ] as const;

interface Citation {
  source: string;
  version: number;
  quote: string;
}

/** Release each version's passage index before loading the next one. */
export const storedSpans = <T>(
  sql: SqlStorage,
  items: T[],
  citationOf: (item: T) => Citation | undefined
) => {
  const groups = new Map<string, { item: T; citation: Citation }[]>();
  for (const item of items) {
    const citation = citationOf(item);
    if (!citation) {
      continue;
    }
    const key = JSON.stringify([citation.source, citation.version]);
    const batch = groups.get(key) ?? [];
    batch.push({ item, citation });
    groups.set(key, batch);
  }
  const spans = new Map<T, EvidenceSpan | null>();
  for (const batch of groups.values()) {
    const [first] = batch;
    if (!first) {
      continue;
    }
    const { source, version } = first.citation;
    const spanOf = evidenceIn(() => storedChunks(sql, source, version));
    for (const { item, citation } of batch) {
      spans.set(item, spanOf(citation.quote));
    }
  }
  return spans;
};

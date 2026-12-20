import { shownEscape, unseenShown } from "@grasp-os/shared/unseen-shown";

import { quoteTokens, quoteWordsOf } from "./words.ts";

/** Half-open UTF-16 offsets in chunks.text, excluding its search context. */
export interface EvidenceSpan {
  chunkPosition: number;
  quoteStart: number;
  quoteEnd: number;
}

const escape = new RegExp(shownEscape, "gu");

/** Map offsets in the model's escaped text back to the stored body. */
const bodyOffset = (shown: string, offset: number): number => {
  let result = offset;
  for (const match of shown.matchAll(escape)) {
    if (match.index >= offset) {
      break;
    }
    const units = Number.parseInt(match[0].slice(3, -1), 16) > 0xff_ff ? 2 : 1;
    result -= match[0].length - units;
  }
  return result;
};

interface Passage {
  text: string;
  position: number;
}

export const locateQuote = (
  { text, position }: Passage,
  quote: string,
  run = quoteWordsOf(quote)
): EvidenceSpan | null => {
  const shown = unseenShown(text);
  const tokens = [...quoteTokens(shown)];
  const at = tokens.findIndex(
    ({ word }, index) =>
      word === run[0] &&
      run.every((part, i) => part === tokens[index + i]?.word)
  );
  if (at === -1) {
    return null;
  }
  const first = tokens[at];
  const last = tokens[at + run.length - 1];
  if (!first || !last) {
    return null;
  }
  // Include matching wrappers and sentence punctuation when the quote
  // actually contains them, without swallowing surrounding text.
  const quoted = [...quoteTokens(quote)];
  const prefix = quote.slice(0, quoted[0]?.start);
  const suffix = quote.slice(quoted.at(-1)?.end);
  const start = shown.slice(0, first.start).endsWith(prefix)
    ? first.start - prefix.length
    : first.start;
  const end = shown.startsWith(suffix, last.end)
    ? last.end + suffix.length
    : last.end;
  return {
    chunkPosition: position,
    quoteStart: bodyOffset(shown, start),
    quoteEnd: bodyOffset(shown, end),
  };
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
export const evidenceIn = (chunks: () => Iterable<Passage>) => {
  const byWord = new Map<string, Passage[]>();
  let indexed = false;
  const spans = new Map<string, EvidenceSpan | null>();
  const resolve = (quote: string): EvidenceSpan | null => {
    if (!indexed) {
      for (const passage of chunks()) {
        for (const word of new Set(quoteWordsOf(unseenShown(passage.text)))) {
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
    const run = quoteWordsOf(quote);
    let candidates: Passage[] | undefined;
    for (const word of run) {
      const places = byWord.get(word);
      if (!places) {
        return null;
      }
      if (!candidates || places.length < candidates.length) {
        candidates = places;
      }
    }
    for (const passage of candidates ?? []) {
      const span = locateQuote(passage, quote, run);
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

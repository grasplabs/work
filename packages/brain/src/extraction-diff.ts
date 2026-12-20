import { lazy } from "@grasp-os/shared/lazy";

import type { QuoteToken } from "./words.ts";
import {
  foldForSearch,
  quoteInputs,
  quoteSlice,
  quoteWordsOf,
  sequenceOf,
} from "./words.ts";

// A correction or attribution may refer to a claim only by pronoun.
// Match folded words, including inflections of common retractions.
const qualifiers = [
  /\b(?:cancel\w*|reject\w*|denied|withdraw\w*|withdrew|retract\w*|scratch|draft|hypothetical|tentative|provisional|pushed to|postpon\w*|moved to|no|not|never|cannot|instead|wrote|forwarded|if|unless|correction)\b/u,
  /\b(?:geannuleerd|afgezegd|ingetrokken|uitgesteld|verplaatst|niet|geen|concept|hypothetisch|voorstel|schreef|doorgestuurd|als|correctie)\b/u,
  /\b(?:abgesagt|storniert|zuruckgezogen|verschoben|nicht|kein\w*|entwurf|hypothetisch|vorschlag|schrieb|weitergeleitet|falls|korrektur)\b/u,
  /\b(?:annul\w*|retire\w*|reporte\w*|pas|plus|jamais|brouillon|hypothetique|proposition|a ecrit|transfere|si|rectification)\b/u,
  /\b(?:cancelad\w*|anulad\w*|retirad\w*|pospuest\w*|aplazad\w*|nunca|borrador|hipotetic\w*|propuesta|escribio|reenviado|correccion)\b/u,
];

export const qualifies = (segment: string, words: string): boolean =>
  /(?:n['’]t\b|\b(?:update|actualizacion|mise a jour|aktualisierung|from|to|cc|subject|date)\s*:)/u.test(
    foldForSearch(segment)
  ) || qualifiers.some((pattern) => pattern.test(words));

export const sentences = lazy(
  () => new Intl.Segmenter("en", { granularity: "sentence" })
);

export const headerEnd = (text: string): number => {
  const blank = text.search(/\r?\n[ \t]*\r?\n/u);
  return blank < 0 ? 300 : Math.max(300, Math.min(1500, blank));
};

interface Span {
  start: number;
  end: number;
}
interface Sentence extends Span {
  key: string;
}

const normalize = (text: string) => text.trim().replaceAll(/\s+/gu, " ");

// Bound both segmentation and the LCS matrix (2 MiB). A document that
// exceeds either budget follows the ordinary piece-by-piece reader.
export const diffCharsMax = 256_000;
const split = (text: string): Sentence[] | undefined => {
  const result: Sentence[] = [];
  for (const { segment, index } of sentences().segment(text)) {
    const key = normalize(segment);
    if (key) {
      result.push({ key, start: index, end: index + segment.length });
      if (result.length > 4000) {
        return undefined;
      }
    }
  }
  return result;
};

// Headers, headings, table columns and qualifiers in either version
// can change the meaning of sentences the excerpt leaves out.
const unsafeChange = ({ start, key }: Sentence, header: number) =>
  start < header ||
  /^#{1,6}\s|\||^(?:=+|-+)$/u.test(key) ||
  qualifies(key, sequenceOf(key).join(" "));

const unmatched = (before: Sentence[], after: Sentence[]) => {
  let start = 0;
  let column = before.length;
  let row = after.length;
  while (
    start < column &&
    start < row &&
    before[start]?.key === after[start]?.key
  ) {
    start += 1;
  }
  while (
    column > start &&
    row > start &&
    before[column - 1]?.key === after[row - 1]?.key
  ) {
    column -= 1;
    row -= 1;
  }
  column -= start;
  row -= start;
  return { start, column, row };
};

/** Compare only the unmatched middle. Intern sentences once so every
 * cell of the bounded longest common subsequence compares two numbers. */
const changes = (
  before: Sentence[],
  after: Sentence[],
  priorHeader: number,
  header: number
): { added: Set<number>; removed: Span[] } | undefined => {
  const bounds = unmatched(before, after);
  const { start } = bounds;
  let { column, row } = bounds;
  if (column * row > 1_000_000) {
    return undefined;
  }
  const ids = new Map<string, number>();
  const idOf = ({ key }: Sentence) => {
    const id = ids.get(key) ?? ids.size;
    ids.set(key, id);
    return id;
  };
  const old = before.slice(start, start + column).map(idOf);
  const current = after.slice(start, start + row).map(idOf);
  const width = column + 1;
  const lengths = new Uint16Array(width * (row + 1));
  for (let i = 0; i < row; i += 1) {
    const offset = (i + 1) * width;
    for (let j = 0; j < column; j += 1) {
      const at = offset + j + 1;
      lengths[at] =
        current[i] === old[j]
          ? (lengths[at - width - 1] ?? 0) + 1
          : Math.max(lengths[at - width] ?? 0, lengths[at - 1] ?? 0);
    }
  }
  const added = new Set<number>();
  const removed: Span[] = [];
  while (row > 0 || column > 0) {
    const at = row * width + column;
    if (row > 0 && column > 0 && current[row - 1] === old[column - 1]) {
      row -= 1;
      column -= 1;
    } else if (column > 0 && lengths[at] === lengths[at - 1]) {
      column -= 1;
      const sentence = before[start + column];
      if (!sentence || unsafeChange(sentence, priorHeader)) {
        return undefined;
      }
      removed.push({ start: sentence.start, end: sentence.end });
    } else {
      row -= 1;
      const sentence = after[start + row];
      if (!sentence || unsafeChange(sentence, header)) {
        return undefined;
      }
      added.add(start + row);
    }
  }
  return { added, removed: removed.toReversed() };
};

export const excerptText = (whole: string, spans: Span[]): string =>
  spans.map(({ start, end }) => whole.slice(start, end)).join("\n[...]\n");

export interface Edit {
  spans: Span[];
  changed: Span[];
}

export interface DocumentDiff extends Edit {
  removed: Span[];
}

export const editOf = (
  prior: string,
  whole: string
): DocumentDiff | undefined => {
  if (Math.max(prior.length, whole.length) > diffCharsMax) {
    return undefined;
  }
  if (prior === whole) {
    return { spans: [], changed: [], removed: [] };
  }
  const before = split(prior);
  const after = split(whole);
  if (!before || !after) {
    return undefined;
  }
  const header = headerEnd(whole);
  const diff = changes(before, after, headerEnd(prior), header);
  if (!diff) {
    return undefined;
  }
  const { added, removed } = diff;
  if (!added.size) {
    return { spans: [], changed: [], removed };
  }
  const selected = new Set<number>();
  const changed: Span[] = [];
  let heading: number | undefined;
  for (const [index, { start, end, key }] of after.entries()) {
    if (start < header) {
      selected.add(index);
    }
    if (/^#{1,6}\s/u.test(key)) {
      heading = index;
    }
    if (added.has(index)) {
      changed.push({ start, end });
      if (heading !== undefined) {
        selected.add(heading);
      }
      selected.add(index - 1);
      selected.add(index);
      selected.add(index + 1);
    }
  }
  const spans: Span[] = [];
  for (const [index, { start, end }] of after.entries()) {
    if (selected.has(index)) {
      const last = spans.at(-1);
      if (last && selected.has(index - 1)) {
        last.end = end;
      } else {
        spans.push({ start: index === 0 ? 0 : start, end });
      }
    }
  }
  return excerptText(whole, spans).length < whole.length * 0.6
    ? { spans, changed, removed }
    : undefined;
};

/** Index continuous passages separately. An occurrence overlaps a changed
 * word range [start, end) exactly when it starts before end and finishes
 * after start. Only those possible starts need comparing. */
const editMatcher = (whole: string, { spans, changed }: Edit) => {
  let next = 0;
  const passages = spans.map(({ start, end }) => {
    const words: QuoteToken[] = [];
    const ranges: Span[] = [];
    let at = start;
    const append = (until: number) => {
      for (const word of quoteSlice(whole, at, until)) {
        words.push(word);
      }
      at = until;
    };
    for (
      let change = changed[next];
      change && change.start < end;
      change = changed[next]
    ) {
      append(change.start);
      const first = words.length;
      append(change.end);
      if (first < words.length) {
        ranges.push({ start: first, end: words.length });
      }
      next += 1;
    }
    append(end);
    return { words, ranges };
  });
  return (quote: string): boolean =>
    quoteInputs(quote).some((input) => {
      const run = quoteWordsOf(quote, input);
      if (!run.length) {
        return false;
      }
      return passages.some(({ words, ranges }) => {
        let at = 0;
        for (const { start, end } of ranges) {
          at = Math.max(at, start - run.length + 1);
          while (at < end && at + run.length <= words.length) {
            const offset = at;
            if (
              (input === "quote" || words[offset]?.blockquote === true) &&
              run.every((word, j) => words[offset + j]?.word === word)
            ) {
              return true;
            }
            at += 1;
          }
        }
        return false;
      });
    });
};

export const changedQuotes = (whole: string, changed: Span[]) =>
  changed.length > 0
    ? editMatcher(whole, {
        spans: [{ start: 0, end: whole.length }],
        changed,
      })
    : () => false;

/** The model's omission marker can never supply evidence, even where
 * ignoring punctuation would otherwise turn it into a valid quote. */
export const quotesEdit = (whole: string, edit: Edit, quote: string) =>
  !quote.includes("[...]") && editMatcher(whole, edit)(quote);

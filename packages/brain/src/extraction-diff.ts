import { lazy } from "@grasp-os/shared/lazy";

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

/** Trace the longest common subsequence backwards. Only additions on
 * the new side need a read. judgeVersion has already handled removals. */
const additions = (before: Sentence[], after: Sentence[]): Set<number> => {
  const width = before.length + 1;
  const lengths = new Uint16Array(width * (after.length + 1));
  for (const [i, current] of after.entries()) {
    const offset = (i + 1) * width;
    for (const [j, prior] of before.entries()) {
      const at = offset + j + 1;
      lengths[at] =
        current.key === prior.key
          ? (lengths[at - width - 1] ?? 0) + 1
          : Math.max(lengths[at - width] ?? 0, lengths[at - 1] ?? 0);
    }
  }
  const changed = new Set<number>();
  let row = after.length;
  let column = before.length;
  while (row > 0) {
    const at = row * width + column;
    if (column > 0 && after[row - 1]?.key === before[column - 1]?.key) {
      row -= 1;
      column -= 1;
    } else if (column > 0 && lengths[at] === lengths[at - 1]) {
      column -= 1;
    } else {
      row -= 1;
      changed.add(row);
    }
  }
  return changed;
};

export const excerptText = (whole: string, spans: Span[]): string =>
  spans.map(({ start, end }) => whole.slice(start, end)).join("\n[...]\n");

export interface Edit {
  spans: Span[];
  changed: Span[];
}

export const editOf = (prior: string, whole: string): Edit | undefined => {
  if (Math.max(prior.length, whole.length) > diffCharsMax) {
    return undefined;
  }
  if (normalize(prior) === normalize(whole)) {
    return { spans: [], changed: [] };
  }
  const before = split(prior);
  const after = split(whole);
  if (!before || !after || before.length * after.length > 1_000_000) {
    return undefined;
  }
  const added = additions(before, after);
  if (!added.size) {
    return { spans: [], changed: [] };
  }
  const header = headerEnd(whole);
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
    ? { spans, changed }
    : undefined;
};

/** Context can explain a change, never supply another copy of a fact.
 * Require a literal occurrence overlapping an edit in the original text,
 * in one continuous displayed passage. Separators supply no evidence. */
export const quotesEdit = (
  whole: string,
  { spans, changed }: Edit,
  quote: string
): boolean =>
  changed.some(({ start, end }) => {
    const left = Math.max(0, start - quote.length + 1);
    const offset = whole.slice(left, end + quote.length - 1).indexOf(quote);
    if (offset === -1) {
      return false;
    }
    const at = left + offset;
    return spans.some(
      (span) => at >= span.start && at + quote.length <= span.end
    );
  });

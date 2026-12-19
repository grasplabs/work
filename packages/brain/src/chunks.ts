// Cut at section headings, then pack paragraphs together. Split oversized
// paragraphs near sentence boundaries. Folding can expand a character into
// several, so both the source and its indexed form must fit with the prefix.
import { lazy } from "@grasp-os/shared/lazy";
import { withinMarkdownLimits } from "@grasp-os/shared/markdown-limits";
import { fromMarkdown } from "mdast-util-from-markdown";

import { foldForSearch } from "./words.ts";

export interface Chunk {
  /** The source passage, including any sentence shared with its neighbour. */
  text: string;
  /** A breadcrumb for search only, including its separating newline. */
  context: string;
}

/** Size a chunk grows to before the next paragraph starts another. */
export const chunkTarget = 1200;

/** Size no chunk ever passes, as given or as indexed. */
export const chunkMax = 2000;

/** A blank line, possibly holding spaces: where paragraphs part. */
const paragraphBreak = /\n[^\S\n]*\n\s*/u;

const whitespace = /\s/u;

/** `text`'s size: its length as given or as indexed, whichever is larger. */
const sizeOf = (text: string): number =>
  Math.max(text.length, foldForSearch(text).length);

/** `end`, or one less when it would part a surrogate pair. */
const atCharacter = (text: string, end: number): number =>
  (text.codePointAt(end - 1) ?? 0) > 0xff_ff ? end - 1 : end;

/**
 * Where to cut `text`, too big for one chunk, so the first part fits: at
 * the last whitespace before the longest start that fits, or, with none,
 * at that start's end. Always past the first character, which alone fits.
 */
const cutOf = (text: string, limit: number): number => {
  // The longest start that fits, among the first `limit` code units:
  // a start's size only grows with it.
  let fits = 0;
  let tooBig = Math.min(text.length, limit) + 1;
  while (tooBig - fits > 1) {
    const middle = Math.floor((fits + tooBig) / 2);
    if (sizeOf(text.slice(0, middle)) <= limit) {
      fits = middle;
    } else {
      tooBig = middle;
    }
  }
  const end = atCharacter(text, fits);
  for (let index = end; index > 0; index -= 1) {
    if (whitespace.test(text.charAt(index))) {
      return index;
    }
  }
  return end > 0 ? end : String.fromCodePoint(text.codePointAt(0) ?? 0).length;
};

const headingStart = /^ {0,3}(?:#{1,3}(?:[ \t]|$)|(?:=+|-+)[ \t]*$)/mu;
const contextMax = 100;

/** Only a labelled subject distinguishes a title from an opening line. */
const titleOf = (opening: string): string =>
  /^subject:(?<subject>.+)$/iu.exec(opening)?.groups?.subject?.trimStart() ??
  "";

interface Section {
  text: string;
  path: string[];
}

interface Heading {
  start: number;
  end: number;
  depth: number;
  label: string;
}

// Outside the full parser's budget, scan only heading and fence lines.
// Never parse inline delimiters, even in a heading's label.
const scannedHeadings = function* scannedHeadings(
  text: string
): Generator<Heading> {
  let fence = "";
  let previous: { start: number; label: string } | undefined;
  for (const line of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/gu)) {
    const start = line.index;
    const end = start + line[0].length;
    const value = line[0].trimEnd();
    const marker = /^ {0,3}(?:`{3,}|~{3,})/u.exec(value);
    const run = marker?.[0].trimStart() ?? "";
    if (fence) {
      if (run.startsWith(fence) && marker?.[0] === value) {
        fence = "";
      }
      continue;
    }
    if (
      marker &&
      (!run.startsWith("`") || !value.slice(marker[0].length).includes("`"))
    ) {
      fence = run;
      previous = undefined;
      continue;
    }
    const hashes = /^ {0,3}#{1,3}(?=[ \t]|$)/u.exec(value);
    if (hashes) {
      const label = value
        .slice(hashes[0].length)
        .replace(/[ \t]#+$/u, "")
        .trim();
      yield { start, end, depth: hashes[0].trimStart().length, label };
      previous = undefined;
    } else if (previous && /^ {0,3}(?:=+|-+)$/u.test(value)) {
      yield { ...previous, end, depth: value.endsWith("=") ? 1 : 2 };
      previous = undefined;
    } else {
      previous = /^ {0,3}[^ \t>#]/u.test(value)
        ? { start, label: value.trimStart() }
        : undefined;
    }
  }
};

const headingsOf = function* headingsOf(text: string): Generator<Heading> {
  if (!headingStart.test(text)) {
    return;
  }
  if (!withinMarkdownLimits(text)) {
    yield* scannedHeadings(text);
    return;
  }
  for (const node of fromMarkdown(text).children) {
    if (node.type !== "heading" || node.depth > 3 || !node.position) {
      continue;
    }
    const { start, end } = node.position;
    const first = node.children[0]?.position?.start.offset;
    const last = node.children.at(-1)?.position?.end.offset;
    if (start.offset !== undefined && end.offset !== undefined) {
      yield {
        start: start.offset,
        end: end.offset,
        depth: node.depth,
        label:
          first === undefined || last === undefined
            ? ""
            : text.slice(first, last),
      };
    }
  }
};

/** Keep consecutive headings with their first paragraph. */
const sectionsOf = (text: string, sourceTitle = ""): Section[] => {
  const opening = text.split(paragraphBreak, 1)[0] ?? "";
  const supplied = sourceTitle.trim();
  const title = supplied === "" ? titleOf(opening.trim()) : supplied;
  const stack = [title];
  const sections: Section[] = [];
  let start = 0;
  // Keep the title with the first heading only if it is the opening paragraph.
  let previousEnd =
    title !== "" && (supplied === "" || opening.trim() === title)
      ? opening.length
      : 0;
  for (const { start: offset, end, depth, label } of headingsOf(text)) {
    if (text.slice(previousEnd, offset).trim()) {
      sections.push({
        text: text.slice(start, offset),
        path: [...stack],
      });
      start = offset;
    }
    previousEnd = end;
    stack.length = depth;
    stack.push(label);
  }
  sections.push({ text: text.slice(start), path: stack });
  return sections;
};

/** Keep both labels even when a long title would crowd out the section. */
const breadcrumb = (labels: string[]): string => {
  if (labels.length === 0) {
    return "";
  }
  const room =
    labels.length === 1 ? contextMax - 3 : Math.floor((contextMax - 6) / 2);
  const parts = labels.map((label) => {
    const short = label.slice(
      0,
      atCharacter(label, Math.min(room, label.length))
    );
    return sizeOf(short) <= room ? short : short.slice(0, cutOf(short, room));
  });
  return `[${parts.join(" > ")}]\n`;
};

const sentences = lazy(
  () => new Intl.Segmenter("und", { granularity: "sentence" })
);
const overlapMax = 400;
const sentenceEnd = /\p{Sentence_Terminal}[\p{Pe}\p{Pf}"']*$/u;

/** Prefer a complete sentence near the cut. Only repeat one that leaves
 * room for new text, never an entire chunk or a fragment of a long word. */
const splitAt = (
  text: string,
  limit: number
): { end: number; next: number } => {
  const cut = cutOf(text, limit);
  const window = text.slice(0, cut);
  for (const { index, segment } of [
    ...sentences().segment(window),
  ].toReversed()) {
    const end = index + segment.trimEnd().length;
    if (end < limit / 2) {
      break;
    }
    if (sentenceEnd.test(segment.trimEnd())) {
      // Share a sentence only if the next word fits beside it. Otherwise
      // the next cut would emit just that sentence before a long token.
      const following = /^\s*\S+/u.exec(text.slice(end, end + limit + 1));
      const overlap =
        index > 0 &&
        sizeOf(segment) <= overlapMax &&
        following !== null &&
        sizeOf(segment.trimEnd() + following[0]) <= limit;
      return { end, next: overlap ? index : end };
    }
  }
  return { end: cut, next: cut };
};

const chunksIn = ({ text, path }: Section): Chunk[] => {
  const labels = [...new Set(path.filter(Boolean))].slice(-2);
  const context = breadcrumb(labels);
  const limit = chunkMax - sizeOf(context);
  const chunks: Chunk[] = [];
  const append = (body: string) => {
    const redundant = labels.every((label) => body.includes(label));
    chunks.push({ text: body, context: redundant ? "" : context });
  };
  let current = "";
  for (const paragraph of text.split(paragraphBreak)) {
    let rest = paragraph.trim();
    if (rest === "") {
      continue;
    }
    if (current !== "" && sizeOf(current) + 2 + sizeOf(rest) <= chunkTarget) {
      current += `\n\n${rest}`;
      continue;
    }
    if (current !== "") {
      append(current);
      // Overlap paragraphs only inside an explicit section. A title alone
      // can cover independent entries with conflicting answers.
      if (path.length > 1 && sentenceEnd.test(current)) {
        const last = [...sentences().segment(current)].at(-1)?.segment;
        if (
          last !== undefined &&
          last !== current &&
          sizeOf(last) <= overlapMax &&
          sizeOf(last) + 2 + sizeOf(rest) <= limit
        ) {
          rest = `${last}\n\n${rest}`;
        }
      }
    }
    while (rest.length > limit || sizeOf(rest) > limit) {
      const { end, next } = splitAt(rest, limit);
      append(rest.slice(0, end).trimEnd());
      rest = rest.slice(next).trimStart();
    }
    current = rest;
  }
  if (current !== "") {
    append(current);
  }
  return chunks;
};

/** A source's passages in citation order. */
export const chunksOf = (text: string, title?: string): Chunk[] =>
  sectionsOf(text, title).flatMap(chunksIn);

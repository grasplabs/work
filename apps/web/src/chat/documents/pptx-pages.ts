import { parseMarkdown } from "@grasp-os/ui/components/markdown";

import type { MarkdownNode } from "../markdown-words.ts";
import { plainWordsOf } from "../markdown-words.ts";
import { clean, definitionsOf, runsOf } from "./markdown-runs.ts";
import type { Definitions, Run } from "./markdown-runs.ts";

// What a slide of a PowerPoint file holds and where it stands. Its words are
// as large as fit it; where they would stand too small to read from a chair,
// they go on over more pages instead. All of it reckons a little wide, as
// every program draws the letters in its own way.

type Table = Extract<MarkdownNode, { type: "table" }>;

/** A 16:9 slide, in inches. */
export const slide = { width: 13.333, height: 7.5 } as const;
export const side = 0.8;
export const width = slide.width - 2 * side;
/** Where what a slide holds stands, under its title. */
export const top = 1.75;
const room = 6.8 - top;

const largest = 24;
/** What still reads from a chair, and what a slide that goes on over more pages stands at. */
const smallest = 14;
const goesOnAt = 16;
const smallestTable = 11;

/** A line's height, and the room a letter takes on average, in inches for each point of its size. */
const lineHeight = 1.2 / 72;
const letterWidth = 0.5 / 72;

/** One line of a text, and how it stands. */
export interface Line {
  runs: Run[];
  level: number;
  mark?: "bullet" | "number";
  /** Which of a numbered list's it is. */
  item?: { of: MarkdownNode; number: number };
  bold?: boolean;
}

/** What stands under one another on a slide: lines, or a table. */
export type Part =
  | { kind: "lines"; lines: Line[] }
  | {
      kind: "table";
      table: Table;
      definitions: Definitions;
      /** How wide each column stands: the same on every page the table goes on over. */
      columns: readonly number[];
    };
type TablePart = Extract<Part, { kind: "table" }>;

/** `runs` cut at their line breaks. */
export const cut = (runs: readonly Run[]): Run[][] => {
  const lines: Run[][] = [[]];
  for (const run of runs) {
    if (run.text === "\n") {
      lines.push([]);
    } else {
      lines.at(-1)?.push(run);
    }
  }
  return lines;
};

const linesOf = (
  node: MarkdownNode,
  definitions: Definitions,
  level = 0
): Line[] => {
  if (node.type === "list") {
    const from = node.start ?? 1;
    return node.children.flatMap(({ children, checked }, nth) => {
      const box =
        typeof checked === "boolean" ? [{ text: checked ? "☑ " : "☐ " }] : [];
      const [first, ...others] = children;
      return [
        {
          runs: [
            ...box,
            ...(first === undefined || first.type === "list"
              ? []
              : runsOf(first, definitions)
            ).map((run) => (run.text === "\n" ? { text: " " } : run)),
          ],
          level,
          // A task's box is its mark.
          ...(box.length > 0
            ? {}
            : {
                mark:
                  node.ordered === true
                    ? ("number" as const)
                    : ("bullet" as const),
              }),
          ...(node.ordered === true
            ? { item: { of: node, number: from + nth } }
            : {}),
        },
        ...(first?.type === "list" ? [first, ...others] : others).flatMap(
          (each) => linesOf(each, definitions, Math.min(level + 1, 6))
        ),
      ];
    });
  }
  if (node.type === "code" || node.type === "math") {
    return clean(node.value)
      .split("\n")
      .map((text) => ({ runs: [{ text, code: true }], level }));
  }
  if (node.type === "blockquote") {
    return node.children.flatMap((child) =>
      linesOf(child, definitions, level).map((each) => ({
        ...each,
        runs: each.runs.map((run) => ({ ...run, italic: true })),
      }))
    );
  }
  if (node.type === "definition" || node.type === "thematicBreak") {
    return [];
  }
  return cut(runsOf(node, definitions)).map((runs) => ({
    runs,
    level,
    ...(node.type === "heading" ? { bold: true } : {}),
  }));
};

/** How wide each column of a table stands: by what it holds, none so narrow that its words break. */
const columnsOf = ({ children: rows }: Table): number[] => {
  const lengths = Array.from(
    { length: Math.max(1, rows[0]?.children.length ?? 1) },
    (_, column) =>
      Math.min(
        50,
        Math.max(
          10,
          ...rows.map(({ children }) => {
            const cell = children[column];
            return cell === undefined ? 0 : plainWordsOf(cell).length;
          })
        )
      )
  );
  let all = 0;
  for (const length of lengths) {
    all += length;
  }
  return lengths.map((length) => (length / all) * width);
};

/** What a slide's `body` holds. */
export const partsOf = (body: string): Part[] => {
  const { children } = parseMarkdown(body);
  const definitions = definitionsOf(children);
  const parts: Part[] = [];
  for (const node of children) {
    if (node.type === "table") {
      parts.push({
        kind: "table",
        table: node,
        definitions,
        columns: columnsOf(node),
      });
    } else {
      const lines = linesOf(node, definitions);
      const last = parts.at(-1);
      if (last?.kind === "lines") {
        last.lines.push(...lines);
      } else if (lines.length > 0) {
        parts.push({ kind: "lines", lines });
      }
    }
  }
  return parts;
};

/** Letters about twice as wide as the others: those of Chinese, Japanese and Korean, and emoji. */
const wide =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\uFF01-\uFF60]/gu;
const capital = /\p{Lu}/gu;

/** The room `text` takes, in letters of a usual width. */
const roomOf = (text: string): number =>
  text.length +
  (text.match(wide)?.length ?? 0) * 1.2 +
  (text.match(capital)?.length ?? 0) * 0.3;

const lettersOf = (runs: readonly Run[]): number => {
  let letters = 0;
  for (const { text, code } of runs) {
    letters += roomOf(text) * (code === true ? 1.15 : 1);
  }
  return letters;
};

/** How many lines `letters` take at `size` across `across` inches. */
const wrapped = (letters: number, size: number, across: number): number =>
  Math.max(1, Math.ceil((letters * letterWidth * size) / across));

/** The space under a line, as a part of its height. */
export const gap = 0.35;
const cellPad = 0.16;

export const rowHeights = (
  { table, columns }: TablePart,
  size: number
): number[] =>
  table.children.map(
    ({ children }) =>
      Math.max(
        1,
        ...children.map((cell, column) =>
          wrapped(
            roomOf(plainWordsOf(cell)),
            size,
            (columns[column] ?? width) - 2 * cellPad
          )
        )
      ) *
        lineHeight *
        size +
      cellPad
  );

/** A table's words stand smaller than the lines round it. */
export const tableSize = (size: number): number =>
  Math.max(smallestTable, size - 6);

/** How wide a line stands, past its marks. */
const acrossOf = (level: number): number => width - 0.4 * (level + 1);

const lineHeightOf = ({ runs, level }: Line, size: number): number =>
  (wrapped(lettersOf(runs), size, acrossOf(level)) + gap) * lineHeight * size;

/** How high a part stands at `size`, with the space under it. */
export const heightOf = (part: Part, size: number): number => {
  let height = 0;
  if (part.kind === "table") {
    for (const row of rowHeights(part, tableSize(size))) {
      height += row;
    }
    return height + 0.2;
  }
  for (const each of part.lines) {
    height += lineHeightOf(each, size);
  }
  return height + 0.1;
};

const allOf = (parts: readonly Part[], size: number): number => {
  let height = 0;
  for (const part of parts) {
    height += heightOf(part, size);
  }
  return height;
};

/** `runs` as pieces of at most `most` letters, cut between two words where that can be. */
const pieces = (runs: readonly Run[], most: number): Run[][] => {
  const all: Run[][] = [[]];
  let left = most;
  for (const run of runs) {
    let { text } = run;
    while (text.length > left) {
      const space = text.lastIndexOf(" ", left);
      // A word goes to the next piece whole, but for one longer than a piece.
      let end = space > 0 ? space + 1 : 0;
      if (end === 0 && left === most) {
        // Never between the two halves of one sign.
        end = /[\uD800-\uDBFF]$/u.test(text.slice(0, left)) ? left - 1 : left;
      }
      if (end > 0) {
        all.at(-1)?.push({ ...run, text: text.slice(0, end) });
        text = text.slice(end);
      }
      all.push([]);
      left = most;
    }
    if (text !== "") {
      all.at(-1)?.push({ ...run, text });
      left -= text.length;
    }
  }
  return all.filter((piece) => piece.length > 0);
};

/** `line` as lines no higher than a page: one, but for a very long text. */
const withinPage = (line: Line): Line[] => {
  if (lineHeightOf(line, goesOnAt) <= room - 0.1) {
    return [line];
  }
  let length = 0;
  for (const { text } of line.runs) {
    length += text.length;
  }
  const fits =
    Math.floor(room / (lineHeight * goesOnAt) - 2) *
    (acrossOf(line.level) / (letterWidth * goesOnAt));
  const most = Math.floor((fits * length) / lettersOf(line.runs) / 1.1);
  const { level, bold } = line;
  return pieces(line.runs, most).map((runs, nth) =>
    nth === 0
      ? { ...line, runs }
      : { runs, level, ...(bold === true ? { bold } : {}) }
  );
};

/** A table too high to stand as one, a row higher than a page, as lines: each cell under its column's name. */
const asLines = ({ table, definitions }: TablePart): Line[] => {
  const [names, ...rows] = table.children;
  return rows.flatMap(({ children }) =>
    children.flatMap((cell, column) => {
      const name = names?.children[column];
      const called = name === undefined ? "" : plainWordsOf(name);
      return cut(runsOf(cell, definitions)).map((runs, nth): Line => ({
        runs: [
          ...(nth === 0 && called !== ""
            ? [{ text: `${clean(called)}: `, bold: true }]
            : []),
          ...runs,
        ],
        level: column === 0 ? 0 : 1,
      }));
    })
  );
};

/** A table as one for each of its rows, its columns' names over each. */
const byRow = (part: TablePart): TablePart[] => {
  const [names, ...rows] = part.table.children;
  return names === undefined || rows.length === 0
    ? [part]
    : rows.map((row) => ({
        ...part,
        table: { ...part.table, children: [names, row] },
      }));
};

/** What a part is cut into where it goes on over pages: each no higher than one. */
const stepsOf = (part: Part): Part[] => {
  const lines =
    part.kind === "lines"
      ? part.lines
      : byRow(part).some((row) => heightOf(row, goesOnAt) > room) &&
        asLines(part);
  if (lines === false) {
    return part.kind === "table" ? byRow(part) : [];
  }
  return lines
    .flatMap(withinPage)
    .map((line) => ({ kind: "lines", lines: [line] }));
};

/** `part` with `step` after it, where the two are one. */
const joined = (part: Part | undefined, step: Part): Part | undefined => {
  if (part?.kind === "lines" && step.kind === "lines") {
    return { kind: "lines", lines: [...part.lines, ...step.lines] };
  }
  if (
    part?.kind === "table" &&
    step.kind === "table" &&
    part.columns === step.columns
  ) {
    const { children } = part.table;
    return {
      ...part,
      table: {
        ...part.table,
        children: [...children, ...step.table.children.slice(1)],
      },
    };
  }
  return undefined;
};

const withStep = (page: readonly Part[], step: Part): Part[] => {
  const one = joined(page.at(-1), step);
  return one === undefined ? [...page, step] : [...page.slice(0, -1), one];
};

/** `page` without a heading at its end, which goes to the next, over what it is of. */
const headingOff = (page: Part[]): { stays: Part[]; goes: Part[] } => {
  const last = page.at(-1);
  const line = last?.kind === "lines" ? last.lines.at(-1) : undefined;
  if (last?.kind !== "lines" || line?.bold !== true) {
    return { stays: page, goes: [] };
  }
  const before = last.lines.slice(0, -1);
  const stays: Part[] = [
    ...page.slice(0, -1),
    ...(before.length === 0 ? [] : [{ ...last, lines: before }]),
  ];
  return stays.length === 0
    ? { stays: page, goes: [] }
    : { stays, goes: [{ ...last, lines: [line] }] };
};

/** What a slide holds, as the pages it stands on, and the size of its words. */
export const pagesOf = (
  parts: readonly Part[]
): { pages: Part[][]; size: number } => {
  for (let size = largest; size >= smallest; size -= 1) {
    if (allOf(parts, size) <= room) {
      return { pages: [[...parts]], size };
    }
  }
  const pages: Part[][] = [[]];
  for (const step of parts.flatMap(stepsOf)) {
    const page = pages.at(-1) ?? [];
    const next = withStep(page, step);
    if (page.length > 0 && allOf(next, goesOnAt) > room) {
      const { stays, goes } = headingOff(page);
      pages.splice(-1, 1, stays, withStep(goes, step));
    } else {
      pages.splice(-1, 1, next);
    }
  }
  return { pages, size: goesOnAt };
};

/** The largest of `sizes` at which `text`, in bold, stands within `height`; none where it doesn't. */
export const sizeWithin = (
  text: string,
  sizes: readonly number[],
  height: number
): number | undefined =>
  sizes.find(
    (size) =>
      wrapped(roomOf(text) * 1.1, size, width) * lineHeight * size <= height
  );

import { slidesOf } from "@grasp-os/shared/slides";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import Presentation from "pptxgenjs";

import type { MarkdownNode } from "../markdown-words.ts";
import { plainWordsOf } from "../markdown-words.ts";
import { clean, definitionsOf, runsOf } from "./markdown-runs.ts";
import type { Definitions, Run } from "./markdown-runs.ts";
import { isTitleSlide } from "./title-slide.ts";

// A PowerPoint file of the slides an agent wrote: text, lists and tables as
// PowerPoint's own, to be changed there, and what the speaker says as the
// slide's notes. Set so that a slide's words fit it: the more it holds the
// smaller they stand, down to what still reads from a chair. Nothing in it
// loads or runs.

type Text = Presentation.TextProps;
type Table = Extract<MarkdownNode, { type: "table" }>;

const ink = "1A1A1A";
const muted = "767672";
const line = "C9C9C5";
const ground = "F4F4F2";
/** The ground of a title slide, as the page draws it (work-view.tsx), and the inks on it. */
const pine = "0B5E4E";
const white = "FFFFFF";
const pale = "CFE3DD";
const font = "Calibri";
const mono = "Consolas";

/** A 16:9 slide, in inches. */
const slide = { width: 13.333, height: 7.5 } as const;
const side = 0.8;
const width = slide.width - 2 * side;
/** Where what a slide holds stands, under its title. */
const top = 1.75;
const bottom = 6.8;

const largest = 24;
const smallest = 11;

/** A line's height, and the room a letter takes on average, in inches for each point of its size. */
const lineHeight = 1.2 / 72;
const letterWidth = 0.47 / 72;

/** One line of a text, and how it stands. */
interface Line {
  runs: Run[];
  level: number;
  mark?: "bullet" | "number";
  start?: number;
  bold?: boolean;
}

/** What stands under one another on a slide: lines, or a table. */
type Part =
  | { kind: "lines"; lines: Line[] }
  | { kind: "table"; table: Table; definitions: Definitions };

/** `runs` cut at their line breaks. */
const cut = (runs: readonly Run[]): Run[][] => {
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
    return node.children.flatMap(({ children, checked }) => {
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
          // Said for each: PowerPoint counts on only among the same.
          ...(node.ordered === true ? { start: from } : {}),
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

const partsOf = (body: string): Part[] => {
  const { children } = parseMarkdown(body);
  const definitions = definitionsOf(children);
  const parts: Part[] = [];
  for (const node of children) {
    if (node.type === "table") {
      parts.push({ kind: "table", table: node, definitions });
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

const lettersOf = (runs: readonly Run[]): number => {
  let letters = 0;
  for (const { text } of runs) {
    letters += text.length;
  }
  return letters;
};

/** How many lines `letters` take at `size` across `across` inches. */
const wrapped = (letters: number, size: number, across: number): number =>
  Math.max(1, Math.ceil((letters * letterWidth * size) / across));

/** The space under a line, as a part of its height. */
const gap = 0.35;
const cellPad = 0.16;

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

const rowHeights = (table: Table, size: number): number[] => {
  const columns = columnsOf(table);
  return table.children.map(
    ({ children }) =>
      Math.max(
        1,
        ...children.map((cell, column) =>
          wrapped(
            plainWordsOf(cell).length,
            size,
            (columns[column] ?? width) - 2 * cellPad
          )
        )
      ) *
        lineHeight *
        size +
      cellPad
  );
};

/** A table's words stand smaller than the lines round it. */
const tableSize = (size: number): number => Math.max(smallest, size - 6);

const heightOf = (part: Part, size: number): number => {
  let height = 0;
  if (part.kind === "table") {
    for (const row of rowHeights(part.table, tableSize(size))) {
      height += row;
    }
    return height + 0.2;
  }
  for (const { runs, level } of part.lines) {
    height +=
      (wrapped(lettersOf(runs), size, width - 0.4 * (level + 1)) + gap) *
      lineHeight *
      size;
  }
  return height + 0.1;
};

/** The largest size at which `parts` fit under a title. */
const sizeFor = (parts: readonly Part[]): number => {
  for (let size = largest; size > smallest; size -= 1) {
    let height = 0;
    for (const part of parts) {
      height += heightOf(part, size);
    }
    if (height <= bottom - top) {
      return size;
    }
  }
  return smallest;
};

const textOf = (
  { text, bold, italic, strike, code, link }: Run,
  more: Presentation.TextPropsOptions
): Text => ({
  text,
  options: {
    ...more,
    ...(bold === true ? { bold } : {}),
    ...(italic === true ? { italic } : {}),
    ...(strike === true ? { strike: "sngStrike" as const } : {}),
    ...(code === true ? { fontFace: mono } : {}),
    ...(link === undefined ? {} : { hyperlink: { url: link } }),
  },
});

const markOf = ({
  mark,
  start,
}: Line): Pick<Presentation.TextPropsOptions, "bullet"> => {
  if (mark === undefined) {
    return {};
  }
  return {
    bullet:
      mark === "bullet"
        ? { indent: 18 }
        : {
            type: "number",
            indent: 22,
            ...(start === undefined ? {} : { numberStartAt: start }),
          },
  };
};

const paragraphsOf = (lines: readonly Line[], size: number): Text[] =>
  lines.flatMap((each) => {
    const { runs, level, bold } = each;
    const standing: Presentation.TextPropsOptions = {
      indentLevel: level,
      paraSpaceAfter: size * gap,
      ...(bold === true ? { bold } : {}),
    };
    // An empty line is a line too.
    const words = runs.length === 0 ? [{ text: " " }] : runs;
    return words.map((run, at) =>
      textOf(run, {
        ...standing,
        // Each run with a mark would start a line of its own.
        ...(at === 0 ? markOf(each) : {}),
        ...(at === words.length - 1 ? { breakLine: true } : {}),
      })
    );
  });

const tableOf = (
  { children: rows, align }: Table,
  definitions: Definitions
): Presentation.TableRow[] => {
  const columns = Math.max(1, rows[0]?.children.length ?? 1);
  return rows.map(({ children }, row) =>
    Array.from({ length: columns }, (_, column): Presentation.TableCell => {
      const cell = children[column];
      const runs = cell === undefined ? [] : runsOf(cell, definitions);
      const place = align?.[column];
      return {
        text: cut(runs).flatMap((words, nth, lines) =>
          (words.length === 0 ? [{ text: " " }] : words).map((run, at, all) =>
            textOf(run, {
              ...(row === 0 ? { bold: true } : {}),
              ...(at === all.length - 1 && nth < lines.length - 1
                ? { breakLine: true }
                : {}),
            })
          )
        ),
        options: {
          ...(place === "right" || place === "center" ? { align: place } : {}),
          ...(row === 0 ? { fill: { color: ground } } : {}),
        },
      };
    })
  );
};

const addParts = (
  page: Presentation.Slide,
  parts: readonly Part[],
  size: number
) => {
  let y = top;
  for (const part of parts) {
    const height = heightOf(part, size);
    if (part.kind === "table") {
      page.addTable(tableOf(part.table, part.definitions), {
        x: side,
        y,
        w: width,
        colW: columnsOf(part.table),
        rowH: rowHeights(part.table, tableSize(size)),
        fontSize: tableSize(size),
        fontFace: font,
        color: ink,
        valign: "middle",
        margin: [0.04, 0.1, 0.04, 0.1],
        border: { type: "solid", pt: 0.5, color: line },
      });
    } else {
      page.addText(paragraphsOf(part.lines, size), {
        x: side,
        y,
        w: width,
        h: height,
        fontSize: size,
        fontFace: font,
        color: ink,
        valign: "top",
        margin: 0,
      });
    }
    y += height;
  }
};

/** A paragraph's own settings, where they stand after its first words. */
const settingsLater = /(?<=<\/a:r>)<a:pPr[^>]*(?:\/>|>.*?<\/a:pPr>)/gsu;

/**
 * The file as PowerPoint takes it: PptxGenJS says a paragraph's settings
 * again before each of its words in another look, where the format has them
 * once, at its start. A `<` in a slide's own words is `&lt;` there, so none
 * of them is taken for one.
 */
const mended = (file: Uint8Array): Blob => {
  const files = unzipSync(file);
  for (const [name, bytes] of Object.entries(files)) {
    if (/^ppt\/slides\/slide\d+\.xml$/u.test(name)) {
      files[name] = strToU8(strFromU8(bytes).replaceAll(settingsLater, ""));
    }
  }
  // It lists a master for each slide, of which the file has one: a program
  // that looks for the others shows nothing at all.
  const parts = files["[Content_Types].xml"];
  if (parts !== undefined) {
    files["[Content_Types].xml"] = strToU8(
      strFromU8(parts).replaceAll(
        /<Override PartName="\/(?<part>[^"]+)"[^>]*\/>/gu,
        (listed, part: string) => (Object.hasOwn(files, part) ? listed : "")
      )
    );
  }
  return new Blob([zipSync(files)], {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
};

/** The PowerPoint file of the slides `markdown` holds. */
export const pptxOf = async ({
  title,
  markdown,
  language,
}: {
  title: string;
  markdown: string;
  language: string;
}): Promise<Blob> => {
  const file = new Presentation();
  file.layout = "LAYOUT_WIDE";
  file.title = clean(title);
  file.subject = "";
  // Whose it is, is for the person to say.
  file.author = "";
  file.company = "";
  file.theme = { headFontFace: font, bodyFontFace: font };
  for (const [at, each] of slidesOf(markdown).entries()) {
    const page = file.addSlide();
    const parts = partsOf(each.body);
    const words = {
      x: side,
      w: width,
      margin: 0,
      fontFace: font,
      color: ink,
      lang: language,
    };
    // A title may hold emphasis, which PowerPoint gives no mark.
    const said = plainWordsOf(parseMarkdown(clean(each.title)));
    if (isTitleSlide(each, at)) {
      page.background = { color: pine };
      page.addText(said, {
        ...words,
        color: white,
        y: 2.1,
        h: 1.9,
        fontSize: said.length > 60 ? 36 : 44,
        bold: true,
        valign: "bottom",
      });
      page.addText(
        parts.flatMap((part) =>
          part.kind === "lines" ? paragraphsOf(part.lines, 20) : []
        ),
        { ...words, y: 4.2, h: 1.6, fontSize: 20, color: pale, valign: "top" }
      );
    } else {
      if (said !== "") {
        page.addText(said, {
          ...words,
          y: 0.55,
          h: 1,
          fontSize: said.length > 60 ? 26 : 32,
          bold: true,
          valign: "middle",
        });
      }
      addParts(page, parts, sizeFor(parts));
      page.slideNumber = {
        x: slide.width - side - 0.6,
        y: 6.95,
        w: 0.6,
        h: 0.3,
        fontFace: font,
        fontSize: 11,
        color: muted,
        align: "right",
      };
    }
    if (each.notes !== "") {
      page.addNotes(clean(each.notes));
    }
  }
  const written = await file.write({ outputType: "uint8array" });
  if (!(written instanceof Uint8Array)) {
    throw new TypeError("No file came of the slides");
  }
  return mended(written);
};

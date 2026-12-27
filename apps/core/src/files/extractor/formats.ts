import { readXml } from "@grasp-os/runtime/connector/formats";
import type { XmlElement } from "@grasp-os/runtime/connector/formats";
import { parse as parseCsv } from "csv-parse/browser/esm/sync";
import { unzipSync } from "fflate";

import { Markdown } from "./markdown.ts";
import { markdownMaxBytes } from "./plain-text.ts";
import { dataMarkdown, decoded, fencedData, textMarkdown } from "./text.ts";
import { TooLargeError } from "./too-large.ts";
import { vttExtraction } from "./vtt.ts";
import type { VttExtraction } from "./vtt.ts";

// The sandbox's readers for Office files, tables, transcripts and text.
// Office files are ZIP archives of XML, unzipped with fflate's synchronous
// unzipSync (its asynchronous unzip starts Web Workers, which a Worker
// doesn't have). Excel's parts may prefix their namespace (`<x:worksheet>`):
// each part is read with its root element's prefix.

/**
 * The most an Office file may unzip to, by the sizes it declares: far past
 * the text one document holds. `unzipSync` inflates each part into the
 * size it declares, so one that understates its size is cut short, never
 * inflated past it.
 */
const unzippedMaxBytes = 16 * 1024 * 1024;

/** The parts of an Office file that `wanted` names, by name, as text. */
const unzipParts = (
  bytes: Uint8Array,
  wanted: (name: string) => boolean
): Map<string, string> => {
  let total = 0;
  // Lists the parts without unzipping any.
  unzipSync(bytes, {
    filter: ({ originalSize, compression, size }) => {
      // Stored entries are copied at their stored size without inflation.
      total += compression === 0 ? Math.max(size, originalSize) : originalSize;
      return false;
    },
  });
  if (total > unzippedMaxBytes) {
    throw new TooLargeError();
  }
  const decoder = new TextDecoder();
  const parts = unzipSync(bytes, { filter: ({ name }) => wanted(name) });
  return new Map(
    Object.entries(parts).map(([name, data]) => [name, decoder.decode(data)])
  );
};

const xmlEntity =
  /&(?:#x(?<hex>[\da-f]{1,6})|#(?<decimal>\d{1,7})|(?<name>[a-z]{2,4}));/giu;
const hexRadix = 16;
const decimalRadix = 10;
const namedEntities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** A character by its code point; the reference as it is past Unicode. */
const fromReference = (code: number, reference: string): string =>
  code <= 0x10_ff_ff ? String.fromCodePoint(code) : reference;

/** XML text with its entities decoded. */
const xmlText = (text: string): string =>
  text.replaceAll(
    xmlEntity,
    (entity, hex?: string, decimal?: string, name?: string) => {
      if (hex !== undefined) {
        return fromReference(Number.parseInt(hex, hexRadix), entity);
      }
      if (decimal !== undefined) {
        return fromReference(Number.parseInt(decimal, decimalRadix), entity);
      }
      return namedEntities[name ?? ""] ?? entity;
    }
  );

/**
 * The elements `closing` ends, each from its last opening tag (`opening`,
 * followed by a space, `>` or `/`) up to its closing tag: one pass over
 * the text, whatever it holds. An opening tag never closed is dropped.
 *
 * @yields {string} One element at a time, without its closing tag.
 */
const elements = function* elements(
  text: string,
  opening: string,
  closing: string
): Generator<string> {
  let start = 0;
  for (
    let end = text.indexOf(closing);
    end !== -1;
    end = text.indexOf(closing, start)
  ) {
    const piece = text.slice(start, end);
    start = end + closing.length;
    for (let at = piece.lastIndexOf(opening); at !== -1;) {
      const next = piece[at + opening.length];
      if (next === " " || next === ">" || next === "/") {
        yield piece.slice(at);
        break;
      }
      at = at === 0 ? -1 : piece.lastIndexOf(opening, at - 1);
    }
  }
};

/**
 * Each tag named `name` in `text`, from just after its name: one pass. A
 * longer name that starts the same (`<sheets>` for `sheet`) isn't one.
 */
const tags = (text: string, name: string): string[] =>
  text
    .split(`<${name}`)
    .slice(1)
    .filter((tag) => /^[\s/>]/u.test(tag))
    .map((tag) => ` ${tag}`);

/** The value of `name` in the first tag of `element`, if it has one. */
const attribute = (element: string, name: string): string | undefined => {
  const end = element.indexOf(">");
  const tag = end === -1 ? element : element.slice(0, end);
  const at = tag.indexOf(` ${name}="`);
  if (at === -1) {
    return undefined;
  }
  const start = at + name.length + 3;
  const close = tag.indexOf('"', start);
  return close === -1 ? undefined : xmlText(tag.slice(start, close));
};

const headingName = /^heading (?<level>[1-6])$/iu;
const outlineValue = /^[0-5]$/u;

/** WordprocessingML's namespace: as Word saves it, and as Strict Open XML. */
const wordNamespaces: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);

/** A WordprocessingML element's local name; `""` for any other element. */
const wordName = ({ uri, local }: XmlElement): string =>
  wordNamespaces.has(uri) ? local : "";

const compatibilityNamespace =
  "http://schemas.openxmlformats.org/markup-compatibility/2006";

/** WordprocessingML Drawing's namespace: as Word saves it, and as Strict. */
const drawingNamespaces: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
  "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing",
]);

/** A WordprocessingML Drawing element's local name; `""` for any other. */
const drawingName = ({ uri, local }: XmlElement): string =>
  drawingNamespaces.has(uri) ? local : "";

/** The value of `tag`'s WordprocessingML attribute `local`, if it has one. */
const wordAttribute = (tag: XmlElement, local: string): string | undefined =>
  Object.values(tag.attributes).find(
    (attr) => wordNamespaces.has(attr.uri) && attr.local === local
  )?.value;

/** A toggle property's values that turn it off (ECMA-376 Part 1, 17.17.4). */
const offValues: ReadonlySet<string> = new Set(["false", "0", "off"]);

/** A heading's level from an outline-level element, 0 for the top. */
const outlineLevelOf = (tag: XmlElement): number | undefined => {
  const value = wordAttribute(tag, "val");
  return value !== undefined && outlineValue.test(value)
    ? Number(value) + 1
    : undefined;
};

/**
 * The heading level of each paragraph style that is a heading: a built-in
 * one by its name (`heading 1`, whatever the styles are called in the
 * document's language), or one with an outline level.
 */
const headingStyles = (styles: string): Map<string, number> => {
  const levels = new Map<string, number>();
  if (styles === "") {
    return levels;
  }
  const open: string[] = [];
  let current: { id: string; named?: number; outline?: number } | undefined;
  readXml(styles, {
    open: (tag) => {
      const name = wordName(tag);
      const parent = open.at(-1);
      if (name === "style") {
        const id = wordAttribute(tag, "styleId");
        current = id === undefined ? undefined : { id };
      } else if (current !== undefined) {
        if (parent === "style" && name === "name") {
          const named = headingName.exec(wordAttribute(tag, "val") ?? "")
            ?.groups?.level;
          if (named !== undefined) {
            current.named = Number(named);
          }
        } else if (
          parent === "pPr" &&
          open.at(-2) === "style" &&
          name === "outlineLvl"
        ) {
          current.outline = outlineLevelOf(tag);
        }
      }
      open.push(name);
    },
    close: () => {
      const name = open.pop();
      if (name === "style" && current !== undefined) {
        const level = current.named ?? current.outline;
        if (level !== undefined) {
          levels.set(current.id, level);
        }
        current = undefined;
      }
    },
    text: () => {
      // Styles carry no text.
    },
  });
  return levels;
};

/**
 * Elements whose text Word doesn't show: markup-compatibility fallbacks,
 * tracked deletions and tracked moves' old places.
 */
const isUnshown = ({ uri, local }: XmlElement, name: string): boolean =>
  (uri === compatibilityNamespace && local === "Fallback") ||
  name === "del" ||
  name === "moveFrom";

/** Whether a drawing's properties (`wp:docPr`) hide it from view. */
const isHiddenDrawing = ({ attributes }: XmlElement): boolean => {
  const hidden = Object.values(attributes).find(
    ({ uri, local }) => uri === "" && local === "hidden"
  )?.value;
  return hidden !== undefined && !offValues.has(hidden);
};

/**
 * Whether `tag` is a run property that hides the run's text (`vanish`).
 * Not `specVanish`, which Word ignores where `vanish` doesn't stand beside it.
 */
const hidesRun = (tag: XmlElement, name: string): boolean => {
  if (name !== "vanish") {
    return false;
  }
  const value = wordAttribute(tag, "val");
  return value === undefined || !offValues.has(value);
};

const docxParts = new Set(["word/document.xml", "word/styles.xml"]);

interface WordParagraph {
  text: string;
  style?: string;
  outline?: number;
}

/**
 * A Word document, a section per heading: each paragraph on its own, a
 * heading's by its style or outline level, a table's cells each as one.
 * Parsed strictly as XML 1.0 with namespaces (`readXml`) so comments,
 * fallbacks, tracked deletions, hidden drawings, field codes and vanished
 * runs can't leak hidden text into the Markdown.
 */
const docxMarkdown = (bytes: Uint8Array): string => {
  const parts = unzipParts(bytes, (name) => docxParts.has(name));
  const document = parts.get("word/document.xml");
  if (document === undefined) {
    throw new Error("The file has no Word document in it");
  }
  const headings = headingStyles(parts.get("word/styles.xml") ?? "");
  const markdown = new Markdown();
  const open: string[] = [];
  const paragraphs: WordParagraph[] = [];
  const runs: boolean[] = [];
  const fields: boolean[] = [];
  const drawings: boolean[] = [];
  let inBody = 0;
  let inUnshown = 0;
  let inCode = 0;

  const reading = (): boolean =>
    inBody > 0 &&
    inUnshown === 0 &&
    inCode === 0 &&
    !runs.includes(true) &&
    !drawings.includes(true);

  const flush = (frame: WordParagraph): void => {
    const text = frame.text.trim();
    const { style, outline } = frame;
    frame.text = "";
    frame.style = undefined;
    frame.outline = undefined;
    if (text === "") {
      return;
    }
    const level =
      outline ?? (style === undefined ? undefined : headings.get(style));
    if (markdown.toString() !== "") {
      markdown.append("\n\n");
    }
    markdown.append(
      level === undefined ? text : `${"#".repeat(level)} ${text}`
    );
  };

  const addText = (piece: string): void => {
    const current = paragraphs.at(-1);
    if (current === undefined) {
      return;
    }
    const added = current.text === "" ? piece.trimStart() : piece;
    if (added === "") {
      return;
    }
    current.text += added;
    if (current.text.length > markdown.remaining) {
      throw new TooLargeError();
    }
  };

  const fieldChar = (tag: XmlElement): void => {
    if (inUnshown > 0) {
      return;
    }
    const type = wordAttribute(tag, "fldCharType");
    if (type === "begin") {
      fields.push(true);
      inCode += 1;
    } else if (type === "separate" && fields.at(-1) === true) {
      fields[fields.length - 1] = false;
      inCode -= 1;
    } else if (type === "end" && fields.pop() === true) {
      inCode -= 1;
    }
  };

  const trackOpened = (
    tag: XmlElement,
    name: string,
    parent: string | undefined
  ): void => {
    const drawing = drawingName(tag);
    if (drawing === "inline" || drawing === "anchor") {
      drawings.push(false);
    } else if (
      drawing === "docPr" &&
      drawings.length > 0 &&
      isHiddenDrawing(tag)
    ) {
      drawings[drawings.length - 1] = true;
    }
    if (name === "r") {
      runs.push(false);
    } else if (parent === "r" && name === "fldChar") {
      fieldChar(tag);
    } else if (parent === "rPr" && open.at(-2) === "r" && hidesRun(tag, name)) {
      runs[runs.length - 1] = true;
    }
    const current = paragraphs.at(-1);
    if (current !== undefined && parent === "pPr" && open.at(-2) === "p") {
      if (name === "pStyle") {
        current.style = wordAttribute(tag, "val");
      } else if (name === "outlineLvl") {
        current.outline = outlineLevelOf(tag);
      }
    }
  };

  readXml(document, {
    open: (tag) => {
      const name = wordName(tag);
      const parent = open.at(-1);
      trackOpened(tag, name, parent);
      open.push(name);
      inBody += name === "body" ? 1 : 0;
      inUnshown += isUnshown(tag, name) ? 1 : 0;
      if (name === "p" && inBody > 0) {
        // A paragraph nested inside another (a text box) starts a block of its own.
        const current = paragraphs.at(-1);
        if (reading() && current !== undefined && current.text !== "") {
          flush(current);
        }
        paragraphs.push({ text: "" });
      } else if (reading() && parent === "r") {
        if (name === "tab") {
          addText("\t");
        } else if (name === "br" || name === "cr") {
          addText("\n");
        }
      }
    },
    close: (tag) => {
      const name = open.pop();
      if (name === "r") {
        runs.pop();
      }
      const drawing = drawingName(tag);
      if (drawing === "inline" || drawing === "anchor") {
        drawings.pop();
      }
      if (name === "p" && inBody > 0) {
        const frame = paragraphs.pop();
        if (frame !== undefined) {
          flush(frame);
        }
      }
      inBody -= name === "body" ? 1 : 0;
      inUnshown -= isUnshown(tag, name ?? "") ? 1 : 0;
    },
    text: (chunk) => {
      if (reading() && open.at(-1) === "t") {
        addText(chunk);
      }
    },
  });
  return markdown.toString();
};

const columnLetters = /^[A-Z]{1,3}/u;
const lettersInAlphabet = 26;

/** How far into a part its root element is looked for. */
const rootWithin = 4096;

/**
 * The namespace prefix a part's root element `root` has, with its colon
 * (`x:` for `<x:worksheet>`), or none: the prefix every element of the
 * spreadsheet namespace then has in that part.
 */
const prefixOf = (part: string, root: string): string => {
  const found = new RegExp(
    `<(?:(?<prefix>[A-Za-z_][\\w.-]{0,31}):)?${root}[\\s/>]`,
    "u"
  ).exec(part.slice(0, rootWithin))?.groups?.prefix;
  return found === undefined ? "" : `${found}:`;
};

/** The patterns for a string's runs and a cell's value, by prefix. */
interface CellPatterns {
  text: RegExp;
  value: RegExp;
}

const patternsFor = (prefix: string): CellPatterns => {
  const escaped = prefix.replaceAll(/[.-]/gu, (character) => `\\${character}`);
  return {
    text: new RegExp(
      `<${escaped}t(?:\\s[^<>]*)?>(?<text>[^<]*)</${escaped}t>`,
      "gu"
    ),
    value: new RegExp(
      `<${escaped}v(?:\\s[^<>]*)?>(?<value>[^<]*)</${escaped}v>`,
      "u"
    ),
  };
};

/** The text of every `<t>` in `element`, joined: a string's runs. */
const texts = (element: string, patterns: CellPatterns): string =>
  Array.from(element.matchAll(patterns.text), ({ groups }) =>
    xmlText(groups?.text ?? "")
  ).join("");

/** A cell's column, from 0, by its reference (`C7` is 2). */
const columnOf = (reference: string | undefined): number | undefined => {
  const letters = columnLetters.exec(reference ?? "")?.[0];
  if (letters === undefined) {
    return undefined;
  }
  let column = 0;
  for (const letter of letters) {
    column = column * lettersInAlphabet + ((letter.codePointAt(0) ?? 64) - 64);
  }
  return column - 1;
};

/** What a number format shows a number as, where not as its digits. */
type NumberKind = "date" | "moment" | "time" | "hours" | "percent";

/** The number formats a workbook names without writing them out. */
const builtInFormats: readonly (readonly [string, NumberKind])[] = [
  ["9", "percent"],
  ["10", "percent"],
  ["14", "date"],
  ["15", "date"],
  ["16", "date"],
  ["17", "date"],
  ["18", "time"],
  ["19", "time"],
  ["20", "time"],
  ["21", "time"],
  ["22", "moment"],
  ["45", "time"],
  ["46", "hours"],
  ["47", "time"],
];

/** Text in a format: quoted, or one character after `\\`, `_` or `*`. */
const formatText = /"[^"]*"|[\\_*]./gu;
/** `[h]`, `[m]` or `[s]`: time counted on past a day. */
const elapsedCode = /\[(?<code>h+|m+|s+)\]/giu;
/** A colour or language (`[$-413]`), `AM/PM`, or parts of a second. */
const formatAside = /\[[^[\]<=>]*\]|am\/pm|a\/p|(?<=s)[,.]0+/giu;
/** Only codes of a date or a time, and what stands between them. */
const dateCodes = /^[\s,:/.-]*[dmyhs][dmyhs\s,:/.-]*$/iu;

/** What a number format shows a positive number as, by its first section. */
const kindOf = (format: string): NumberKind | undefined => {
  const [section = ""] = format.replaceAll(formatText, "").split(";");
  const counted = section.replaceAll(elapsedCode, "$<code>");
  const codes = counted.replaceAll(formatAside, "");
  // A condition (`[<1]0%`): not every number shows by this section.
  if (codes.includes("[")) {
    return undefined;
  }
  if (codes.includes("%")) {
    return "percent";
  }
  if (!dateCodes.test(codes)) {
    return undefined;
  }
  if (counted !== section) {
    return "hours";
  }
  // Without hours or seconds, `m` is a month.
  if (!/[hs]/iu.test(codes)) {
    return "date";
  }
  return /[dy]/iu.test(codes) ? "moment" : "time";
};

/** What each of a workbook's cell styles shows a number as, by its index. */
const styleKinds = (styles: string): (NumberKind | undefined)[] => {
  const prefix = prefixOf(styles, "styleSheet");
  const [own = ""] = elements(
    styles,
    `<${prefix}numFmts`,
    `</${prefix}numFmts>`
  );
  const [cells = ""] = elements(
    styles,
    `<${prefix}cellXfs`,
    `</${prefix}cellXfs>`
  );
  const kinds = new Map<string | undefined, NumberKind | undefined>([
    ...builtInFormats,
    ...tags(own, `${prefix}numFmt`).map(
      (tag) =>
        [
          attribute(tag, "numFmtId"),
          kindOf(attribute(tag, "formatCode") ?? ""),
        ] as const
    ),
  ]);
  return tags(cells, `${prefix}xf`).map((tag) =>
    kinds.get(attribute(tag, "numFmtId"))
  );
};

const daySeconds = 86_400;

/** Excel's day 0, as its serial numbers count from 1 March 1900 on. */
const excelEpoch = Date.UTC(1899, 11, 30);

/**
 * The first day that counts right: Excel takes 1900 for a leap year, so
 * the days before 1 March 1900 are off by one.
 */
const firstDay = 61;

/** The day after the last, 31 December 9999. */
const pastDays = 2_958_466;

/** How many days later a workbook that counts from 1904 has its day 0. */
const days1904 = 1462;

const wholeMinute = /:00$/u;

/**
 * A number as `kind`, in one notation whatever the format's: `2027-01-14`,
 * `2027-01-14 09:30`, `09:30:00`, `36:00:00`, `21%`. As written without a kind,
 * and where Excel has no such day.
 */
const numberText = (
  written: string,
  kind: NumberKind | undefined,
  dayZero: number
): string => {
  const value = Number(written);
  if (kind === undefined || written === "" || !Number.isFinite(value)) {
    return written;
  }
  if (kind === "percent") {
    // Twelve digits, as 0.07 * 100 is 7.000000000000001.
    return Number.isFinite(value * 100)
      ? `${Number((value * 100).toPrecision(12))}%`
      : written;
  }
  const seconds = Math.round(value * daySeconds);
  const day = Math.floor(seconds / daySeconds) + dayZero;
  const dated = kind === "date" || kind === "moment";
  if (value < 0 || day >= pastDays || (dated && day < firstDay)) {
    return written;
  }
  const at = new Date(
    excelEpoch + (dayZero * daySeconds + seconds) * 1000
  ).toISOString();
  const date = at.slice(0, 10);
  // With its seconds, as `mm:ss` shows five minutes as 05:00.
  const time = at.slice(11, 19);
  return {
    date,
    moment: `${date} ${time.replace(wholeMinute, "")}`,
    time,
    hours: `${Math.floor(seconds / 3600)}${time.slice(2)}`,
  }[kind];
};

/** The strings a workbook's cells share, and how their numbers show. */
interface CellContext {
  shared: string[];
  styles: (NumberKind | undefined)[];
  /** How many days after Excel's own day 0 the workbook's is. */
  dayZero: number;
}

/** A cell as its text: a shared or inline string, a boolean, a number as it shows. */
const cellText = (
  cell: string,
  { shared, styles, dayZero }: CellContext,
  patterns: CellPatterns
): string => {
  const type = attribute(cell, "t");
  if (type === "inlineStr") {
    return texts(cell, patterns);
  }
  const value = xmlText(patterns.value.exec(cell)?.groups?.value ?? "");
  if (type === "s") {
    return shared[Number(value)] ?? "";
  }
  if (type === "b") {
    return value === "1" ? "TRUE" : "FALSE";
  }
  if (type === undefined || type === "n") {
    const kind = styles[Number(attribute(cell, "s") ?? 0)];
    return numberText(value, kind, dayZero);
  }
  return value;
};

const tableSeparator = /[|\\]/gu;
const lineBreaks = /\r?\n/gu;

/** Text as one cell of a Markdown table. */
const tableCell = (text: string): string =>
  text.trim().replaceAll(tableSeparator, "\\$&").replaceAll(lineBreaks, " ");

type ReadRows = (append: (row: string[]) => void) => void;

/**
 * Format each row as we read it. Only if the header was too narrow do we
 * need another pass, this time knowing how far to pad every row.
 */
const markdownTable = (
  readRows: ReadRows,
  limit = markdownMaxBytes
): string => {
  let rows = 0;
  let widest = 0;
  let width = 0;
  let markdown = new Markdown(limit);
  const append = (row: string[]): void => {
    widest = Math.max(widest, row.length, 1);
    // Even empty cells need padding and a separator under the header.
    // Stop before a widened row forces a second pass that cannot fit.
    rows += 1;
    if (rows * (3 * widest + 2) + 6 * widest + 1 > limit) {
      throw new TooLargeError();
    }
    const header = width === 0;
    if (header) {
      width = widest;
    }
    if (widest > width) {
      return;
    }
    // A row can reference the same large shared string many times.
    let line = "|";
    for (let index = 0; index < width; index += 1) {
      line += ` ${tableCell(row[index] ?? "")} |`;
      if (line.length > markdown.remaining) {
        throw new TooLargeError();
      }
    }
    markdown.append(header ? line : `\n${line}`);
    if (header) {
      markdown.append(`\n|${" --- |".repeat(width)}`);
    }
  };
  readRows(append);
  if (widest > width) {
    markdown = new Markdown(limit);
    rows = 0;
    width = 0;
    readRows(append);
  }
  return markdown.toString();
};

/** A sheet's cells at their columns. */
const sheetTable = (
  sheet: string,
  context: CellContext,
  limit: number
): string => {
  const prefix = prefixOf(sheet, "worksheet");
  const patterns = patternsFor(prefix);
  return markdownTable((append) => {
    let empty = true;
    for (const row of elements(sheet, `<${prefix}row`, `</${prefix}row>`)) {
      empty = false;
      const cells: string[] = [];
      for (const cell of elements(row, `<${prefix}c`, `</${prefix}c>`)) {
        const column = columnOf(attribute(cell, "r")) ?? cells.length;
        cells[column] = cellText(cell, context, patterns);
      }
      append(cells);
    }
    if (empty) {
      append([]);
    }
  }, limit);
};

/**
 * Where a relationship of an Office file's main part points: a path in
 * the archive, from the root for an absolute target
 * (`/xl/worksheets/sheet1.xml`), else from the main part's `folder`
 * (`xl`, `ppt`), with `.` and `..` resolved (`./worksheets/…`, `../xl/…`).
 */
const partPath = (target: string, folder: string): string => {
  const segments = target.startsWith("/") ? [] : [folder];
  for (const segment of target.split("/")) {
    if (segment === "..") {
      segments.pop();
    } else if (segment !== "" && segment !== ".") {
      segments.push(segment);
    }
  }
  return segments.join("/");
};

const relationshipTargets = (relationships: string): Map<string, string> =>
  new Map(
    tags(
      relationships,
      `${prefixOf(relationships, "Relationships")}Relationship`
    ).map((tag): [string, string] => [
      attribute(tag, "Id") ?? "",
      attribute(tag, "Target") ?? "",
    ])
  );

const workbookParts = new Set([
  "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels",
  "xl/sharedStrings.xml",
  "xl/styles.xml",
]);

/**
 * Read the selected worksheet bytes in one pass over the ZIP directory.
 * Decode and format one sheet at a time, in workbook order.
 */
const xlsxMarkdown = (bytes: Uint8Array): string => {
  const parts = unzipParts(bytes, (name) => workbookParts.has(name));
  const workbook = parts.get("xl/workbook.xml");
  if (workbook === undefined) {
    throw new Error("The file has no workbook in it");
  }
  const relationships = parts.get("xl/_rels/workbook.xml.rels") ?? "";
  const targets = relationshipTargets(relationships);
  const strings = parts.get("xl/sharedStrings.xml") ?? "";
  const stringsPrefix = prefixOf(strings, "sst");
  const stringsPatterns = patternsFor(stringsPrefix);
  const shared = Array.from(
    elements(strings, `<${stringsPrefix}si`, `</${stringsPrefix}si>`),
    (item) => texts(item, stringsPatterns)
  );
  const prefix = prefixOf(workbook, "workbook");
  const [properties = ""] = tags(workbook, `${prefix}workbookPr`);
  const from1904 = ["1", "true"].includes(
    attribute(properties, "date1904") ?? ""
  );
  const context: CellContext = {
    shared,
    styles: styleKinds(parts.get("xl/styles.xml") ?? ""),
    dayZero: from1904 ? days1904 : 0,
  };
  const sheets = tags(workbook, `${prefix}sheet`).flatMap((tag) => {
    const name = attribute(tag, "name");
    const target = targets.get(attribute(tag, "r:id") ?? "");
    return name === undefined || target === undefined
      ? []
      : [{ name, path: partPath(target, "xl") }];
  });
  const paths = new Set(sheets.map(({ path }) => path));
  const worksheets = unzipSync(bytes, {
    filter: ({ name }) =>
      paths.has(name) && (name.endsWith(".xml") || name.endsWith(".rels")),
  });
  const markdown = new Markdown();
  const decoder = new TextDecoder();
  const tables = new Map<string, string>();
  for (const { name, path } of sheets) {
    if (markdown.toString() !== "") {
      markdown.append("\n\n");
    }
    markdown.append(`## ${name}\n\n`);
    // Multiple relationships can point at the same part. Decode it once.
    let table = tables.get(path);
    if (table === undefined) {
      const sheet = Object.hasOwn(worksheets, path)
        ? worksheets[path]
        : undefined;
      table = sheetTable(decoder.decode(sheet), context, markdown.remaining);
      tables.set(path, table);
    }
    markdown.append(table);
  }
  return markdown.toString();
};

/** Returning null from on_record keeps csv-parse from collecting the rows. */
const csvRows =
  (text: string, delimiter: string): ReadRows =>
  (append) => {
    let overflow: TooLargeError | undefined;
    parseCsv(text, {
      bom: true,
      delimiter,
      relax_column_count: true,
      skip_empty_lines: true,
      on_record: (row: string[]) => {
        if (overflow !== undefined) {
          return null;
        }
        try {
          append(row);
        } catch (error) {
          // Finish validating only if malformed input might fit as fenced text.
          if (
            !(error instanceof TooLargeError) ||
            text.trim().length > markdownMaxBytes
          ) {
            throw error;
          }
          overflow = error;
        }
        return null;
      },
    });
    if (overflow !== undefined) {
      throw overflow;
    }
  };

/** A CSV or tab-separated file as one table, or as text if malformed. */
const delimitedMarkdown =
  (delimiter: string) =>
  (bytes: Uint8Array): string => {
    const text = decoded(bytes);
    try {
      return markdownTable(csvRows(text, delimiter));
    } catch (error) {
      if (error instanceof TooLargeError) {
        throw error;
      }
      return fencedData(text);
    }
  };

const slideText =
  /<a:t(?:\s[^<>]*)?>(?<text>[^<]*)<\/a:t>|<a:br(?:\s[^<>]*)?\/>/gu;

/**
 * The parts of a deck's slides, in the order it shows them: its slide
 * list (`p:sldIdLst` in `ppt/presentation.xml`), each through its
 * relationship. Not by their file names: a slide moved in PowerPoint
 * keeps its file's name.
 */
const slidesInOrder = (parts: Map<string, string>): string[] => {
  const presentation = parts.get("ppt/presentation.xml") ?? "";
  const relationships = parts.get("ppt/_rels/presentation.xml.rels") ?? "";
  const targets = relationshipTargets(relationships);
  return tags(
    presentation,
    `${prefixOf(presentation, "presentation")}sldId`
  ).flatMap((tag) => {
    const target = targets.get(attribute(tag, "r:id") ?? "");
    if (target === undefined) {
      return [];
    }
    const path = partPath(target, "ppt");
    return parts.has(path) ? [path] : [];
  });
};

const slideBody = (slide: string, limit: number): string => {
  const body = new Markdown(limit);
  for (const paragraph of elements(slide, "<a:p", "</a:p>")) {
    const text = Array.from(paragraph.matchAll(slideText), ({ groups }) =>
      groups?.text === undefined ? "\n" : xmlText(groups.text)
    )
      .join("")
      .trim();
    if (text !== "") {
      body.append(`\n\n${text}`);
    }
  }
  return body.toString();
};

/**
 * A PowerPoint deck, a section per slide in the order the deck shows
 * them: each paragraph of each text box on its own, as written. Its notes
 * and pictures aren't read.
 */
const pptxMarkdown = (bytes: Uint8Array): string => {
  const parts = unzipParts(
    bytes,
    (name) =>
      name === "ppt/presentation.xml" ||
      name === "ppt/_rels/presentation.xml.rels" ||
      name.startsWith("ppt/slides/")
  );
  const slides = slidesInOrder(parts);
  if (slides.length === 0) {
    throw new Error("The file has no slides in it");
  }
  const markdown = new Markdown();
  const bodies = new Map<string, string>();
  for (const [index, path] of slides.entries()) {
    markdown.append(`${index === 0 ? "" : "\n\n"}## Slide ${index + 1}`);
    let body = bodies.get(path);
    if (body === undefined) {
      body = slideBody(parts.get(path) ?? "", markdown.remaining);
      bodies.set(path, body);
    }
    markdown.append(body);
  }
  return markdown.toString();
};

/** What reading a file gives: its Markdown, or that and its transcript. */
export type Extraction = string | VttExtraction;

/** The types the extractor reads, by media type. */
export const formats = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    docxMarkdown,
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    xlsxMarkdown,
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    pptxMarkdown,
  "text/vtt": vttExtraction,
  "text/plain": textMarkdown,
  "text/markdown": textMarkdown,
  "text/csv": delimitedMarkdown(","),
  "text/tab-separated-values": delimitedMarkdown("\t"),
  "application/json": dataMarkdown,
  "application/xml": dataMarkdown,
  "application/yaml": dataMarkdown,
} as const;

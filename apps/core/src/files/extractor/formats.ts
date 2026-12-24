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
    .filter((tag) => /^[ />]/u.test(tag))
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

const styleName = /<w:name\s[^<>]*w:val="(?<name>[^"<>]*)"/u;
const headingName = /^heading (?<level>[1-6])$/iu;
const outlineLevel = /<w:outlineLvl\s[^<>]*w:val="(?<level>\d)"/u;

/** What a document's paragraphs are read from: their texts and these tags. */
const documentPieces =
  /<w:t(?:\s[^<>]*)?>(?<text>[^<]*)<\/w:t>|<(?<closing>\/)?(?<name>w:(?:p|tab|br|pStyle|outlineLvl)|mc:Fallback)(?<rest>\s[^<>]*|\/)?>/gu;

/** A heading's level from an outline level, 0 for the top. */
const levelOfOutline = (element: string): number | undefined => {
  const level = outlineLevel.exec(element)?.groups?.level;
  return level !== undefined && Number(level) < 6
    ? Number(level) + 1
    : undefined;
};

/**
 * The heading level of each paragraph style that is a heading: a built-in
 * one by its name (`heading 1`, whatever the styles are called in the
 * document's language), or one with an outline level.
 */
const headingStyles = (styles: string): Map<string, number> => {
  const levels = new Map<string, number>();
  for (const style of elements(styles, "<w:style", "</w:style>")) {
    const id = attribute(style, "w:styleId");
    const named = headingName.exec(styleName.exec(style)?.groups?.name ?? "")
      ?.groups?.level;
    const level = named === undefined ? levelOfOutline(style) : Number(named);
    if (id !== undefined && level !== undefined) {
      levels.set(id, level);
    }
  }
  return levels;
};

/** A paragraph of a Word document, as its tags are read. */
interface Paragraph {
  text: string;
  /** The ID of its style, if it names one. */
  style: string | undefined;
  /** The heading level it gives itself, if it does. */
  level: number | undefined;
}

/** Adds to `paragraph` what `tag` in it says: its style, its level or more text. */
const readInto = (
  paragraph: Paragraph,
  tag: string,
  { name, text }: { name: string | undefined; text: string | undefined }
): void => {
  if (name === "w:pStyle") {
    paragraph.style ??= attribute(tag, "w:val");
  } else if (name === "w:outlineLvl") {
    paragraph.level ??= levelOfOutline(tag);
  } else if (name === "w:tab") {
    paragraph.text += "\t";
  } else if (name === "w:br") {
    paragraph.text += "\n";
  } else {
    paragraph.text += xmlText(text ?? "");
  }
};

/**
 * A document's paragraphs in the order they start, each with its own text
 * only: a text box is paragraphs inside the one it hangs from. The
 * paragraphs a box holds again for a Word too old to show it
 * (`mc:Fallback`) are left out; other text there, an emoji's, is said
 * nowhere else.
 *
 * @yields {Paragraph} One paragraph at a time.
 */
const paragraphsOf = function* paragraphsOf(
  document: string
): Generator<Paragraph> {
  // Those read since the last one that is in no other, to be handed on.
  let paragraphs: Paragraph[] = [];
  const open: Paragraph[] = [];
  let fallbacks = 0;
  for (const { 0: tag, groups } of document.matchAll(documentPieces)) {
    const { text, closing, name, rest = "" } = groups ?? {};
    const closes = closing !== undefined;
    const within = open.at(-1);
    if (name === "mc:Fallback") {
      if (closes) {
        fallbacks = Math.max(0, fallbacks - 1);
      } else if (!rest.endsWith("/")) {
        fallbacks += 1;
      }
    } else if (name === "w:p") {
      if (closes) {
        open.pop();
        if (open.length === 0) {
          yield* paragraphs;
          paragraphs = [];
        }
      } else if (!rest.endsWith("/")) {
        const paragraph = { text: "", style: undefined, level: undefined };
        open.push(paragraph);
        if (fallbacks === 0) {
          paragraphs.push(paragraph);
        }
      }
    } else if (within !== undefined && !closes) {
      readInto(within, tag, { name, text });
    }
  }
  yield* paragraphs;
};

const docxParts = new Set(["word/document.xml", "word/styles.xml"]);

/**
 * A Word document, a section per heading: each paragraph on its own, a
 * heading's by its style or outline level, a table's cells each as one.
 */
const docxMarkdown = (bytes: Uint8Array): string => {
  const parts = unzipParts(bytes, (name) => docxParts.has(name));
  const document = parts.get("word/document.xml");
  if (document === undefined) {
    throw new Error("The file has no Word document in it");
  }
  const headings = headingStyles(parts.get("word/styles.xml") ?? "");
  const markdown = new Markdown();
  for (const { text: written, style, level: own } of paragraphsOf(document)) {
    const text = written.trim();
    if (text === "") {
      continue;
    }
    const level =
      own ?? (style === undefined ? undefined : headings.get(style));
    if (markdown.toString() !== "") {
      markdown.append("\n\n");
    }
    markdown.append(
      level === undefined ? text : `${"#".repeat(level)} ${text}`
    );
  }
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

/** How a number format shows a number as a date, a time of day or a duration, if it does. */
interface DateFormat {
  readonly date: boolean;
  readonly time: boolean;
  /** Down to the second. */
  readonly seconds: boolean;
  /** Counts on past a day: `[h]:mm`. */
  readonly elapsed: boolean;
}

/** What a workbook's cells are read with. */
interface CellReading {
  shared: string[];
  /** The date format of each cell style, by its index; undefined for others. */
  formats: (DateFormat | undefined)[];
  /** The days Excel counts from 1 January 1904 rather than 1900. */
  from1904: boolean;
}

// The date and time formats Excel knows by number alone, not written in
// the file. Those only its Chinese, Japanese and Korean versions know
// (27 to 36, 50 to 58) mean different things in each, so they stay numbers.
const builtInFormats: Readonly<Record<string, string>> = {
  14: "m/d/yyyy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm",
  19: "h:mm:ss",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yyyy h:mm",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss",
};

/** Text a number format shows as it is, and its colours. */
const formatLiterals = /"[^"]*"|\\.|[_*].|\[(?!h+\]|m+\]|s+\])[^[\]]*\]/giu;

/**
 * What a number format code shows a number as, if a date or a time. One
 * with conditions (`[>=100]yyyy;0.00`) shows some numbers so and others
 * not, so its numbers stay as they are.
 */
const dateFormatOf = (code: string): DateFormat | undefined => {
  if (/\[[<>=]/u.test(code)) {
    return undefined;
  }
  const [shown = ""] = code.replaceAll(formatLiterals, "").split(";");
  const time = /[hs]|\[m/iu.test(shown);
  // `General` has neither; an `m` beside no hour or second is a month.
  const date = /[yd]/iu.test(shown) || (!time && /m/iu.test(shown));
  return date || time
    ? {
        date,
        time,
        seconds: /s/iu.test(shown),
        elapsed: /\[[hms]/iu.test(shown),
      }
    : undefined;
};

/** The date format of each cell style in `xl/styles.xml`, by its index. */
const cellFormats = (styles: string): (DateFormat | undefined)[] => {
  const prefix = prefixOf(styles, "styleSheet");
  const dates = new Map(
    Object.entries(builtInFormats).map(([id, code]) => [id, dateFormatOf(code)])
  );
  const section = (name: string): string => {
    const [found = ""] = elements(
      styles,
      `<${prefix}${name}`,
      `</${prefix}${name}>`
    );
    return found;
  };
  for (const tag of tags(section("numFmts"), `${prefix}numFmt`)) {
    dates.set(
      attribute(tag, "numFmtId") ?? "",
      dateFormatOf(attribute(tag, "formatCode") ?? "")
    );
  }
  return tags(section("cellXfs"), `${prefix}xf`).map((tag) =>
    dates.get(attribute(tag, "numFmtId") ?? "")
  );
};

const secondsPerDay = 86_400;
/** 31 December 9999, the last day Excel shows, by each epoch. */
const lastSerials = { from1900: 2_958_465, from1904: 2_957_003 };
/** Excel counts a 29 February 1900 that never was, as day 60. */
const leapDayOf1900 = 60;

/** Seconds as a clock shows them, from hours that may pass a day. */
const clockText = (seconds: number, withSeconds: boolean): string =>
  [seconds / 3600, (seconds / 60) % 60, ...(withSeconds ? [seconds % 60] : [])]
    .map((part) => String(Math.floor(part)).padStart(2, "0"))
    .join(":");

/**
 * The number `value` of a cell shown by `format` as a date or a time in
 * ISO 8601, which Excel keeps as days since its epoch; as written where
 * it is no such day.
 */
const dateText = (
  value: string,
  format: DateFormat,
  from1904: boolean
): string => {
  const serial = Number(value);
  const first = format.date && !from1904 ? 1 : 0;
  const last = from1904 ? lastSerials.from1904 : lastSerials.from1900;
  const isLeapDay =
    format.date && !from1904 && Math.floor(serial) === leapDayOf1900;
  if (value === "" || isLeapDay || !(serial >= first && serial < last + 1)) {
    return value;
  }
  // A moment is kept as a fraction, so a whole second may fall just short.
  const seconds = Math.min(
    Math.round(serial * secondsPerDay),
    (last + 1) * secondsPerDay - 1
  );
  if (format.elapsed) {
    return clockText(seconds, format.seconds);
  }
  const clock = clockText(seconds % secondsPerDay, format.seconds);
  if (!format.date) {
    return clock;
  }
  const epoch = from1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, serial < leapDayOf1900 ? 31 : 30);
  const days = format.time
    ? Math.floor(seconds / secondsPerDay)
    : Math.floor(serial);
  const day = new Date(epoch + days * secondsPerDay * 1000)
    .toISOString()
    .slice(0, "yyyy-mm-dd".length);
  return format.time ? `${day}T${clock}` : day;
};

/** A cell as its text: a shared or inline string, a boolean, a date, a number as written. */
const cellText = (
  cell: string,
  { shared, formats: dates, from1904 }: CellReading,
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
  const format =
    type === undefined || type === "n"
      ? dates[Number(attribute(cell, "s") ?? 0)]
      : undefined;
  return format === undefined ? value : dateText(value, format, from1904);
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
  reading: CellReading,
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
        cells[column] = cellText(cell, reading, patterns);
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
  const reading: CellReading = {
    shared,
    formats: cellFormats(parts.get("xl/styles.xml") ?? ""),
    from1904: ["1", "true"].includes(attribute(properties, "date1904") ?? ""),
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
      table = sheetTable(decoder.decode(sheet), reading, markdown.remaining);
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

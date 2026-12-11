import type * as ExcelJsModule from "exceljs";

import { parseTable, recordsOf, separatorOf } from "../csv.ts";

// The spreadsheet viewer's model (spreadsheet-viewer.tsx): a workbook as
// sheets of rows of plain values, read from an Excel file (ExcelJS) or
// from delimited text (a CSV or TSV file, or the text the Brain kept of a
// table), and what the viewer does with it that needs no page: the
// columns' letters, sorting and filtering by row order (the rows
// themselves never move, so an edit lands where it was made), the cells'
// words, and the files it is taken away as (Excel, CSV, JSON). ExcelJS is
// loaded only when an Excel file is read or written (`loadExcelJs`).

/** A cell's value: words, a number, true or false, or nothing. */
export type CellValue = string | number | boolean | null;

/** One sheet: its name, its rows (as long as its widest), and its columns' widths in pixels. */
export interface Sheet {
  name: string;
  rows: CellValue[][];
  widths: number[];
}

/** A workbook: its sheets, in order, one at least. */
export interface Workbook {
  sheets: Sheet[];
}

/** One cell changed in the viewer: its sheet's place, its row and column from 0, and its new value. */
export interface CellEdit {
  sheet: number;
  row: number;
  column: number;
  value: CellValue;
}

/** ExcelJS, as its module gives it. */
export type ExcelJs = typeof ExcelJsModule;

/** A column's width before the file says another: Excel's own, in pixels. */
export const defaultColumnWidth = 100;

/** The narrowest and widest a column is drawn or exported. */
export const minColumnWidth = 40;
export const maxColumnWidth = 640;

/** ExcelJS, loaded once it is needed. Bundled it is CommonJS: its exports are the module's default. */
export const loadExcelJs = async (): Promise<ExcelJs> => {
  const loaded: ExcelJs & { default?: ExcelJs } = await import("exceljs");
  return loaded.default ?? loaded;
};

/** A column's letters, as a spreadsheet heads it: 0 is A, 25 Z, 26 AA. */
export const columnName = (index: number): string => {
  let name = "";
  for (let left = index + 1; left > 0; left = Math.floor((left - 1) / 26)) {
    name = String.fromCodePoint(65 + ((left - 1) % 26)) + name;
  }
  return name;
};

/** A cell's words as the grid shows them. */
export const cellText = (value: CellValue): string => {
  if (value === null) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  return String(value);
};

/** A number as a person types it: digits, a point, a sign, an exponent. */
const numeral = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/iu;

/** What a person typed into a cell, as its value: empty is nothing, a number a number, TRUE or FALSE a truth. */
export const valueOfInput = (input: string): CellValue => {
  const trimmed = input.trim();
  if (trimmed === "") {
    return null;
  }
  if (numeral.test(trimmed)) {
    return Number(trimmed);
  }
  const upper = trimmed.toUpperCase();
  if (upper === "TRUE" || upper === "FALSE") {
    return upper === "TRUE";
  }
  return input;
};

/** `rows` padded to one width, the widest's. */
const squared = (rows: CellValue[][]): CellValue[][] => {
  const width = Math.max(0, ...rows.map((row) => row.length));
  return rows.map((row) =>
    row.length === width
      ? row
      : [...row, ...Array.from({ length: width - row.length }, () => null)]
  );
};

/** A sheet of `rows`, each column at the default width. */
const sheetOf = (name: string, rows: CellValue[][]): Sheet => {
  const even = squared(rows);
  return {
    name,
    rows: even,
    widths: Array.from(
      { length: even[0]?.length ?? 0 },
      () => defaultColumnWidth
    ),
  };
};

/** A Markdown table's delimiter row, under its head: `---`, `:--`, `--:` or `:-:` in each cell. */
const delimiterRow = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/u;

/** A text cell as read: empty is nothing, else its words as they are. */
const textCell = (text: string): CellValue => (text === "" ? null : text);

/**
 * A sheet of delimited text (`separator`, else the one its first line
 * uses most), a Markdown table, or failing both, a line a row. Rows may
 * differ in width: the sheet is as wide as the widest.
 */
export const sheetFromText = (
  text: string,
  name: string,
  separator?: string
): Sheet => {
  const [, second = ""] = text
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
  const markdown =
    separator === undefined && delimiterRow.test(second.trim())
      ? parseTable(text)
      : undefined;
  if (markdown !== undefined) {
    return sheetOf(name, [
      markdown.head.map(textCell),
      ...markdown.rows.map((row) => row.map(textCell)),
    ]);
  }
  const by = separator ?? separatorOf(text);
  const records = by === undefined ? undefined : recordsOf(text, by);
  if (records !== undefined) {
    return sheetOf(
      name,
      records.map((record) => record.map(textCell))
    );
  }
  return sheetOf(
    name,
    text
      .split(/\r?\n/u)
      .filter((line) => line.trim() !== "")
      .map((line) => [textCell(line)])
  );
};

/** Whether `value` is an object holding `key`. */
const holds = <K extends string>(
  value: unknown,
  key: K
): value is Record<K, unknown> =>
  typeof value === "object" && value !== null && key in value;

/** A Date as a spreadsheet shows a day, or a day and time when it has one. */
const dateText = (date: Date): string => {
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z")
    ? iso.slice(0, 10)
    : iso.slice(0, 16).replace("T", " ");
};

/**
 * An ExcelJS cell's value, plain: a formula's result, rich text's words,
 * a link's words, an error's code, a date as its day.
 */
export const plainOf = (value: unknown): CellValue => {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (value instanceof Date) {
    return dateText(value);
  }
  if (holds(value, "richText") && Array.isArray(value.richText)) {
    return value.richText
      .map((run: unknown) =>
        holds(run, "text") && typeof run.text === "string" ? run.text : ""
      )
      .join("");
  }
  if (holds(value, "result")) {
    return plainOf(value.result);
  }
  if (holds(value, "formula") || holds(value, "sharedFormula")) {
    return null;
  }
  if (holds(value, "text")) {
    return plainOf(value.text);
  }
  if (holds(value, "error") && typeof value.error === "string") {
    return value.error;
  }
  return null;
};

/** Excel's width of a column, in characters, as pixels; the default where it gives none. */
const pixelsOf = (characters: number | undefined): number =>
  characters === undefined
    ? defaultColumnWidth
    : Math.min(
        maxColumnWidth,
        Math.max(minColumnWidth, Math.round(characters * 7 + 5))
      );

/** An Excel workbook's visible sheets, read by `excel` from its bytes. */
export const readXlsx = async (
  bytes: ArrayBuffer,
  excel: ExcelJs
): Promise<Workbook> => {
  const book = new excel.Workbook();
  await book.xlsx.load(bytes);
  const sheets = book.worksheets
    .filter((sheet) => sheet.state === "visible")
    .map((sheet): Sheet => {
      const width = sheet.columnCount;
      const rows: CellValue[][] = [];
      for (let at = 1; at <= sheet.rowCount; at += 1) {
        const row = sheet.getRow(at);
        rows.push(
          Array.from({ length: width }, (_, column) =>
            plainOf(row.getCell(column + 1).value)
          )
        );
      }
      return {
        name: sheet.name,
        rows,
        widths: Array.from({ length: width }, (_, column) =>
          pixelsOf(sheet.getColumn(column + 1).width)
        ),
      };
    });
  return { sheets: sheets.length > 0 ? sheets : [sheetOf("Sheet1", [])] };
};

/** `rows` with `edits` of sheet `sheet` made, the rest as they were. */
export const withEdits = (
  rows: readonly CellValue[][],
  edits: readonly CellEdit[],
  sheet: number
): CellValue[][] => {
  const next = rows.map((row) => [...row]);
  for (const edit of edits) {
    if (edit.sheet !== sheet) {
      continue;
    }
    while (next.length <= edit.row) {
      next.push(Array.from({ length: next[0]?.length ?? 0 }, () => null));
    }
    const row = next[edit.row] ?? [];
    while (row.length <= edit.column) {
      row.push(null);
    }
    row[edit.column] = edit.value;
  }
  return next;
};

/** The workbook with every edit made: what is shown, saved and exported. */
export const editedWorkbook = (
  book: Workbook,
  edits: readonly CellEdit[]
): Workbook => ({
  sheets: book.sheets.map((sheet, at) => ({
    ...sheet,
    rows: withEdits(sheet.rows, edits, at),
  })),
});

/**
 * The Excel file `original` was, with `edits` made to its cells: its
 * styles, formulas and every cell not edited kept as they were.
 */
export const xlsxWithEdits = async (
  original: ArrayBuffer,
  book: Workbook,
  edits: readonly CellEdit[],
  excel: ExcelJs
): Promise<Uint8Array> => {
  const file = new excel.Workbook();
  await file.xlsx.load(original);
  for (const edit of edits) {
    const name = book.sheets[edit.sheet]?.name;
    const sheet = name === undefined ? undefined : file.getWorksheet(name);
    if (sheet !== undefined) {
      sheet.getCell(edit.row + 1, edit.column + 1).value = edit.value;
    }
  }
  return new Uint8Array(await file.xlsx.writeBuffer());
};

/** The widest a column's words run, in pixels, as an export fits it. */
const fittedWidth = (rows: readonly CellValue[][], column: number): number =>
  Math.min(
    maxColumnWidth,
    Math.max(
      64,
      ...rows.map((row) => cellText(row[column] ?? null).length * 7 + 16)
    )
  );

/** A tidy Excel file of `book`: each sheet's first row bold, each column as wide as its words. */
export const xlsxOf = async (
  book: Workbook,
  excel: ExcelJs
): Promise<Uint8Array> => {
  const file = new excel.Workbook();
  for (const sheet of book.sheets) {
    const written = file.addWorksheet(sheet.name);
    for (const row of sheet.rows) {
      written.addRow(row);
    }
    if (sheet.rows.length > 0) {
      written.getRow(1).font = { bold: true };
    }
    const columns = sheet.rows[0]?.length ?? 0;
    for (let column = 0; column < columns; column += 1) {
      written.getColumn(column + 1).width =
        (fittedWidth(sheet.rows, column) - 5) / 7;
    }
  }
  return new Uint8Array(await file.xlsx.writeBuffer());
};

/** A field as RFC 4180 writes it: quoted when it holds the separator, a quote or a line break. */
const field = (value: CellValue, separator: string): string => {
  const text = cellText(value);
  return text.includes(separator) || /["\r\n]/u.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text;
};

/** `rows` as delimited text (a comma's CSV, a tab's TSV), lines ending in CRLF. */
export const delimitedOf = (
  rows: readonly CellValue[][],
  separator = ","
): string =>
  rows
    .map((row) => row.map((value) => field(value, separator)).join(separator))
    .join("\r\n");

/**
 * `rows` as JSON: an object for each row after the first, keyed by the
 * first row's names (a column with none, or a name taken already, by its
 * letters).
 */
export const jsonOf = (rows: readonly CellValue[][]): string => {
  const [head = [], ...body] = rows;
  const keys: string[] = [];
  for (const [column, value] of head.entries()) {
    const name = cellText(value).trim();
    keys.push(name === "" || keys.includes(name) ? columnName(column) : name);
  }
  return JSON.stringify(
    body.map((row) =>
      Object.fromEntries(keys.map((key, column) => [key, row[column] ?? null]))
    ),
    null,
    2
  );
};

/** Which way a column is sorted. */
export type SortDirection = "asc" | "desc";

/** Two values in a column's order: numbers by size, words as a person reads them, nothing last. */
const compare = (one: CellValue, other: CellValue): number => {
  if (one === null || other === null) {
    return Number(one === null) - Number(other === null);
  }
  if (typeof one === "number" && typeof other === "number") {
    return one - other;
  }
  return cellText(one).localeCompare(cellText(other), undefined, {
    numeric: true,
    sensitivity: "base",
  });
};

/**
 * The order rows are shown in: sorted by `sort`'s column, each way, ties
 * and empty cells kept in their own order and empty ones last; the first
 * row stays first when it heads the sheet. Then only the rows holding
 * `query` (any cell's words, whatever their case), the head among them.
 */
export const rowOrder = (
  rows: readonly CellValue[][],
  {
    sort,
    query = "",
    head = true,
  }: {
    sort?: { column: number; direction: SortDirection } | undefined;
    query?: string;
    head?: boolean;
  }
): number[] => {
  const first = head && rows.length > 0 ? [0] : [];
  let body = rows.map((_, at) => at).slice(first.length);
  if (sort !== undefined) {
    const sign = sort.direction === "asc" ? 1 : -1;
    body = body.toSorted((one, other) => {
      const a = rows[one]?.[sort.column] ?? null;
      const b = rows[other]?.[sort.column] ?? null;
      // Empty cells last, whichever way.
      if (a === null || b === null) {
        return compare(a, b);
      }
      return sign * compare(a, b);
    });
  }
  const words = query.trim().toLocaleLowerCase();
  if (words !== "") {
    body = body.filter((at) =>
      (rows[at] ?? []).some((value) =>
        cellText(value).toLocaleLowerCase().includes(words)
      )
    );
  }
  return [...first, ...body];
};

/** Which rows and columns of a grid are drawn: those in view and a few round them. */
export interface GridWindow {
  firstRow: number;
  lastRow: number;
  firstColumn: number;
  lastColumn: number;
}

/** The first index whose start (`starts`, rising) is past `offset`, less one: the one `offset` falls in. */
const indexAt = (starts: readonly number[], offset: number): number => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
};

/** Where each column starts, from the left: one more than there are columns, the last the grid's width. */
export const columnStarts = (widths: readonly number[]): number[] => {
  const starts = [0];
  for (const width of widths) {
    starts.push((starts.at(-1) ?? 0) + width);
  }
  return starts;
};

/**
 * The rows and columns a grid draws, scrolled to `top` and `left` in a view
 * `height` by `width`: rows `rowHeight` tall, columns at `starts`, and
 * `overscan` more each way so a quick scroll shows no gap.
 */
export const gridWindow = ({
  rows,
  rowHeight,
  starts,
  top,
  left,
  height,
  width,
  overscan = 6,
}: {
  rows: number;
  rowHeight: number;
  starts: readonly number[];
  top: number;
  left: number;
  height: number;
  width: number;
  overscan?: number;
}): GridWindow => {
  const columns = Math.max(0, starts.length - 1);
  return {
    firstRow: Math.max(0, Math.floor(top / rowHeight) - overscan),
    lastRow: Math.min(
      rows - 1,
      Math.ceil((top + height) / rowHeight) + overscan
    ),
    firstColumn: Math.max(0, indexAt(starts, left) - 2),
    lastColumn: Math.min(columns - 1, indexAt(starts, left + width) + 2),
  };
};

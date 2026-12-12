import type * as ExcelJsModule from "exceljs";

import { parseTable, recordsOf, separatorOf } from "../csv.ts";

// What the spreadsheet viewer (spreadsheet-viewer.tsx) and its bridge
// (workbook-bridge.ts) share that needs no page: a sheet read from
// delimited text (a CSV or TSV file, or the text the Brain kept of a
// table), the columns' letters, the cells' words, and the files a sheet
// is taken away as (CSV, JSON). ExcelJS is loaded only when an Excel
// file is read or written (`loadExcelJs`).

/** A cell's value: words, a number, true or false, or nothing. */
export type CellValue = string | number | boolean | null;

/** One sheet read from text: its name, and its rows (each as long as the widest). */
export interface Sheet {
  name: string;
  rows: CellValue[][];
}

/** ExcelJS, as its module gives it. */
export type ExcelJs = typeof ExcelJsModule;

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

/** `rows` padded to one width, the widest's. */
const squared = (rows: CellValue[][]): CellValue[][] => {
  const width = Math.max(0, ...rows.map((row) => row.length));
  return rows.map((row) =>
    row.length === width
      ? row
      : [...row, ...Array.from({ length: width - row.length }, () => null)]
  );
};

/** A sheet of `rows`, each as wide as the widest. */
const sheetOf = (name: string, rows: CellValue[][]): Sheet => ({
  name,
  rows: squared(rows),
});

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

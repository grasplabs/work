import type {
  IBorderData,
  IBorderStyleData,
  ICellData,
  IRange,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
  Nullable,
} from "@univerjs/presets";
import {
  BooleanNumber,
  BorderStyleTypes,
  CellValueType,
  HorizontalAlign,
  LocaleType,
  VerticalAlign,
  WrapStrategy,
} from "@univerjs/presets";
import type * as ExcelJsModule from "exceljs";

import { delimitedOf, sheetFromText } from "./spreadsheet-model.ts";
import type { CellValue, ExcelJs } from "./spreadsheet-model.ts";

// The spreadsheet's two-way bridge (spreadsheet-viewer.tsx): an Excel
// file read by ExcelJS as the workbook Univer draws (its snapshot,
// `IWorkbookData`), and that snapshot written back as an Excel file, the
// upload's next version; a CSV or TSV file as one sheet of values, and
// back. Pure: Univer itself is never loaded here, only its snapshot's
// shape, so what crosses is tested without a page.
//
// What crosses, both ways: every sheet in its order, with its name and
// whether it is hidden; each cell's value (words, a number, true or
// false, an error's code) and formula, with its last result; its number
// format (a currency, a percentage, a date: Excel's own pattern); bold,
// italic, underline, strike, font, size and colour; a solid fill; the
// horizontal and vertical alignment and wrapping; the four borders;
// merged ranges; columns' widths and rows' heights; frozen rows and
// columns. A date is the number Excel keeps (days since 30 December
// 1899) under its date format, as Excel itself keeps it.
//
// What doesn't, and is gone from a version Grasp writes (`DroppedPart`:
// the page names what a file has of these before its first save, and the
// original stays the version before): charts, pivot tables, macros,
// conditional formatting, pictures, data validation and comments. Nor
// these, which no warning names as they change no figure: a theme's
// colours (a cell coloured by the theme takes the default colour), the
// formatting of words within a cell (its words are kept), a cell's link
// (its words are kept), defined names, print settings, fills other than
// a solid one, and errors Excel added after 2007 (#SPILL!, #CALC!),
// written as their words.

/** Excel's horizontal alignments and Univer's, each way. */
const horizontals: readonly (readonly [
  ExcelJsModule.Alignment["horizontal"],
  HorizontalAlign,
])[] = [
  ["left", HorizontalAlign.LEFT],
  ["center", HorizontalAlign.CENTER],
  ["right", HorizontalAlign.RIGHT],
  ["justify", HorizontalAlign.JUSTIFIED],
];

/** Excel's vertical alignments and Univer's, each way. */
const verticals: readonly (readonly [
  ExcelJsModule.Alignment["vertical"],
  VerticalAlign,
])[] = [
  ["top", VerticalAlign.TOP],
  ["middle", VerticalAlign.MIDDLE],
  ["bottom", VerticalAlign.BOTTOM],
];

/** Excel's border styles and Univer's, each way. */
const borderStyles: readonly (readonly [
  ExcelJsModule.BorderStyle,
  BorderStyleTypes,
])[] = [
  ["thin", BorderStyleTypes.THIN],
  ["hair", BorderStyleTypes.HAIR],
  ["dotted", BorderStyleTypes.DOTTED],
  ["dashed", BorderStyleTypes.DASHED],
  ["dashDot", BorderStyleTypes.DASH_DOT],
  ["dashDotDot", BorderStyleTypes.DASH_DOT_DOT],
  ["double", BorderStyleTypes.DOUBLE],
  ["medium", BorderStyleTypes.MEDIUM],
  ["mediumDashed", BorderStyleTypes.MEDIUM_DASHED],
  ["mediumDashDot", BorderStyleTypes.MEDIUM_DASH_DOT],
  ["mediumDashDotDot", BorderStyleTypes.MEDIUM_DASH_DOT_DOT],
  ["slantDashDot", BorderStyleTypes.SLANT_DASH_DOT],
  ["thick", BorderStyleTypes.THICK],
];

/** ExcelJS's `ValueType`, as its cells say what they hold (its enum is not loaded here: ExcelJS loads as it is needed). */
const excelType: {
  merge: ExcelJsModule.ValueType.Merge;
  formula: ExcelJsModule.ValueType.Formula;
} = { merge: 1, formula: 6 };

/** The error codes ExcelJS writes as errors. */
const errorCodes: readonly ExcelJsModule.CellErrorValue["error"][] = [
  "#N/A",
  "#REF!",
  "#NAME?",
  "#DIV/0!",
  "#NULL!",
  "#VALUE!",
  "#NUM!",
];

/** The days between Excel's day 0 (30 December 1899) and 1 January 1970. */
const epochDays = 25_569;
const dayMs = 86_400_000;

/** The rows and columns a sheet has at least: room to write past what it holds. */
const minRows = 1000;
const minColumns = 26;

/** A column's width in Excel's characters as pixels, and back (Excel's own: 7 a character and 5 of padding). */
const pixelsOfCharacters = (characters: number): number =>
  Math.round(characters * 7 + 5);
const charactersOfPixels = (pixels: number): number =>
  Math.max(0, (pixels - 5) / 7);

/** A row's height in points as pixels, and back. */
const pixelsOfPoints = (points: number): number => Math.round((points * 4) / 3);
const pointsOfPixels = (pixels: number): number => (pixels * 3) / 4;

/** What a version Grasp writes leaves out of an Excel file that has it (see the file's head). */
export type DroppedPart =
  | "charts"
  | "pivotTables"
  | "macros"
  | "conditionalFormatting"
  | "pictures"
  | "dataValidation"
  | "comments";

/** The parts, in the order the page names them. */
export const droppedPartOrder: readonly DroppedPart[] = [
  "charts",
  "pivotTables",
  "macros",
  "conditionalFormatting",
  "pictures",
  "dataValidation",
  "comments",
];

/** A workbook read from a file: Univer's snapshot of it, and what saving it again leaves out. */
export interface ReadWorkbook {
  snapshot: IWorkbookData;
  dropped: DroppedPart[];
}

// ————————————————————————————————————————————————————————————————————
// The file's parts, from its zip's central directory (PKWARE's APPNOTE).

/** The little-endian unsigned integer at `at`, `size` bytes long. */
const unsignedAt = (view: DataView, at: number, size: 2 | 4 | 8): number => {
  if (size === 2) {
    return view.getUint16(at, true);
  }
  if (size === 4) {
    return view.getUint32(at, true);
  }
  return Number(view.getBigUint64(at, true));
};

/** Where a ZIP64 file's central directory starts and how many entries it has, from its locator before `end` (4.3.14, 4.3.15). */
const zip64DirectoryOf = (
  view: DataView,
  end: number
): { offset: number; entries: number } | undefined => {
  const locator = end - 20;
  if (locator < 0 || unsignedAt(view, locator, 4) !== 0x07_06_4b_50) {
    return undefined;
  }
  const record = unsignedAt(view, locator + 8, 8);
  if (
    record + 56 > view.byteLength ||
    unsignedAt(view, record, 4) !== 0x06_06_4b_50
  ) {
    return undefined;
  }
  return {
    entries: unsignedAt(view, record + 32, 8),
    offset: unsignedAt(view, record + 48, 8),
  };
};

/** Where the zip's central directory starts and how many entries it has (4.3.16): its end record is the last 22 bytes, then a comment of up to 65,535. */
const centralDirectoryOf = (
  view: DataView
): { offset: number; entries: number } | undefined => {
  const last = view.byteLength - 22;
  for (let at = last; at >= 0 && at >= last - 65_535; at -= 1) {
    if (unsignedAt(view, at, 4) === 0x06_05_4b_50) {
      const entries = unsignedAt(view, at + 10, 2);
      const offset = unsignedAt(view, at + 16, 4);
      return entries === 0xff_ff || offset === 0xff_ff_ff_ff
        ? zip64DirectoryOf(view, at)
        : { offset, entries };
    }
  }
  return undefined;
};

/** The names of the files in a zip (an Excel file is one), from its central directory (4.3.12); none where it isn't a zip. */
export const zipEntryNames = (bytes: ArrayBuffer): string[] => {
  const view = new DataView(bytes);
  const directory = centralDirectoryOf(view);
  if (directory === undefined) {
    return [];
  }
  const decoder = new TextDecoder();
  const names: string[] = [];
  let at = directory.offset;
  for (let entry = 0; entry < directory.entries; entry += 1) {
    if (
      at + 46 > view.byteLength ||
      unsignedAt(view, at, 4) !== 0x02_01_4b_50
    ) {
      break;
    }
    const nameLength = unsignedAt(view, at + 28, 2);
    const extraLength = unsignedAt(view, at + 30, 2);
    const commentLength = unsignedAt(view, at + 32, 2);
    names.push(decoder.decode(new Uint8Array(bytes, at + 46, nameLength)));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return names;
};

/** Each part, by the folder or file of an Excel file that holds it. */
const partPlaces: readonly (readonly [string, DroppedPart])[] = [
  ["xl/charts/", "charts"],
  ["xl/pivottables/", "pivotTables"],
  ["xl/pivotcache/", "pivotTables"],
  ["xl/vbaproject.bin", "macros"],
  ["xl/media/", "pictures"],
  ["xl/comments", "comments"],
  ["xl/threadedcomments/", "comments"],
];

/** The parts a file's names show it has: a chart, a pivot table, macros, a picture, a comment. */
const partsNamed = (names: readonly string[]): DroppedPart[] =>
  partPlaces.flatMap(([place, part]) =>
    names.some((name) => name.toLowerCase().startsWith(place)) ? [part] : []
  );

/** The parts ExcelJS itself reads that a version Grasp writes leaves out: conditional formatting, data validation. */
const partsRead = (book: ExcelJsModule.Workbook): DroppedPart[] => {
  const parts: DroppedPart[] = [];
  for (const sheet of book.worksheets) {
    // Both are read by ExcelJS but missing from its types.
    const formats =
      "conditionalFormattings" in sheet ? sheet.conditionalFormattings : [];
    const validations =
      "dataValidations" in sheet &&
      typeof sheet.dataValidations === "object" &&
      sheet.dataValidations !== null &&
      "model" in sheet.dataValidations
        ? sheet.dataValidations.model
        : {};
    if (Array.isArray(formats) && formats.length > 0) {
      parts.push("conditionalFormatting");
    }
    if (
      typeof validations === "object" &&
      validations !== null &&
      Object.keys(validations).length > 0
    ) {
      parts.push("dataValidation");
    }
  }
  return parts;
};

// ————————————————————————————————————————————————————————————————————
// Excel → Univer.

/** An ExcelJS colour as `#RRGGBB`; none for a theme's colour, which only the file's theme resolves. */
const rgbOf = (
  color: Partial<ExcelJsModule.Color> | undefined
): string | undefined => {
  const argb = color?.argb;
  if (
    typeof argb !== "string" ||
    !/^(?:[0-9a-f]{2})?[0-9a-f]{6}$/iu.test(argb)
  ) {
    return undefined;
  }
  return `#${argb.slice(-6).toUpperCase()}`;
};

/** An Excel font as Univer's text style. */
const fontStyleOf = (
  font: Partial<ExcelJsModule.Font> | undefined
): IStyleData => {
  if (font === undefined) {
    return {};
  }
  const ink = rgbOf(font.color);
  const underlined =
    font.underline !== undefined &&
    font.underline !== false &&
    font.underline !== "none";
  return {
    ...(font.bold === true ? { bl: BooleanNumber.TRUE } : {}),
    ...(font.italic === true ? { it: BooleanNumber.TRUE } : {}),
    ...(underlined ? { ul: { s: BooleanNumber.TRUE } } : {}),
    ...(font.strike === true ? { st: { s: BooleanNumber.TRUE } } : {}),
    ...(typeof font.name === "string" ? { ff: font.name } : {}),
    ...(typeof font.size === "number" ? { fs: font.size } : {}),
    ...(ink === undefined ? {} : { cl: { rgb: ink } }),
  };
};

/** An Excel cell's solid fill as Univer's ground. */
const fillStyleOf = (fill: ExcelJsModule.Fill | undefined): IStyleData => {
  if (fill?.type !== "pattern" || fill.pattern !== "solid") {
    return {};
  }
  const ground = rgbOf(fill.fgColor);
  return ground === undefined ? {} : { bg: { rgb: ground } };
};

/** An Excel cell's alignment and wrapping as Univer's. */
const alignmentStyleOf = (
  alignment: Partial<ExcelJsModule.Alignment> | undefined
): IStyleData => {
  const across =
    alignment?.horizontal === "distributed" ? "justify" : alignment?.horizontal;
  const ht = horizontals.find(([name]) => name === across)?.[1];
  const vt = verticals.find(([name]) => name === alignment?.vertical)?.[1];
  return {
    ...(ht === undefined ? {} : { ht }),
    ...(vt === undefined ? {} : { vt }),
    ...(alignment?.wrapText === true ? { tb: WrapStrategy.WRAP } : {}),
  };
};

/** One edge of an Excel cell's border as Univer's; none where it has none. */
const edgeOf = (
  edge: Partial<ExcelJsModule.Border> | undefined
): IBorderStyleData | undefined => {
  const style = borderStyles.find(([name]) => name === edge?.style)?.[1];
  return style === undefined
    ? undefined
    : { s: style, cl: { rgb: rgbOf(edge?.color) ?? "#000000" } };
};

/** An Excel cell's four borders as Univer's. */
const borderStyleOf = (
  border: Partial<ExcelJsModule.Borders> | undefined
): IStyleData => {
  const edges: IBorderData = {};
  const top = edgeOf(border?.top);
  const bottom = edgeOf(border?.bottom);
  const left = edgeOf(border?.left);
  const right = edgeOf(border?.right);
  if (top !== undefined) {
    edges.t = top;
  }
  if (bottom !== undefined) {
    edges.b = bottom;
  }
  if (left !== undefined) {
    edges.l = left;
  }
  if (right !== undefined) {
    edges.r = right;
  }
  return Object.keys(edges).length === 0 ? {} : { bd: edges };
};

/** An Excel cell's look as Univer's style; none where it has nothing of its own. */
const styleOfExcel = (
  style: Partial<ExcelJsModule.Style>
): IStyleData | undefined => {
  const { numFmt } = style;
  const made: IStyleData = {
    ...fontStyleOf(style.font),
    ...fillStyleOf(style.fill),
    ...alignmentStyleOf(style.alignment),
    ...borderStyleOf(style.border),
    ...(typeof numFmt === "string" && numFmt !== "" && numFmt !== "General"
      ? { n: { pattern: numFmt } }
      : {}),
  };
  return Object.keys(made).length === 0 ? undefined : made;
};

/** A date as the day number Excel keeps (1900's system). */
const serialOf = (date: Date): number => date.getTime() / dayMs + epochDays;

/** Rich text's words, its runs joined. */
const wordsOfRuns = (runs: readonly unknown[]): string =>
  runs
    .map((run) =>
      typeof run === "object" && run !== null && "text" in run
        ? String(run.text)
        : ""
    )
    .join("");

/** A plain value (a formula's result, a link's or rich text's words) as Univer's cell value and its type. */
const plainCell = (value: unknown): Pick<ICellData, "v" | "t"> => {
  if (typeof value === "number") {
    return { v: value, t: CellValueType.NUMBER };
  }
  if (typeof value === "boolean") {
    return { v: value, t: CellValueType.BOOLEAN };
  }
  if (typeof value === "string") {
    return { v: value, t: CellValueType.STRING };
  }
  if (value instanceof Date) {
    return { v: serialOf(value), t: CellValueType.NUMBER };
  }
  if (typeof value !== "object" || value === null) {
    return {};
  }
  if ("error" in value && typeof value.error === "string") {
    return { v: value.error, t: CellValueType.STRING };
  }
  if ("richText" in value && Array.isArray(value.richText)) {
    return { v: wordsOfRuns(value.richText), t: CellValueType.STRING };
  }
  return "text" in value ? plainCell(value.text) : {};
};

/** An ExcelJS cell's value and formula as Univer keeps them; a shared formula as this cell's own, as ExcelJS translates it. */
const contentOfExcel = (
  cell: ExcelJsModule.Cell
): Pick<ICellData, "v" | "t" | "f"> => {
  if (cell.type === excelType.formula) {
    const { formula } = cell;
    return {
      ...plainCell(cell.result),
      ...(formula === "" ? {} : { f: `=${formula}` }),
    };
  }
  return plainCell(cell.value);
};

/** A1-style letters as a column's index from 0: A is 0, AA 26. */
const columnIndexOf = (letters: string): number => {
  let index = 0;
  for (const letter of letters.toUpperCase()) {
    index = index * 26 + (letter.codePointAt(0) ?? 64) - 64;
  }
  return index - 1;
};

/** An A1-style range ("B2:D4", or one cell) as Univer's, from 0; none where it isn't one. */
export const rangeOfA1 = (a1: string): IRange | undefined => {
  const match =
    /^\$?(?<startLetters>[A-Z]+)\$?(?<startRow>\d+)(?::\$?(?<endLetters>[A-Z]+)\$?(?<endRow>\d+))?$/iu.exec(
      a1.trim()
    );
  if (match?.groups === undefined) {
    return undefined;
  }
  const {
    startLetters = "A",
    startRow = "1",
    endLetters,
    endRow,
  } = match.groups;
  const start = {
    row: Number(startRow) - 1,
    column: columnIndexOf(startLetters),
  };
  const end =
    endLetters === undefined || endRow === undefined
      ? start
      : { row: Number(endRow) - 1, column: columnIndexOf(endLetters) };
  return {
    startRow: Math.min(start.row, end.row),
    endRow: Math.max(start.row, end.row),
    startColumn: Math.min(start.column, end.column),
    endColumn: Math.max(start.column, end.column),
  };
};

/** Univer's freeze of `rows` and `columns` held at the top and start (-1 where none, as Univer keeps it). */
const freezeOf = (rows: number, columns: number): IWorksheetData["freeze"] => ({
  ySplit: rows,
  xSplit: columns,
  startRow: rows > 0 ? rows : -1,
  startColumn: columns > 0 ? columns : -1,
});

/** The rows and columns an ExcelJS sheet holds frozen. */
const frozenOf = (sheet: ExcelJsModule.Worksheet): IWorksheetData["freeze"] => {
  // A file that keeps no views reads as `null`, whatever ExcelJS's types say.
  const views: Partial<ExcelJsModule.WorksheetView>[] | null = sheet.views;
  const view = (views ?? []).find((each) => each.state === "frozen");
  const rows = view !== undefined && "ySplit" in view ? view.ySplit : 0;
  const columns = view !== undefined && "xSplit" in view ? view.xSplit : 0;
  return freezeOf(rows ?? 0, columns ?? 0);
};

/** Keeps each distinct style once, by the id cells name it with. */
class StyleTable {
  readonly styles: Record<string, IStyleData> = {};
  readonly #ids = new Map<string, string>();

  idOf(style: IStyleData): string {
    const key = JSON.stringify(style);
    const known = this.#ids.get(key);
    if (known !== undefined) {
      return known;
    }
    const id = `s${this.#ids.size + 1}`;
    this.#ids.set(key, id);
    this.styles[id] = style;
    return id;
  }
}

/** A sheet with nothing in it yet. */
const blankSheet = (id: string, name: string): Partial<IWorksheetData> => ({
  id,
  name,
  rowCount: minRows,
  columnCount: minColumns,
  cellData: {},
  mergeData: [],
  freeze: freezeOf(0, 0),
});

/** Univer's workbook of `sheets`, in `sheetOrder`. */
const workbookOf = (
  id: string,
  sheets: IWorkbookData["sheets"],
  sheetOrder: string[],
  styles: IWorkbookData["styles"]
): IWorkbookData => ({
  id,
  name: "",
  appVersion: "",
  // Univer draws in the page's language (createUniver's), whatever the file's.
  locale: LocaleType.EN_US,
  styles,
  sheetOrder,
  sheets,
});

/** One ExcelJS worksheet's cells as Univer's, and the last row and column they reach. */
const cellsOfExcel = (sheet: ExcelJsModule.Worksheet, styles: StyleTable) => {
  const cellData: Record<number, Record<number, ICellData>> = {};
  const rowData: Record<number, { h: number }> = {};
  let lastRow = 0;
  let lastColumn = 0;
  sheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    if (typeof row.height === "number" && row.height > 0) {
      rowData[rowNumber - 1] = { h: pixelsOfPoints(row.height) };
    }
    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      const style = styleOfExcel(cell.style);
      // A merged range's other cells keep only their look (the range's
      // edges): its value is its first cell's.
      const content = cell.type === excelType.merge ? {} : contentOfExcel(cell);
      const made: ICellData = {
        ...content,
        ...(style === undefined ? {} : { s: styles.idOf(style) }),
      };
      if (Object.keys(made).length === 0) {
        return;
      }
      const cells = cellData[rowNumber - 1] ?? {};
      cells[columnNumber - 1] = made;
      cellData[rowNumber - 1] = cells;
      lastRow = Math.max(lastRow, rowNumber);
      lastColumn = Math.max(lastColumn, columnNumber);
    });
  });
  return { cellData, rowData, lastRow, lastColumn };
};

/** One ExcelJS worksheet as Univer's, its id `id`. */
const sheetOfExcel = (
  sheet: ExcelJsModule.Worksheet,
  id: string,
  styles: StyleTable
): Partial<IWorksheetData> => {
  const { cellData, rowData, lastRow, lastColumn } = cellsOfExcel(
    sheet,
    styles
  );
  const columnData: Record<number, { w: number }> = {};
  for (let column = 1; column <= sheet.columnCount; column += 1) {
    const { width } = sheet.getColumn(column);
    if (typeof width === "number" && width > 0) {
      columnData[column - 1] = { w: pixelsOfCharacters(width) };
    }
  }
  return {
    id,
    name: sheet.name,
    hidden:
      sheet.state === "visible" ? BooleanNumber.FALSE : BooleanNumber.TRUE,
    rowCount: Math.max(minRows, lastRow + 1),
    columnCount: Math.max(minColumns, lastColumn + 1),
    cellData,
    rowData,
    columnData,
    mergeData: sheet.model.merges.flatMap((merge) => {
      const range = rangeOfA1(merge);
      return range === undefined ? [] : [range];
    }),
    freeze: frozenOf(sheet),
  };
};

/**
 * An Excel file's workbook as Univer draws it, its id `id`, and what a
 * version Grasp writes of it would leave out (see the file's head).
 */
export const snapshotOfXlsx = async (
  bytes: ArrayBuffer,
  excel: ExcelJs,
  id: string
): Promise<ReadWorkbook> => {
  const book = new excel.Workbook();
  await book.xlsx.load(bytes);
  const styles = new StyleTable();
  const sheets: IWorkbookData["sheets"] = {};
  const sheetOrder: string[] = [];
  for (const [at, sheet] of book.worksheets.entries()) {
    const sheetId = `sheet-${at + 1}`;
    sheets[sheetId] = sheetOfExcel(sheet, sheetId, styles);
    sheetOrder.push(sheetId);
  }
  if (sheetOrder.length === 0) {
    sheets["sheet-1"] = blankSheet("sheet-1", "Sheet1");
    sheetOrder.push("sheet-1");
  }
  const found = new Set([
    ...partsNamed(zipEntryNames(bytes)),
    ...partsRead(book),
  ]);
  return {
    snapshot: workbookOf(id, sheets, sheetOrder, styles.styles),
    dropped: droppedPartOrder.filter((part) => found.has(part)),
  };
};

/** A field as a cell: a number where its words are exactly the number's own ("007" and "1.50" stay words, as they came). */
const textCellOf = (text: string): ICellData => {
  const number = Number(text);
  return text.trim() !== "" && String(number) === text
    ? { v: number, t: CellValueType.NUMBER }
    : { v: text, t: CellValueType.STRING };
};

/**
 * Delimited text (a CSV or TSV file: `separator`, else the one its first
 * line uses most) as a workbook of one sheet named `name`, its id `id`.
 */
export const snapshotOfText = (
  text: string,
  name: string,
  id: string,
  separator?: string
): IWorkbookData => {
  const { rows } = sheetFromText(text, name, separator);
  const cellData: Record<number, Record<number, ICellData>> = {};
  for (const [row, values] of rows.entries()) {
    const cells: Record<number, ICellData> = {};
    for (const [column, value] of values.entries()) {
      if (value !== null && value !== "") {
        cells[column] = textCellOf(String(value));
      }
    }
    cellData[row] = cells;
  }
  const sheet = {
    ...blankSheet("sheet-1", name),
    rowCount: Math.max(minRows, rows.length + 1),
    columnCount: Math.max(minColumns, (rows[0]?.length ?? 0) + 1),
    cellData,
  };
  return workbookOf(id, { "sheet-1": sheet }, ["sheet-1"], {});
};

/** A new workbook: one empty sheet named `sheetName`. */
export const blankSnapshot = (id: string, sheetName: string): IWorkbookData =>
  workbookOf(
    id,
    { "sheet-1": blankSheet("sheet-1", sheetName) },
    ["sheet-1"],
    {}
  );

// ————————————————————————————————————————————————————————————————————
// Univer → Excel.

/** A cell's style: its own, or the workbook's it names. */
const styleIn = (
  style: ICellData["s"],
  styles: IWorkbookData["styles"]
): IStyleData | undefined => {
  if (typeof style === "string") {
    return styles[style] ?? undefined;
  }
  return style ?? undefined;
};

/** A colour Univer keeps (`#rrggbb` or `rgb()`) as Excel's opaque ARGB; none for anything else. */
const argbOf = (rgb: Nullable<string>): string | undefined => {
  const color = typeof rgb === "string" ? rgb.trim() : "";
  const hex = /^#(?<hex>[0-9a-f]{6})$/iu.exec(color)?.groups?.hex;
  if (hex !== undefined) {
    return `FF${hex.toUpperCase()}`;
  }
  const channels =
    /^rgba?\(\s*(?<red>\d+)\s*,\s*(?<green>\d+)\s*,\s*(?<blue>\d+)/iu.exec(
      color
    )?.groups;
  if (channels === undefined) {
    return undefined;
  }
  return `FF${[channels.red, channels.green, channels.blue]
    .map((channel) => Number(channel).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
};

/** Univer's text style as an Excel font; none where it has nothing of its own. */
const excelFontOf = (
  style: IStyleData
): Partial<ExcelJsModule.Font> | undefined => {
  const ink = argbOf(style.cl?.rgb);
  const font: Partial<ExcelJsModule.Font> = {
    ...(style.bl === BooleanNumber.TRUE ? { bold: true } : {}),
    ...(style.it === BooleanNumber.TRUE ? { italic: true } : {}),
    ...(style.ul?.s === BooleanNumber.TRUE ? { underline: true } : {}),
    ...(style.st?.s === BooleanNumber.TRUE ? { strike: true } : {}),
    ...(typeof style.ff === "string" ? { name: style.ff } : {}),
    ...(typeof style.fs === "number" ? { size: style.fs } : {}),
    ...(ink === undefined ? {} : { color: { argb: ink } }),
  };
  return Object.keys(font).length === 0 ? undefined : font;
};

/** Univer's alignment and wrapping as Excel's; none where it has none. */
const excelAlignmentOf = (
  style: IStyleData
): Partial<ExcelJsModule.Alignment> | undefined => {
  const horizontal = horizontals.find(([, value]) => value === style.ht)?.[0];
  const vertical = verticals.find(([, value]) => value === style.vt)?.[0];
  const alignment: Partial<ExcelJsModule.Alignment> = {
    ...(horizontal === undefined ? {} : { horizontal }),
    ...(vertical === undefined ? {} : { vertical }),
    ...(style.tb === WrapStrategy.WRAP ? { wrapText: true } : {}),
  };
  return Object.keys(alignment).length === 0 ? undefined : alignment;
};

/** One of Univer's border edges as Excel's; none where it has none. */
const excelEdgeOf = (
  drawn: Nullable<IBorderStyleData>
): Partial<ExcelJsModule.Border> | undefined => {
  const edge = typeof drawn === "object" ? drawn : undefined;
  const style = borderStyles.find(([, value]) => value === edge?.s)?.[0];
  return edge === null || edge === undefined || style === undefined
    ? undefined
    : { style, color: { argb: argbOf(edge.cl.rgb) ?? "FF000000" } };
};

/** Univer's four borders as Excel's; none where it has none. */
const excelBordersOf = (
  style: IStyleData
): Partial<ExcelJsModule.Borders> | undefined => {
  const top = excelEdgeOf(style.bd?.t);
  const bottom = excelEdgeOf(style.bd?.b);
  const left = excelEdgeOf(style.bd?.l);
  const right = excelEdgeOf(style.bd?.r);
  const borders: Partial<ExcelJsModule.Borders> = {
    ...(top === undefined ? {} : { top }),
    ...(bottom === undefined ? {} : { bottom }),
    ...(left === undefined ? {} : { left }),
    ...(right === undefined ? {} : { right }),
  };
  return Object.keys(borders).length === 0 ? undefined : borders;
};

/** Puts Univer's style on an Excel cell. */
const putStyle = (target: ExcelJsModule.Cell, style: IStyleData): void => {
  const font = excelFontOf(style);
  if (font !== undefined) {
    target.font = font;
  }
  const ground = argbOf(style.bg?.rgb);
  if (ground !== undefined) {
    target.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: ground },
    };
  }
  const alignment = excelAlignmentOf(style);
  if (alignment !== undefined) {
    target.alignment = alignment;
  }
  const border = excelBordersOf(style);
  if (border !== undefined) {
    target.border = border;
  }
  if (typeof style.n?.pattern === "string" && style.n.pattern !== "") {
    target.numFmt = style.n.pattern;
  }
};

/** A cell's plain value: a number, words, true or false; none when empty. */
const plainOfCell = (cell: ICellData): CellValue => {
  const { v, t } = cell;
  if (v === null || v === undefined || v === "") {
    return null;
  }
  if (t === CellValueType.BOOLEAN) {
    return v === true || v === 1 || String(v).toUpperCase() === "TRUE";
  }
  return v;
};

/** A plain value as Excel's, an error's code as its error. */
const excelPlainOf = (
  value: CellValue
): number | string | boolean | ExcelJsModule.CellErrorValue | null => {
  const code = errorCodes.find((each) => each === value);
  return code === undefined ? value : { error: code };
};

/** A cell's value as ExcelJS writes it: a formula with its last result, or the value. */
const excelValueOf = (cell: ICellData): ExcelJsModule.CellValue => {
  const result = excelPlainOf(plainOfCell(cell));
  const formula = cell.f?.trim().replace(/^=/u, "") ?? "";
  if (formula === "") {
    return result;
  }
  return result === null ? { formula } : { formula, result };
};

/** A matrix's entries (Univer keeps rows, columns and cells keyed by number), in order. */
export const entriesOf = <T>(
  matrix: Record<number, T> | undefined
): [number, T][] =>
  Object.entries(matrix ?? {})
    .map(([key, value]): [number, T] => [Number(key), value])
    .toSorted(([one], [other]) => one - other);

/** One of Univer's sheets written into `book`. */
const writeSheet = (
  book: ExcelJsModule.Workbook,
  sheet: Partial<IWorksheetData>,
  styles: IWorkbookData["styles"]
): void => {
  const freeze = sheet.freeze ?? freezeOf(0, 0);
  const written = book.addWorksheet(
    sheet.name ?? `Sheet${book.worksheets.length + 1}`,
    {
      state: sheet.hidden === BooleanNumber.TRUE ? "hidden" : "visible",
      views:
        freeze.xSplit > 0 || freeze.ySplit > 0
          ? [{ state: "frozen", xSplit: freeze.xSplit, ySplit: freeze.ySplit }]
          : [],
    }
  );
  for (const [row, cells] of entriesOf(sheet.cellData)) {
    for (const [column, cell] of entriesOf(cells)) {
      const target = written.getCell(row + 1, column + 1);
      target.value = excelValueOf(cell);
      const style = styleIn(cell.s, styles);
      if (style !== undefined) {
        putStyle(target, style);
      }
    }
  }
  for (const [column, data] of entriesOf(sheet.columnData)) {
    if (typeof data.w === "number") {
      written.getColumn(column + 1).width = charactersOfPixels(data.w);
    }
  }
  for (const [row, data] of entriesOf(sheet.rowData)) {
    if (typeof data.h === "number") {
      written.getRow(row + 1).height = pointsOfPixels(data.h);
    }
  }
  for (const merge of sheet.mergeData ?? []) {
    written.mergeCells(
      merge.startRow + 1,
      merge.startColumn + 1,
      merge.endRow + 1,
      merge.endColumn + 1
    );
  }
};

/**
 * A workbook as Univer keeps it, as an Excel file. Each formula is its
 * cell's `f`, written with its last result: a formula Univer shares
 * between cells is written into each of them first, by the viewer, from
 * Univer itself.
 */
export const xlsxOfSnapshot = async (
  snapshot: IWorkbookData,
  excel: ExcelJs
): Promise<Uint8Array> => {
  const book = new excel.Workbook();
  for (const sheetId of snapshot.sheetOrder) {
    const sheet = snapshot.sheets[sheetId];
    if (sheet !== undefined) {
      writeSheet(book, sheet, snapshot.styles);
    }
  }
  if (book.worksheets.length === 0) {
    book.addWorksheet("Sheet1");
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
};

/** A sheet's values as rows, from its first row and column to its last filled one: what CSV and JSON write. */
export const rowsOfSheet = (
  snapshot: IWorkbookData,
  sheetId: string
): CellValue[][] => {
  const cells = snapshot.sheets[sheetId]?.cellData ?? {};
  const rows = entriesOf(cells).filter(([, row]) => entriesOf(row).length > 0);
  const width = Math.max(
    0,
    ...rows.flatMap(([, row]) => entriesOf(row).map(([column]) => column + 1))
  );
  const height = Math.max(0, ...rows.map(([row]) => row + 1));
  return Array.from({ length: height }, (_row, row) =>
    Array.from({ length: width }, (_column, column) => {
      const cell = cells[row]?.[column];
      return cell === undefined ? null : plainOfCell(cell);
    })
  );
};

/** A one-sheet workbook (a CSV or TSV file's) as its text again: its first sheet's values, `separator` between fields. */
export const delimitedOfSnapshot = (
  snapshot: IWorkbookData,
  separator: string
): string =>
  delimitedOf(rowsOfSheet(snapshot, snapshot.sheetOrder[0] ?? ""), separator);

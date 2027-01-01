import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { cellName, isSheetError } from "@grasp-os/shared/sheet-formulas";
import type { SheetValue } from "@grasp-os/shared/sheet-formulas";
import { calculateSheet } from "@grasp-os/shared/sheets";
import type { SheetTab } from "@grasp-os/shared/sheets";
import {
  BooleanNumber,
  BorderStyleTypes,
  CellValueType,
  HorizontalAlign,
  LocaleType,
  VerticalAlign,
  WrapStrategy,
} from "@univerjs/presets";
import type {
  ICellData,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
} from "@univerjs/presets";

import { columnLooks, inExcel, keptFormula } from "./xlsx-file.ts";

// A spreadsheet an agent wrote, as the grid that shows it holds one
// (frame/artifact-viewer/viewers/spreadsheet-viewer.tsx): what its Excel
// file has (xlsx-file.ts), its formulas with what they come to in them.

/** A character's width, and a cell's own room, in pixels. */
const characterWidth = 7.5;
const cellRoom = 12;

/** A row's height with one line of words in it, and what each line more adds. */
const rowHeight = 24;
const lineHeight = 18;

/** Empty rows and columns round what is written, so the grid reads as a sheet. */
const leastRows = 60;
/** Empty rows after the last, so it scrolls clear of what floats at the foot. */
const rowsAfter = 12;
const leastColumns = 20;

const line = { s: BorderStyleTypes.THIN, cl: { rgb: "#b8b8b8" } } as const;

const looks = {
  cell: {},
  head: { bl: BooleanNumber.TRUE, bg: { rgb: "#f1f1ef" }, bd: { b: line } },
  total: { bl: BooleanNumber.TRUE, bd: { t: line } },
} as const satisfies Record<string, IStyleData>;

const valueOf = (value: SheetValue): ICellData => {
  if (value === null) {
    return {};
  }
  if (isSheetError(value)) {
    return { v: value.error, t: CellValueType.STRING };
  }
  if (typeof value === "number") {
    return { v: value, t: CellValueType.NUMBER };
  }
  return typeof value === "boolean"
    ? { v: value ? 1 : 0, t: CellValueType.BOOLEAN }
    : { v: value, t: CellValueType.STRING };
};

const tabOf = (
  { name, columns, total = false }: SheetTab,
  id: string,
  values: readonly (readonly SheetValue[])[],
  formulas: ReadonlyMap<string, string>,
  locale: string
): Partial<IWorksheetData> => {
  const shown = columnLooks(columns, values, locale);
  const styled = (
    look: keyof typeof looks,
    at: number,
    end: boolean
  ): IStyleData => ({
    ...looks[look],
    ff: "Calibri, Carlito, Arial, sans-serif",
    fs: 11,
    pd: { t: 2, b: 2, l: 6, r: 6 },
    vt: VerticalAlign.MIDDLE,
    ...(end ? { ht: HorizontalAlign.RIGHT } : {}),
    ...(shown[at]?.wraps === true ? { tb: WrapStrategy.WRAP } : {}),
    ...(look === "head" || (shown[at]?.format ?? "") === ""
      ? {}
      : { n: { pattern: shown[at]?.format ?? "" } }),
  });
  const rows = values.map((row, rowAt) => {
    const look = total && rowAt === values.length - 1 ? "total" : "cell";
    return row.map((value, at): ICellData => {
      const formula = keptFormula(
        value,
        formulas.get(cellName({ row: rowAt + 1, column: at }))
      );
      return {
        ...valueOf(inExcel(value)),
        s: styled(look, at, false),
        ...(formula === undefined ? {} : { f: `=${formula}` }),
      };
    });
  });
  const names = columns.map((column, at): ICellData => ({
    ...valueOf(column.name),
    s: styled("head", at, shown[at]?.end === true),
  }));
  return {
    id,
    name,
    rowCount: Math.max(leastRows, rows.length + rowsAfter),
    columnCount: Math.max(leastColumns, columns.length),
    cellData: Object.fromEntries(
      [names, ...rows].map((cells, at) => [
        at,
        Object.fromEntries(cells.entries()),
      ])
    ),
    columnData: Object.fromEntries(
      shown.map(({ width }, at) => [
        at,
        { w: Math.round(width * characterWidth + cellRoom) },
      ])
    ),
    defaultRowHeight: rowHeight,
    rowData: Object.fromEntries(
      values.map((row, at) => {
        const lines = row.map((value, column) =>
          typeof value === "string" && shown[column]?.wraps === true
            ? Math.ceil(value.length / (shown[column].width - 2))
            : 1
        );
        return [
          at + 1,
          { h: rowHeight + (Math.max(1, ...lines) - 1) * lineHeight },
        ];
      })
    ),
    freeze: { xSplit: 0, ySplit: 1, startRow: 1, startColumn: -1 },
  };
};

/** `sheet` as a workbook of the grid, its amounts' currencies as `locale` writes them. */
export const snapshotOf = (
  { tabs }: ChatSheet,
  locale: string
): IWorkbookData => {
  const { values, formulas } = calculateSheet(tabs);
  const ids = tabs.map((_, at) => `tab-${at}`);
  return {
    id: "spreadsheet",
    name: "",
    appVersion: "",
    // The grid speaks the page's language, whatever this says.
    locale: LocaleType.EN_US,
    styles: {},
    sheetOrder: ids,
    sheets: Object.fromEntries(
      tabs.map((tab, at) => [
        ids[at] ?? "",
        tabOf(
          tab,
          ids[at] ?? "",
          values[at] ?? [],
          formulas[at] ?? new Map(),
          locale
        ),
      ])
    ),
  };
};

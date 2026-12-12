import type { IWorkbookData, IWorksheetData } from "@univerjs/presets";
import { describe, expect, it } from "vite-plus/test";

import { loadExcelJs } from "./spreadsheet-model.ts";
import type { ExcelJs } from "./spreadsheet-model.ts";
import {
  blankSnapshot,
  delimitedOfSnapshot,
  rangeOfA1,
  rowsOfSheet,
  snapshotOfText,
  snapshotOfXlsx,
  xlsxOfSnapshot,
  zipEntryNames,
} from "./workbook-bridge.ts";

/** `bytes` as the ArrayBuffer a fetch hands over. */
const bufferOf = (bytes: Uint8Array): ArrayBuffer =>
  new Uint8Array(bytes).buffer;

/** A 1×1 PNG, a picture a workbook may hold. */
const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * A budget as Excel writes one: two sheets, a formula, a currency and a
 * percentage, a bold and filled head, a border, wrapped and centred
 * words, a merged title, a wide column, a tall row, a frozen head and a
 * date.
 */
const budgetFile = async (excel: ExcelJs): Promise<ArrayBuffer> => {
  const book = new excel.Workbook();
  const sheet = book.addWorksheet("Budget", {
    views: [{ state: "frozen", xSplit: 0, ySplit: 2 }],
  });
  sheet.mergeCells("A1:C1");
  sheet.getCell("A1").value = "Office budget";
  sheet.getRow(2).values = ["Item", "Cost", "Share"];
  sheet.getRow(2).font = { bold: true };
  sheet.getCell("A2").fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFE2F0D9" },
  };
  sheet.getRow(3).values = ["Desk", 120, { formula: "B3/B5", result: 0.6 }];
  sheet.getRow(4).values = ["Chair", 80, { formula: "B4/B5", result: 0.4 }];
  sheet.getRow(5).values = ["Total", { formula: "SUM(B3:B4)", result: 200 }];
  for (const cell of ["B3", "B4", "B5"]) {
    sheet.getCell(cell).numFmt = '"€"#,##0.00';
  }
  sheet.getCell("C3").numFmt = "0%";
  sheet.getCell("B5").border = {
    top: { style: "thin", color: { argb: "FF000000" } },
  };
  sheet.getCell("A6").value = "A note that runs long";
  sheet.getCell("A6").alignment = { horizontal: "center", wrapText: true };
  sheet.getCell("A7").value = new Date(Date.UTC(2026, 11, 12));
  sheet.getCell("A7").numFmt = "yyyy-mm-dd";
  sheet.getColumn(1).width = 30;
  sheet.getRow(6).height = 30;
  const notes = book.addWorksheet("Notes");
  notes.getCell("A1").value = "Paid on Fridays";
  notes.getCell("B1").value = true;
  return bufferOf(new Uint8Array(await book.xlsx.writeBuffer()));
};

/** The cell at `row` and `column` (from 0) of `sheet`. */
const cellAt = (
  sheet: Partial<IWorksheetData> | undefined,
  row: number,
  column: number
) => sheet?.cellData?.[row]?.[column];

/** The first sheet of `snapshot`. */
const firstSheet = (snapshot: IWorkbookData) =>
  snapshot.sheets[snapshot.sheetOrder[0] ?? ""];

describe("an Excel file read as Univer's workbook", () => {
  it("reads every sheet in its order, values and formulas with their results, merges, widths, heights and the frozen head", async () => {
    const excel = await loadExcelJs();
    const { snapshot, dropped } = await snapshotOfXlsx(
      await budgetFile(excel),
      excel,
      "book-1"
    );
    const budget = firstSheet(snapshot);
    const notes = snapshot.sheets[snapshot.sheetOrder[1] ?? ""];
    const [share, total] = [cellAt(budget, 2, 2), cellAt(budget, 4, 1)];

    expect({
      id: snapshot.id,
      names: snapshot.sheetOrder.map((id) => snapshot.sheets[id]?.name),
      title: cellAt(budget, 0, 0)?.v,
      desk: [cellAt(budget, 2, 0)?.v, cellAt(budget, 2, 1)?.v],
      share: [share?.f, share?.v],
      total: [total?.f, total?.v],
      date: cellAt(budget, 6, 0)?.v,
      merges: budget?.mergeData,
      width: budget?.columnData?.[0]?.w,
      height: budget?.rowData?.[5]?.h,
      freeze: budget?.freeze,
      notes: [cellAt(notes, 0, 0)?.v, cellAt(notes, 0, 1)?.v],
      dropped,
    }).toStrictEqual({
      id: "book-1",
      names: ["Budget", "Notes"],
      title: "Office budget",
      desk: ["Desk", 120],
      share: ["=B3/B5", 0.6],
      total: ["=SUM(B3:B4)", 200],
      // 12 December 2026, as the day number Excel keeps.
      date: 46_368,
      merges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 2 }],
      width: 215,
      height: 40,
      freeze: { ySplit: 2, xSplit: 0, startRow: 2, startColumn: -1 },
      notes: ["Paid on Fridays", true],
      dropped: [],
    });
  });

  it("reads number formats, bold, fills, borders, alignment and wrapping as Univer's styles", async () => {
    const excel = await loadExcelJs();
    const { snapshot } = await snapshotOfXlsx(
      await budgetFile(excel),
      excel,
      "book-1"
    );
    const cells = firstSheet(snapshot)?.cellData ?? {};
    const styleOf = (row: number, column: number) => {
      const named = cells[row]?.[column]?.s;
      return typeof named === "string" ? snapshot.styles[named] : named;
    };

    expect({
      head: styleOf(1, 0),
      currency: styleOf(2, 1)?.n,
      percent: styleOf(2, 2)?.n,
      total: styleOf(4, 1)?.bd,
      note: [styleOf(5, 0)?.ht, styleOf(5, 0)?.tb],
      date: styleOf(6, 0)?.n,
      // Cells that look alike share one style.
      shared: cells[2]?.[1]?.s === cells[3]?.[1]?.s,
    }).toStrictEqual({
      head: { bl: 1, bg: { rgb: "#E2F0D9" } },
      currency: { pattern: '"€"#,##0.00' },
      percent: { pattern: "0%" },
      total: { t: { s: 1, cl: { rgb: "#000000" } } },
      note: [2, 3],
      date: { pattern: "yyyy-mm-dd" },
      shared: true,
    });
  });

  it("names what a version Grasp writes would leave out: conditional formatting, data validation, comments and pictures", async () => {
    const excel = await loadExcelJs();
    const book = new excel.Workbook();
    const sheet = book.addWorksheet("Budget");
    sheet.getCell("A1").value = 120;
    sheet.getCell("A1").note = "Checked by finance";
    sheet.getCell("B1").dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Yes,No"'],
    };
    sheet.addConditionalFormatting({
      ref: "A1:A10",
      rules: [
        {
          type: "cellIs",
          operator: "greaterThan",
          formulae: [100],
          priority: 1,
          style: {
            fill: {
              type: "pattern",
              pattern: "solid",
              bgColor: { argb: "FFFF0000" },
            },
          },
        },
      ],
    });
    const picture = book.addImage({ base64: pixel, extension: "png" });
    sheet.addImage(picture, "C3:D4");
    const bytes = bufferOf(new Uint8Array(await book.xlsx.writeBuffer()));
    const { dropped } = await snapshotOfXlsx(bytes, excel, "book-1");

    expect({
      dropped,
      parts: ["xl/media/", "xl/comments"].map((place) =>
        zipEntryNames(bytes).some((name) => name.startsWith(place))
      ),
      notAZip: zipEntryNames(new TextEncoder().encode("Item,Cost").buffer),
    }).toStrictEqual({
      dropped: [
        "conditionalFormatting",
        "pictures",
        "dataValidation",
        "comments",
      ],
      parts: [true, true],
      notAZip: [],
    });
  });
});

describe("Univer's workbook written as an Excel file", () => {
  it("writes back every sheet, value, formula and result, format, style, merge, width and freeze an Excel file came with", async () => {
    const excel = await loadExcelJs();
    const read = await snapshotOfXlsx(await budgetFile(excel), excel, "b");
    const written = await xlsxOfSnapshot(read.snapshot, excel);
    const file = new excel.Workbook();
    await file.xlsx.load(bufferOf(written));
    const budget = file.getWorksheet("Budget");
    const again = await snapshotOfXlsx(bufferOf(written), excel, "b");

    expect({
      names: file.worksheets.map((sheet) => sheet.name),
      total: [budget?.getCell("B5").formula, budget?.getCell("B5").result],
      currency: budget?.getCell("B5").numFmt,
      head: [budget?.getCell("A2").font?.bold, budget?.getCell("A2").fill],
      border: budget?.getCell("B5").border?.top,
      merged: budget?.getCell("C1").isMerged,
      frozen: budget?.views.map(({ state }) => state),
      // Read again, it is the workbook it was.
      roundTrip: again.snapshot,
    }).toStrictEqual({
      names: ["Budget", "Notes"],
      total: ["SUM(B3:B4)", 200],
      currency: '"€"#,##0.00',
      head: [
        true,
        { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2F0D9" } },
      ],
      border: { style: "thin", color: { argb: "FF000000" } },
      merged: true,
      frozen: ["frozen"],
      roundTrip: read.snapshot,
    });
  });

  it("writes what a person did in the grid: a new formula, a style, a merge, a sheet and a freeze", async () => {
    const excel = await loadExcelJs();
    const snapshot: IWorkbookData = {
      ...blankSnapshot("new", "Plan"),
      styles: { bold: { bl: 1, n: { pattern: "0.0%" }, ht: 3 } },
      sheetOrder: ["sheet-1", "sheet-2"],
      sheets: {
        "sheet-1": {
          ...blankSnapshot("new", "Plan").sheets["sheet-1"],
          cellData: {
            0: { 0: { v: 2, t: 2 }, 1: { v: 3, t: 2 } },
            1: { 0: { f: "=A1*B1", v: 6, t: 2, s: "bold" } },
            2: { 0: { f: "=1/0", v: "#DIV/0!", t: 1 } },
          },
          mergeData: [{ startRow: 3, endRow: 4, startColumn: 0, endColumn: 1 }],
          freeze: { xSplit: 1, ySplit: 1, startRow: 1, startColumn: 1 },
        },
        "sheet-2": {
          id: "sheet-2",
          name: "Ideas",
          cellData: { 0: { 0: { v: "More desks", t: 1 } } },
        },
      },
    };
    const file = new excel.Workbook();
    await file.xlsx.load(bufferOf(await xlsxOfSnapshot(snapshot, excel)));
    const plan = file.getWorksheet("Plan");

    expect({
      names: file.worksheets.map((sheet) => sheet.name),
      product: plan?.getCell("A2").value,
      error: plan?.getCell("A3").value,
      look: [
        plan?.getCell("A2").font?.bold,
        plan?.getCell("A2").numFmt,
        plan?.getCell("A2").alignment?.horizontal,
      ],
      merged: plan?.getCell("B5").isMerged,
      frozen: [plan?.views[0]?.state, plan?.views[0]],
      ideas: file.getWorksheet("Ideas")?.getCell("A1").value,
    }).toStrictEqual({
      names: ["Plan", "Ideas"],
      product: { formula: "A1*B1", result: 6 },
      error: { formula: "1/0", result: { error: "#DIV/0!" } },
      look: [true, "0.0%", "right"],
      merged: true,
      frozen: ["frozen", expect.objectContaining({ xSplit: 1, ySplit: 1 })],
      ideas: "More desks",
    });
  });
});

describe("a CSV or TSV file as one sheet", () => {
  it("reads numbers as numbers only where their words are the number's own, and writes the file back as it came", () => {
    const csv = 'Item,Cost,Code\r\nDesk,120,007\r\nChair,1.50,"A, B"';
    const snapshot = snapshotOfText(csv, "Budget", "csv-1");
    const cells = firstSheet(snapshot)?.cellData ?? {};
    const tsv = snapshotOfText(
      "Name\tTeam\r\nAda\tFinance",
      "People",
      "tsv-1",
      "\t"
    );

    expect({
      cost: [cells[1]?.[1]?.v, cells[1]?.[1]?.t],
      code: [cells[1]?.[2]?.v, cells[1]?.[2]?.t],
      price: [cells[2]?.[1]?.v, cells[2]?.[1]?.t],
      rows: rowsOfSheet(snapshot, "sheet-1"),
      csv: delimitedOfSnapshot(snapshot, ","),
      tsv: delimitedOfSnapshot(tsv, "\t"),
    }).toStrictEqual({
      cost: [120, 2],
      code: ["007", 1],
      price: ["1.50", 1],
      rows: [
        ["Item", "Cost", "Code"],
        ["Desk", 120, "007"],
        ["Chair", "1.50", "A, B"],
      ],
      csv,
      tsv: "Name\tTeam\r\nAda\tFinance",
    });
  });

  it("writes a formula's result, not the formula, as CSV keeps no formulas", () => {
    const snapshot = snapshotOfText("a,b\r\n2,3", "Sheet", "csv-1");
    const sheet = firstSheet(snapshot);
    const edited: IWorkbookData = {
      ...snapshot,
      sheets: {
        "sheet-1": {
          ...sheet,
          cellData: {
            ...sheet?.cellData,
            1: { ...sheet?.cellData?.[1], 2: { f: "=A2*B2", v: 6, t: 2 } },
          },
        },
      },
    };

    expect(delimitedOfSnapshot(edited, ",")).toBe("a,b,\r\n2,3,6");
  });
});

describe("A1 ranges", () => {
  it("reads a range or one cell, either way round and with $ signs, and refuses anything else", () => {
    expect({
      range: rangeOfA1("B2:D4"),
      backwards: rangeOfA1("$D$4:$B$2"),
      cell: rangeOfA1("AA10"),
      words: rangeOfA1("Budget"),
    }).toStrictEqual({
      range: { startRow: 1, endRow: 3, startColumn: 1, endColumn: 3 },
      backwards: { startRow: 1, endRow: 3, startColumn: 1, endColumn: 3 },
      cell: { startRow: 9, endRow: 9, startColumn: 26, endColumn: 26 },
      words: undefined,
    });
  });
});
